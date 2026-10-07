import { inferVm, isEvmAddress } from '../address.js'
import { landedSwapError } from '../classifySwapFailure.js'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import { jsonFetch, type FetchLike } from '../http/jsonFetch.js'
import type {
  ChainTransport,
  CrossChainQuote,
  Eip712TypedData,
  EvmPreparedSignature,
  EvmSwapResult,
  FailedResult,
  PreparedTx,
  Quote,
  QuoteRequest,
  QuoteTransport,
  SameChainQuote,
  SvmSwapResult,
  SwapResult,
  TxReceipt,
} from '../types.js'
import { extractRelayOriginPlan, extractRelayRequestId } from './extractRelayOriginTx.js'
import { HYPERLIQUID_PERPS_CHAIN_ID, isHyperliquidPerpsCurrency } from './hyperliquidPerps.js'
import {
  isRelayTerminalFailure,
  parseRelayIntentStatus,
  type RelayIntentStatus,
} from './parseRelayIntentStatus.js'

export const RELAY_API_BASE_URL = 'https://api.relay.link'

const DEFAULT_SLIPPAGE_BPS = 50
const DEFAULT_POLL_INTERVAL_MS = 2_000
const DEFAULT_POLL_MAX_ATTEMPTS = 60

export type RelayAppFee = {
  recipient: string
  bps: number
}

export type RelayQuoteTransportConfig = {
  apiKey?: string
  baseUrl?: string
  fetch?: FetchLike
  slippageBps?: number
  referrer?: string
  appFees?: RelayAppFee[]
  sameChain?: boolean
  pollIntervalMs?: number
  pollMaxAttempts?: number
  sleep?: (ms: number) => Promise<void>
  /** Destination-chain clients. Once Relay reports a fill hash, the receipt is read here. */
  chains?: readonly ChainTransport[]
}

type RelayQuoteResponse = {
  steps?: Array<{
    id?: string
    kind?: string
    requestId?: string
    items?: Array<{
      status?: string
      data?: {
        to?: string
        data?: string
        value?: string
        chainId?: number
        sign?: unknown
      }
    }>
  }>
  details?: {
    currencyOut?: { amount?: string }
  }
  error?: { message?: string }
  errors?: Array<{ message?: string }>
}

export class RelayQuoteTransport implements QuoteTransport {
  readonly id = 'relay'
  private readonly apiKey: string | undefined
  private readonly baseUrl: string
  private readonly fetchImpl: FetchLike
  private readonly slippageBps: number
  private readonly referrer: string | undefined
  private readonly appFees: RelayAppFee[] | undefined
  private readonly sameChain: boolean
  private readonly pollIntervalMs: number
  private readonly pollMaxAttempts: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly chains: readonly ChainTransport[]

  constructor(config: RelayQuoteTransportConfig = {}) {
    this.apiKey = config.apiKey
    this.baseUrl = config.baseUrl ?? RELAY_API_BASE_URL
    this.fetchImpl = config.fetch ?? fetch
    this.slippageBps = config.slippageBps ?? DEFAULT_SLIPPAGE_BPS
    this.referrer = config.referrer
    this.appFees = config.appFees
    this.sameChain = config.sameChain ?? false
    this.pollIntervalMs = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.pollMaxAttempts = config.pollMaxAttempts ?? DEFAULT_POLL_MAX_ATTEMPTS
    this.sleep = config.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.chains = config.chains ?? []
  }

  supports(request: QuoteRequest): boolean {
    if (!isRelayOriginCurrency(request.tokenIn)) {
      return false
    }
    const crossChain = request.tokenIn.chainId !== request.tokenOut.chainId
    return crossChain || this.sameChain
  }

  async quote(request: QuoteRequest): Promise<Quote> {
    if (!request.taker) {
      throw new SendorConfigError('RelayQuoteTransport.quote requires request.taker')
    }
    if (!isRelayOriginCurrency(request.tokenIn)) {
      throw new SendorTransportError(
        this.id,
        'Relay self-drive origin must be an EVM token address',
      )
    }

    const headers: Record<string, string> = {}
    if (this.apiKey) {
      headers['x-api-key'] = this.apiKey
    }

    const body: Record<string, unknown> = {
      user: request.taker,
      recipient: request.taker,
      originCurrency: request.tokenIn.address,
      originChainId: request.tokenIn.chainId,
      destinationCurrency: request.tokenOut.address,
      destinationChainId: request.tokenOut.chainId,
      amount: request.amountIn.toString(),
      tradeType: 'EXACT_INPUT',
      slippageTolerance: String(request.slippageBps ?? this.slippageBps),
    }
    if (this.referrer) {
      body.referrer = this.referrer
    }
    if (this.appFees?.length) {
      body.appFees = this.appFees.map((fee) => ({
        recipient: fee.recipient,
        fee: String(fee.bps),
      }))
    }
    if (request.protocolVersion === 'v2') {
      body.protocolVersion = request.protocolVersion
    }

    const response = (await jsonFetch(
      this.fetchImpl,
      this.id,
      new URL('/quote/v2', this.baseUrl).toString(),
      { method: 'POST', headers, body },
    )) as RelayQuoteResponse

    const apiError =
      response.error?.message ??
      response.errors?.map((entry) => entry.message).find(Boolean)
    if (apiError) {
      throw new SendorTransportError(this.id, apiError)
    }

    const buyAmount = response.details?.currencyOut?.amount
    if (!buyAmount) {
      throw new SendorTransportError(this.id, 'Relay quote is missing currencyOut.amount')
    }

    const plan = extractRelayOriginPlan(response.steps, request.tokenIn.chainId)
    const prepared = originPrepared(plan)
    const requestId = extractRelayRequestId(response.steps)
    const destinationVm = destinationVmFor(request.tokenOut.chainId, request.tokenOut.address)
    const crossChain = request.tokenIn.chainId !== request.tokenOut.chainId
    const executeOrigin =
      plan.kind === 'signatures'
        ? (signTypedData: (typedData: Eip712TypedData) => Promise<string>) =>
            this.executeSignatures(plan.steps, signTypedData, requestId)
        : undefined

    const base = {
      source: this.id,
      tokenIn: request.tokenIn,
      tokenOut: request.tokenOut,
      amountIn: request.amountIn,
      expectedAmountOut: BigInt(buyAmount),
      originChainId: request.tokenIn.chainId,
      originVm: 'evm' as const,
      prepared,
      ...(executeOrigin ? { executeOrigin } : {}),
    }

    if (!crossChain) {
      const quote: SameChainQuote = { kind: 'same-chain', ...base }
      return quote
    }

    if (!requestId) {
      throw new SendorTransportError(this.id, 'Relay cross-chain quote is missing requestId')
    }

    const quote: CrossChainQuote = {
      kind: 'cross-chain',
      ...base,
      destinationChainId: request.tokenOut.chainId,
      destinationVm,
      waitForFill: () => this.waitForFill({ requestId, quote }),
    }
    return quote
  }

  private async waitForFill({
    requestId,
    quote,
  }: {
    requestId: string
    quote: CrossChainQuote
  }): Promise<SwapResult> {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (this.apiKey) {
      headers['x-api-key'] = this.apiKey
    }

    let lastStatus: string | undefined
    let seenDestinationHash: string | undefined
    for (let attempt = 0; attempt < this.pollMaxAttempts; attempt++) {
      const statusUrl = new URL('/intents/status/v3', this.baseUrl)
      statusUrl.searchParams.set('requestId', requestId)
      const body = await jsonFetch(this.fetchImpl, this.id, statusUrl.toString(), {
        headers,
      })
      const status = parseRelayIntentStatus(body)
      lastStatus = status.status
      if (isRelayTerminalFailure(status.status)) {
        throw new SendorTransportError(
          this.id,
          status.details ?? `Relay intent ${requestId} ended with status ${status.status}`,
        )
      }
      const destinationHash = status.txHashes?.[0]
      if (!destinationHash) {
        await this.sleep(this.pollIntervalMs)
        continue
      }
      seenDestinationHash = destinationHash
      const chain = this.destinationChain(quote)
      if (chain) {
        const receipt = await chain.waitForTransaction(destinationHash)
        return fillFromDestinationReceipt(quote, destinationHash, receipt)
      }
      const relayFilled = fillFromRelayStatus(quote, destinationHash, status)
      if (relayFilled) return relayFilled
      await this.sleep(this.pollIntervalMs)
    }

    const last = lastStatus ?? 'unknown'
    if (seenDestinationHash) {
      throw new SendorTransportError(
        this.id,
        `Timed out waiting for Relay destination tx (requestId=${requestId}, destinationHash=${seenDestinationHash}, lastStatus=${last}). The destination hash was seen but the receipt was not available`,
      )
    }
    throw new SendorTransportError(
      this.id,
      `Timed out waiting for Relay destination tx (requestId=${requestId}, lastStatus=${last}). The fill was not observed before the poll cap`,
    )
  }

  private destinationChain(quote: CrossChainQuote): ChainTransport | undefined {
    return this.chains.find(
      (chain) => chain.vm === quote.destinationVm && chain.chainId === quote.destinationChainId,
    )
  }

  private async executeSignatures(
    steps: readonly EvmPreparedSignature[],
    signTypedData: (typedData: Eip712TypedData) => Promise<string>,
    requestId: string | null,
  ): Promise<{ hash: string }> {
    for (const step of steps) {
      await this.postSignature(step, signTypedData)
    }
    if (!requestId) {
      throw new SendorTransportError(this.id, 'Relay signature route is missing requestId')
    }
    return { hash: requestId }
  }

  private async postSignature(
    step: EvmPreparedSignature,
    signTypedData: (typedData: Eip712TypedData) => Promise<string>,
  ): Promise<void> {
    const signature = (await signTypedData(step.typedData)).trim()
    if (!signature) {
      throw new SendorTransportError(this.id, 'Relay signature step returned an empty signature')
    }

    const headers: Record<string, string> = {}
    if (this.apiKey) {
      headers['x-api-key'] = this.apiKey
    }
    const url = resolveRelayEndpoint(this.baseUrl, step.post.endpoint)
    if (step.signatureFormat === 'hyperliquid') {
      await jsonFetch(this.fetchImpl, this.id, url, {
        method: step.post.method,
        headers,
        body: {
          ...step.post.body,
          signature: splitEcdsaSignature(signature),
        },
      })
      return
    }

    const relayUrl = new URL(url)
    relayUrl.searchParams.set('signature', signature)
    await jsonFetch(this.fetchImpl, this.id, relayUrl.toString(), {
      method: step.post.method,
      headers,
      body: { ...step.post.body, signature },
    })
  }
}

async function fillFromDestinationReceipt(
  quote: CrossChainQuote,
  destinationHash: string,
  receipt: TxReceipt,
): Promise<SwapResult> {
  if (
    (quote.destinationVm === 'evm' && receipt.chainType !== 'evm') ||
    (quote.destinationVm === 'svm' && receipt.chainType !== 'svm')
  ) {
    throw new SendorTransportError(
      'relay',
      `destination receipt for ${destinationHash} does not match ${quote.destinationVm}`,
    )
  }
  const landed = await landedSwapError(receipt)
  if (landed) {
    const failed: FailedResult = {
      status: 'failed',
      quote,
      chainId: quote.destinationChainId,
      transactionId: destinationHash,
      error: landed,
      txReceipt: receipt,
    }
    return failed
  }
  return successFromDestinationReceipt(quote, receipt)
}

function successFromDestinationReceipt(quote: CrossChainQuote, receipt: TxReceipt): SwapResult {
  const filledAt = Date.now()
  if (receipt.chainType === 'svm') {
    const filled: SvmSwapResult = {
      chainType: 'svm',
      status: 'success',
      quote,
      amountIn: quote.amountIn,
      amountOut: quote.expectedAmountOut,
      chainId: quote.destinationChainId,
      transactionId: receipt.signature,
      signature: receipt.signature,
      slot: receipt.slot,
      confirmationStatus: receipt.confirmationStatus,
      filledAt,
      txReceipt: receipt,
    }
    return filled
  }
  const filled: EvmSwapResult = {
    chainType: 'evm',
    status: 'success',
    quote,
    amountIn: quote.amountIn,
    amountOut: quote.expectedAmountOut,
    chainId: quote.destinationChainId,
    transactionId: receipt.hash,
    hash: receipt.hash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed,
    filledAt,
    txReceipt: receipt,
  }
  return filled
}

function fillFromRelayStatus(
  quote: CrossChainQuote,
  destinationHash: string,
  status: RelayIntentStatus,
): SwapResult | null {
  const filledAt = Date.now()
  if (quote.destinationVm === 'svm') {
    if (status.slot === undefined) return null
    const filled: SvmSwapResult = {
      chainType: 'svm',
      status: 'success',
      quote,
      amountIn: quote.amountIn,
      amountOut: quote.expectedAmountOut,
      chainId: quote.destinationChainId,
      transactionId: destinationHash,
      signature: destinationHash,
      slot: status.slot,
      confirmationStatus: 'confirmed',
      filledAt,
      txReceipt: {
        chainType: 'svm',
        signature: destinationHash,
        chainId: quote.destinationChainId,
        slot: status.slot,
        confirmationStatus: 'confirmed',
        transaction: null,
      },
    }
    return filled
  }
  if (status.blockNumber === undefined || status.gasUsed === undefined) return null
  const filled: EvmSwapResult = {
    chainType: 'evm',
    status: 'success',
    quote,
    amountIn: quote.amountIn,
    amountOut: quote.expectedAmountOut,
    chainId: quote.destinationChainId,
    transactionId: destinationHash,
    hash: destinationHash,
    blockNumber: status.blockNumber,
    gasUsed: status.gasUsed,
    filledAt,
    txReceipt: {
      chainType: 'evm',
      hash: destinationHash,
      chainId: quote.destinationChainId,
      status: 'success',
      blockNumber: status.blockNumber,
      gasUsed: status.gasUsed,
      logs: [],
    },
  }
  return filled
}

function isRelayOriginCurrency(token: { chainId: number; address: string }): boolean {
  return isEvmAddress(token.address) || isHyperliquidPerpsCurrency(token.chainId, token.address)
}

function destinationVmFor(chainId: number, address: string): 'evm' | 'svm' {
  if (chainId === HYPERLIQUID_PERPS_CHAIN_ID) return 'evm'
  return inferVm(address)
}

function originPrepared(
  plan: ReturnType<typeof extractRelayOriginPlan>,
): PreparedTx {
  if (plan.kind === 'transaction') return plan.prepared
  const signature = plan.steps[plan.steps.length - 1]
  if (!signature) {
    throw new SendorTransportError('relay', 'Relay quote is missing a signature step')
  }
  return signature
}

function resolveRelayEndpoint(baseUrl: string, endpoint: string): string {
  if (endpoint.startsWith('https://') || endpoint.startsWith('http://')) return endpoint
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
  return new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString()
}

function splitEcdsaSignature(signature: string): { r: string; s: string; v: number } {
  const hex = signature.startsWith('0x') ? signature.slice(2) : signature
  if (!/^[0-9a-fA-F]{130}$/.test(hex)) {
    throw new SendorTransportError('relay', 'Hyperliquid signature must be 65 bytes')
  }
  const vByte = Number.parseInt(hex.slice(128), 16)
  return {
    r: `0x${hex.slice(0, 64)}`,
    s: `0x${hex.slice(64, 128)}`,
    v: vByte < 27 ? vByte + 27 : vByte,
  }
}
