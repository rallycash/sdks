import { inferVm, isEvmAddress } from '../address.js'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import { jsonFetch, type FetchLike } from '../http/jsonFetch.js'
import type {
  CrossChainQuote,
  EvmSwapResult,
  Quote,
  QuoteRequest,
  QuoteTransport,
  SameChainQuote,
  SvmSwapResult,
  SwapResult,
} from '../types.js'
import {
  extractRelayOriginDeposit,
  extractRelayRequestId,
} from './extractRelayOriginTx.js'
import {
  isRelayTerminalFailure,
  isRelayTerminalSuccess,
  parseRelayIntentStatus,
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
  }

  supports(request: QuoteRequest): boolean {
    if (!isEvmAddress(request.tokenIn.address)) {
      return false
    }
    const crossChain = request.tokenIn.chainId !== request.tokenOut.chainId
    return crossChain || this.sameChain
  }

  async quote(request: QuoteRequest): Promise<Quote> {
    if (!request.taker) {
      throw new SendorConfigError('RelayQuoteTransport.quote requires request.taker')
    }
    if (!isEvmAddress(request.tokenIn.address)) {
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

    const prepared = extractRelayOriginDeposit(response.steps, request.tokenIn.chainId)
    const requestId = extractRelayRequestId(response.steps)
    const destinationVm = inferVm(request.tokenOut.address)
    const crossChain = request.tokenIn.chainId !== request.tokenOut.chainId

    const base = {
      source: this.id,
      tokenIn: request.tokenIn,
      tokenOut: request.tokenOut,
      amountIn: request.amountIn,
      expectedAmountOut: BigInt(buyAmount),
      originChainId: request.tokenIn.chainId,
      originVm: 'evm' as const,
      prepared,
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
      const terminalSuccess = isRelayTerminalSuccess(status.status)
      if (destinationHash && quote.destinationVm === 'svm') {
        if (status.slot !== undefined || terminalSuccess) {
          const slot = status.slot ?? null
          const filled: SvmSwapResult = {
            chainType: 'svm',
            status: 'success',
            quote,
            amountIn: quote.amountIn,
            // Relay status has no destination token balances to parse.
            amountOut: quote.expectedAmountOut,
            chainId: quote.destinationChainId,
            transactionId: destinationHash,
            signature: destinationHash,
            slot,
            confirmationStatus: 'confirmed',
            txReceipt: {
              chainType: 'svm',
              signature: destinationHash,
              chainId: quote.destinationChainId,
              slot,
              confirmationStatus: 'confirmed',
              transaction: null,
            },
          }
          return filled
        }
      } else if (destinationHash) {
        if (status.blockNumber === undefined || status.gasUsed === undefined) {
          throw new SendorTransportError(
            this.id,
            `Relay intent ${requestId} is missing destination block or gas`,
          )
        }
        const filled: EvmSwapResult = {
          chainType: 'evm',
          status: 'success',
          quote,
          amountIn: quote.amountIn,
          // Relay status has no destination transfer logs to parse.
          amountOut: quote.expectedAmountOut,
          chainId: quote.destinationChainId,
          transactionId: destinationHash,
          hash: destinationHash,
          blockNumber: status.blockNumber,
          gasUsed: status.gasUsed,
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
      if (terminalSuccess) {
        throw new SendorTransportError(
          this.id,
          `Relay intent ${requestId} is missing a destination slot`,
        )
      }
      await this.sleep(this.pollIntervalMs)
    }

    throw new SendorTransportError(
      this.id,
      `Timed out waiting for Relay destination tx (requestId=${requestId}, lastStatus=${lastStatus ?? 'unknown'})`,
    )
  }
}
