import { getBase58Decoder } from '@solana/kit'
import { isEvmAddress, isSolanaAddress } from '../address.js'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import { jsonFetch, type FetchLike } from '../http/jsonFetch.js'
import { SOLANA_CHAIN_ID } from '../svm/solanaChainId.js'
import type {
  Eip712TypedData,
  Eip712TypeField,
  Eip712Value,
  EvmSwapResult,
  FailedResult,
  PreparedTx,
  Quote,
  QuoteAllowance,
  QuoteRequest,
  QuoteTransport,
  SameChainQuote,
  SignedTx,
  SvmPreparedTx,
  SvmSwapResult,
  SwapResult,
} from '../types.js'
import {
  compileUnsignedLegacyTransaction,
  firstSignatureBase58,
  type FlashSolanaInstruction,
} from './flashSolanaTransaction.js'

export const FLASH_API_BASE_URL = 'https://flash.definitive.fi/v1'

const DEFAULT_SLIPPAGE_BPS = 50
const DEFAULT_POLL_INTERVAL_MS = 1_000
const DEFAULT_POLL_MAX_ATTEMPTS = 30
const NATIVE_EVM = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const NATIVE_SOL = '11111111111111111111111111111111'
const WSOL_MINT = 'So11111111111111111111111111111111111111112'
const APPROVE_SELECTOR = '095ea7b3'

/** Chain ids from the Flash supported-chains table. Solana uses Sendor's chain id. */
const FLASH_EVM_CHAIN: Record<number, string> = {
  1: 'ethereum',
  10: 'optimism',
  56: 'bsc',
  137: 'polygon',
  143: 'monad',
  999: 'hyperevm',
  8453: 'base',
  42161: 'arbitrum',
  43114: 'avalanche',
  4663: 'robinhood',
  5042: 'arc',
  9745: 'plasma',
  57073: 'ink',
}

const FILLED = 'ORDER_STATUS_FILLED'
const FAILED = new Set([
  'ORDER_STATUS_CANCELLED',
  'ORDER_STATUS_REJECTED',
  'ORDER_STATUS_TERMINATED',
])

export type FlashQuoteTransportConfig = {
  apiKey: string
  baseUrl?: string
  fetch?: FetchLike
  slippageBps?: number
  solanaRpcUrl?: string
  pollIntervalMs?: number
  pollMaxAttempts?: number
  sleep?: (ms: number) => Promise<void>
}

type FlashLeg = { amount?: string }

type FlashQuoteBody = {
  quoteId?: string
  from?: FlashLeg
  to?: FlashLeg
  evm?: {
    approveTx?: { to?: string; data?: string } | null
    permitTypedData?: string | null
    orderTypedData?: string | null
  } | null
  svm?: {
    ataSetupIxs?: FlashSolanaInstruction[] | null
    delegateIx?: FlashSolanaInstruction | null
    sponsoredDelegateTx?: string | null
    orderMessage?: string | null
    nonce?: string | null
    deadline?: string | null
  } | null
  wrap?: {
    evmTx?: { to?: string; data?: string; value?: string } | null
    svmInstructions?: FlashSolanaInstruction[] | null
  } | null
  setupTxs?: string[] | null
}

export class FlashQuoteTransport implements QuoteTransport {
  readonly id = 'flash'
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: FetchLike
  private readonly slippageBps: number
  private readonly solanaRpcUrl: string | undefined
  private readonly pollIntervalMs: number
  private readonly pollMaxAttempts: number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(config: FlashQuoteTransportConfig) {
    if (!config.apiKey) {
      throw new SendorConfigError('FlashQuoteTransport requires apiKey')
    }
    this.apiKey = config.apiKey
    this.baseUrl = (config.baseUrl ?? FLASH_API_BASE_URL).replace(/\/$/, '')
    this.fetchImpl = config.fetch ?? fetch
    this.slippageBps = config.slippageBps ?? DEFAULT_SLIPPAGE_BPS
    this.solanaRpcUrl = config.solanaRpcUrl
    this.pollIntervalMs = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.pollMaxAttempts = config.pollMaxAttempts ?? DEFAULT_POLL_MAX_ATTEMPTS
    this.sleep = config.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  supports(request: QuoteRequest): boolean {
    if (request.tokenIn.chainId !== request.tokenOut.chainId) return false
    const chain = flashChain(request.tokenIn.chainId)
    if (!chain) return false
    if (chain === 'solana') {
      return (
        isSolanaSpendable(request.tokenIn.address) && isSolanaAddress(request.tokenOut.address)
      )
    }
    return isEvmSpendable(request.tokenIn.address) && isEvmAddress(request.tokenOut.address)
  }

  async quote(request: QuoteRequest): Promise<Quote> {
    if (!this.supports(request)) {
      throw new SendorTransportError(
        this.id,
        'Flash quotes same-chain swaps on its supported EVM chains and Solana',
      )
    }
    if (!request.taker) {
      throw new SendorConfigError('FlashQuoteTransport.quote requires request.taker')
    }
    const chain = flashChain(request.tokenIn.chainId)
    if (!chain) {
      throw new SendorTransportError(this.id, `Flash does not support chain ${request.tokenIn.chainId}`)
    }
    const svm = chain === 'solana'
    if (svm && !isSolanaAddress(request.taker)) {
      throw new SendorTransportError(this.id, 'Flash Solana taker must be a Solana address')
    }
    if (!svm && !isEvmAddress(request.taker)) {
      throw new SendorTransportError(this.id, 'Flash EVM taker must be an EVM address')
    }

    const spent = flashAsset(request.tokenIn.address, svm)
    const received = flashAsset(request.tokenOut.address, svm)
    const trade = {
      targetChain: chain,
      contraChain: chain,
      targetAsset: spent.address,
      contraAsset: received.address,
      side: 'sell' as const,
      qty: rawToDecimal(request.amountIn, request.tokenIn.decimals),
      orderType: 'market' as const,
      maxSlippage: slippageDecimal(request.slippageBps ?? this.slippageBps),
      ...(spent.nativeSol ? { svmUseNativeSOL: true } : {}),
    }
    const body = (await jsonFetch(this.fetchImpl, this.id, `${this.baseUrl}/quote`, {
      method: 'POST',
      headers: { 'x-definitive-api-key': this.apiKey },
      body: { ...trade, funderAddress: request.taker },
    })) as FlashQuoteBody

    const quoteId = stringField(body.quoteId)
    if (!quoteId) {
      throw new SendorTransportError(this.id, 'Flash quote is missing quoteId')
    }
    const amountOut = decimalToRaw(body.to?.amount, request.tokenOut.decimals)
    if (amountOut == null) {
      throw new SendorTransportError(this.id, 'Flash quote output amount could not be parsed')
    }

    const quote: SameChainQuote = svm
      ? this.solanaQuote(request, trade, body, quoteId, amountOut)
      : this.evmQuote(request, trade, body, quoteId, amountOut)
    return quote
  }

  private evmQuote(
    request: QuoteRequest,
    trade: Record<string, unknown>,
    body: FlashQuoteBody,
    quoteId: string,
    amountOut: bigint,
  ): SameChainQuote {
    const orderTypedData = stringField(body.evm?.orderTypedData)
    if (!orderTypedData) {
      throw new SendorTransportError(this.id, 'Flash EVM quote is missing orderTypedData')
    }
    const typedData = parseTypedData(orderTypedData)
    const permitTypedData = stringField(body.evm?.permitTypedData)
    const approve = body.evm?.approveTx
    const prepared: PreparedTx =
      approve?.to && approve.data
        ? { vm: 'evm', chainId: request.tokenIn.chainId, to: approve.to, data: approve.data }
        : {
            vm: 'evm',
            chainId: request.tokenIn.chainId,
            to: typedData.domain.verifyingContract,
            data: '0x',
          }
    let quote: SameChainQuote
    quote = {
      kind: 'same-chain',
      source: this.id,
      tokenIn: request.tokenIn,
      tokenOut: request.tokenOut,
      amountIn: request.amountIn,
      expectedAmountOut: amountOut,
      originChainId: request.tokenIn.chainId,
      originVm: 'evm',
      allowance: allowanceFromApprove(approve),
      prepared,
      executeOrigin: async (signTypedData, signTransaction) => {
        if (body.wrap?.evmTx) {
          await this.submitEvmWrap(request.tokenIn.chainId, body.wrap.evmTx, signTransaction)
        }
        const permitSignature = permitTypedData
          ? await signTypedData(parseTypedData(permitTypedData))
          : undefined
        const userSignature = await signTypedData(typedData)
        const submitted = (await jsonFetch(this.fetchImpl, this.id, `${this.baseUrl}/order`, {
          method: 'POST',
          headers: { 'x-definitive-api-key': this.apiKey },
          body: {
            ...trade,
            funderAddress: request.taker,
            quoteId,
            userSignature,
            evmOrderTypedData: orderTypedData,
            ...(permitTypedData && permitSignature
              ? { evmPermitTypedData: permitTypedData, evmPermitSignature: permitSignature }
              : {}),
          },
        })) as { orderId?: string }
        const orderId = stringField(submitted.orderId)
        if (!orderId) {
          throw new SendorTransportError(this.id, 'Flash order response is missing orderId')
        }
        return { hash: orderId }
      },
      waitForFill: ({ originHash }) =>
        this.waitForOrder({
          orderId: originHash,
          funder: request.taker ?? '',
          decimals: request.tokenOut.decimals,
          vm: 'evm',
          chainId: request.tokenIn.chainId,
          quote,
        }),
    }
    return quote
  }

  private solanaQuote(
    request: QuoteRequest,
    trade: Record<string, unknown>,
    body: FlashQuoteBody,
    quoteId: string,
    amountOut: bigint,
  ): SameChainQuote {
    const message = stringField(body.svm?.orderMessage)
    const nonce = stringField(body.svm?.nonce)
    const deadline = stringField(body.svm?.deadline)
    if (!message || !nonce || !deadline || !request.taker) {
      throw new SendorTransportError(this.id, 'Flash Solana quote is missing the order message')
    }
    const setupTxs = stringList(body.setupTxs)
    const setup = setupTxs.length > 0 ? [] : solanaSetupInstructions(body)
    const sponsored = stringField(body.svm?.sponsoredDelegateTx)
    let quote: SameChainQuote
    quote = {
      kind: 'same-chain',
      source: this.id,
      tokenIn: request.tokenIn,
      tokenOut: request.tokenOut,
      amountIn: request.amountIn,
      expectedAmountOut: amountOut,
      originChainId: request.tokenIn.chainId,
      originVm: 'svm',
      allowance: null,
      prepared: {
        vm: 'svm',
        chainId: request.tokenIn.chainId,
        serialized: getBase58Decoder().decode(new TextEncoder().encode(message)),
      },
      executeSvmOrigin: async ({ signMessage, signTransaction }) => {
        if (setupTxs.length > 0) {
          await this.submitSignedSetups(setupTxs, request, signTransaction)
        } else if (setup.length > 0) {
          await this.submitSolanaSetup(request.taker ?? '', setup, signTransaction)
        }
        const sponsoredSigned = sponsored
          ? await this.signSolana(sponsored, request, signTransaction)
          : undefined
        const signature = await signMessage(new TextEncoder().encode(message))
        if (signature.length !== 64) {
          throw new SendorTransportError(this.id, 'Flash Solana signature must be 64 bytes')
        }
        const submitted = (await jsonFetch(this.fetchImpl, this.id, `${this.baseUrl}/order`, {
          method: 'POST',
          headers: { 'x-definitive-api-key': this.apiKey },
          body: {
            ...trade,
            funderAddress: request.taker,
            quoteId,
            userSignature: getBase58Decoder().decode(signature),
            svmNonce: nonce,
            svmDeadline: deadline,
            ...(sponsoredSigned ? { svmSponsoredDelegateTx: sponsoredSigned } : {}),
          },
        })) as { orderId?: string }
        const orderId = stringField(submitted.orderId)
        if (!orderId) {
          throw new SendorTransportError(this.id, 'Flash order response is missing orderId')
        }
        return { hash: orderId }
      },
      waitForFill: ({ originHash }) =>
        this.waitForOrder({
          orderId: originHash,
          funder: request.taker ?? '',
          decimals: request.tokenOut.decimals,
          vm: 'svm',
          chainId: request.tokenIn.chainId,
          quote,
        }),
    }
    return quote
  }

  private async submitEvmWrap(
    chainId: number,
    wrap: { to?: string; data?: string; value?: string },
    signTransaction: ((prepared: PreparedTx) => Promise<SignedTx>) | undefined,
  ): Promise<void> {
    if (!wrap.to || !wrap.data || !signTransaction) {
      throw new SendorTransportError(this.id, 'Flash EVM quote needs a native wrap transaction')
    }
    const value = wrap.value && wrap.value !== '0' ? BigInt(wrap.value) : undefined
    const signed = await signTransaction({
      vm: 'evm',
      chainId,
      to: wrap.to,
      data: wrap.data,
      ...(value !== undefined ? { value } : {}),
    })
    const posted = await this.postSetup(signed.serialized)
    if (posted === 'pending') {
      throw new SendorTransportError(
        this.id,
        'Flash EVM wrap was broadcast and is still pending. Quote again after it confirms.',
      )
    }
  }

  private async signSolana(
    serialized: string,
    request: QuoteRequest,
    signTransaction: (prepared: SvmPreparedTx) => Promise<SignedTx>,
  ): Promise<string> {
    const signed = await signTransaction({
      vm: 'svm',
      chainId: request.tokenIn.chainId,
      serialized,
    })
    if (signed.vm !== 'svm' || !signed.serialized) {
      throw new SendorTransportError(this.id, 'Flash Solana setup signature is empty')
    }
    return signed.serialized
  }

  private async submitSignedSetups(
    setupTxs: readonly string[],
    request: QuoteRequest,
    signTransaction: (prepared: SvmPreparedTx) => Promise<SignedTx>,
  ): Promise<void> {
    for (const setupTx of setupTxs) {
      const signed = await this.signSolana(setupTx, request, signTransaction)
      const posted = await this.postSetup(signed)
      if (posted === 'pending') {
        if (!this.solanaRpcUrl) {
          throw new SendorConfigError(
            'FlashQuoteTransport requires solanaRpcUrl to confirm a pending Solana setup transaction',
          )
        }
        await this.waitForSolanaSignature(firstSignatureBase58(signed))
      }
    }
  }

  private async submitSolanaSetup(
    feePayer: string,
    instructions: readonly FlashSolanaInstruction[],
    signTransaction: (prepared: SvmPreparedTx) => Promise<SignedTx>,
  ): Promise<void> {
    if (!this.solanaRpcUrl) {
      throw new SendorConfigError(
        'FlashQuoteTransport requires solanaRpcUrl to submit Solana token setup',
      )
    }
    const blockhash = await this.latestBlockhash()
    const unsigned = compileUnsignedLegacyTransaction({ feePayer, blockhash, instructions })
    const signed = await signTransaction({
      vm: 'svm',
      chainId: SOLANA_CHAIN_ID,
      serialized: unsigned,
    })
    if (signed.vm !== 'svm' || !signed.serialized) {
      throw new SendorTransportError(this.id, 'Flash Solana setup signature is empty')
    }
    const signature = await this.sendSolanaTransaction(signed.serialized)
    await this.waitForSolanaSignature(signature)
  }

  private async sendSolanaTransaction(serialized: string): Promise<string> {
    const body = await this.solanaRpc<{ result?: string }>({
      method: 'sendTransaction',
      params: [serialized, { encoding: 'base64' }],
    })
    if (!body.result) {
      throw new SendorTransportError(this.id, 'Solana RPC did not return a signature')
    }
    return body.result
  }

  private async postSetup(signedSetupTx: string): Promise<'confirmed' | 'pending'> {
    const body = (await jsonFetch(this.fetchImpl, this.id, `${this.baseUrl}/setup-transaction`, {
      method: 'POST',
      headers: { 'x-definitive-api-key': this.apiKey },
      body: { signedSetupTx },
    })) as { status?: string }
    if (body.status === 'confirmed' || body.status === 'pending') return body.status
    throw new SendorTransportError(this.id, 'Flash setup transaction was not accepted')
  }

  private async latestBlockhash(): Promise<string> {
    const body = await this.solanaRpc<{ result?: { value?: { blockhash?: string } } }>({
      method: 'getLatestBlockhash',
      params: [{ commitment: 'confirmed' }],
    })
    const blockhash = body.result?.value?.blockhash
    if (!blockhash) {
      throw new SendorTransportError(this.id, 'Solana RPC did not return a blockhash')
    }
    return blockhash
  }

  private async solanaRpc<T>(payload: { method: string; params: unknown }): Promise<T> {
    if (!this.solanaRpcUrl) {
      throw new SendorConfigError(
        'FlashQuoteTransport requires solanaRpcUrl to submit Solana token setup',
      )
    }
    const body = (await jsonFetch(this.fetchImpl, this.id, this.solanaRpcUrl, {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: payload.method, params: payload.params },
    })) as T & { error?: { message?: string } }
    if (body.error) {
      throw new SendorTransportError(
        this.id,
        body.error.message ?? 'Solana RPC request failed',
      )
    }
    return body
  }

  private async waitForSolanaSignature(signature: string): Promise<void> {
    for (let attempt = 0; attempt < this.pollMaxAttempts; attempt += 1) {
      const body = await this.solanaRpc<{
        result?: { value?: Array<{ err?: unknown; confirmationStatus?: string | null } | null> }
      }>({
        method: 'getSignatureStatuses',
        params: [[signature], { searchTransactionHistory: true }],
      })
      const status = body.result?.value?.[0]
      if (status?.err) {
        throw new SendorTransportError(this.id, 'Flash Solana setup transaction failed')
      }
      if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') {
        return
      }
      await this.sleep(this.pollIntervalMs)
    }
    throw new SendorTransportError(this.id, 'Timed out waiting for the Flash Solana setup transaction')
  }

  private async waitForOrder(input: {
    orderId: string
    funder: string
    decimals: number
    vm: 'evm' | 'svm'
    chainId: number
    quote: SameChainQuote
  }): Promise<SwapResult> {
    const url = new URL(`${this.baseUrl}/orders/${encodeURIComponent(input.orderId)}`)
    url.searchParams.set('funderAddress', input.funder)
    let last = 'unknown'
    for (let attempt = 0; attempt < this.pollMaxAttempts; attempt += 1) {
      const body = (await jsonFetch(this.fetchImpl, this.id, url.toString(), {
        headers: { 'x-definitive-api-key': this.apiKey },
      })) as {
        order?: {
          status?: string
          closeReason?: string | null
          filled?: { contraAmount?: string | null }
        }
        fills?: Array<{ transactionId?: string; contraAmount?: string }>
      }
      const status = body.order?.status ?? 'unknown'
      last = status
      if (status === FILLED) {
        return filledResult(input, body.order?.filled?.contraAmount, body.fills ?? [])
      }
      if (FAILED.has(status)) {
        const reason = body.order?.closeReason
        const failed: FailedResult = {
          status: 'failed',
          quote: input.quote,
          chainId: input.chainId,
          transactionId: input.orderId,
          error: new SendorTransportError(
            this.id,
            reason ? `Flash order ${status}: ${reason}` : `Flash order ${status}`,
          ),
        }
        return failed
      }
      await this.sleep(this.pollIntervalMs)
    }
    throw new SendorTransportError(
      this.id,
      `Timed out waiting for Flash order ${input.orderId} (last status ${last})`,
    )
  }
}

function filledResult(
  input: {
    decimals: number
    vm: 'evm' | 'svm'
    chainId: number
    quote: SameChainQuote
    orderId: string
  },
  contraAmount: string | null | undefined,
  fills: readonly { transactionId?: string; contraAmount?: string }[],
): SwapResult {
  const amountText =
    contraAmount ?? fills.map((fill) => fill.contraAmount).find((amount) => amount && amount !== '0')
  const amountOut = decimalToRaw(amountText, input.decimals)
  if (amountOut == null) {
    throw new SendorTransportError('flash', 'Flash fill amount could not be parsed')
  }
  const transactionId =
    fills.map((fill) => fill.transactionId).find((id) => id && id.length > 0) ?? input.orderId
  const filledAt = Date.now()
  if (input.vm === 'svm') {
    const filled: SvmSwapResult = {
      chainType: 'svm',
      status: 'success',
      quote: input.quote,
      amountIn: input.quote.amountIn,
      amountOut,
      chainId: input.chainId,
      transactionId,
      signature: transactionId,
      slot: null,
      confirmationStatus: 'confirmed',
      filledAt,
      txReceipt: {
        chainType: 'svm',
        signature: transactionId,
        chainId: input.chainId,
        slot: null,
        confirmationStatus: 'confirmed',
        transaction: null,
      },
    }
    return filled
  }
  const filled: EvmSwapResult = {
    chainType: 'evm',
    status: 'success',
    quote: input.quote,
    amountIn: input.quote.amountIn,
    amountOut,
    chainId: input.chainId,
    transactionId,
    hash: transactionId,
    blockNumber: 0n,
    gasUsed: 0n,
    filledAt,
    txReceipt: {
      chainType: 'evm',
      hash: transactionId,
      chainId: input.chainId,
      status: 'success',
      blockNumber: 0n,
      gasUsed: 0n,
      logs: [],
    },
  }
  return filled
}

function solanaSetupInstructions(body: FlashQuoteBody): FlashSolanaInstruction[] {
  const instructions: FlashSolanaInstruction[] = []
  for (const instruction of body.svm?.ataSetupIxs ?? []) instructions.push(instruction)
  for (const instruction of body.wrap?.svmInstructions ?? []) instructions.push(instruction)
  if (body.svm?.delegateIx && !stringField(body.svm.sponsoredDelegateTx)) {
    instructions.push(body.svm.delegateIx)
  }
  return instructions
}

function flashChain(chainId: number): string | null {
  if (chainId === SOLANA_CHAIN_ID) return 'solana'
  return FLASH_EVM_CHAIN[chainId] ?? null
}

function flashAsset(
  address: string,
  svm: boolean,
): { address: string; nativeSol: boolean } {
  if (!svm && address.toLowerCase() === NATIVE_EVM) return { address: NATIVE_EVM, nativeSol: false }
  if (svm && address === NATIVE_SOL) return { address: WSOL_MINT, nativeSol: true }
  return { address, nativeSol: false }
}

function isEvmSpendable(address: string): boolean {
  return isEvmAddress(address) || address.toLowerCase() === NATIVE_EVM
}

function isSolanaSpendable(address: string): boolean {
  return isSolanaAddress(address) || address === NATIVE_SOL
}

function allowanceFromApprove(
  approve: { to?: string; data?: string } | null | undefined,
): QuoteAllowance | null {
  if (!approve?.to || !isEvmAddress(approve.to) || !approve.data) return null
  const parsed = approveAmount(approve.data)
  if (!parsed) return null
  return { spender: parsed.spender, amount: parsed.amount }
}

function approveAmount(calldata: string): { spender: string; amount: bigint } | null {
  if (!calldata.startsWith('0x')) return null
  const hex = calldata.slice(2)
  if (!hex.toLowerCase().startsWith(APPROVE_SELECTOR) || hex.length < 8 + 64 + 64) return null
  const spender = `0x${hex.slice(8 + 24, 8 + 64)}`
  if (!isEvmAddress(spender)) return null
  const amount = BigInt(`0x${hex.slice(8 + 64, 8 + 128)}`)
  return amount > 0n ? { spender, amount } : null
}

function parseTypedData(value: string): Eip712TypedData {
  let parsed: unknown
  try {
    parsed = JSON.parse(value) as unknown
  } catch {
    throw new SendorTransportError('flash', 'Flash typed data is not JSON')
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new SendorTransportError('flash', 'Flash typed data is not an object')
  }
  const record = parsed as Record<string, unknown>
  const domain = record.domain
  const types = record.types
  const message = record.message
  if (!domain || typeof domain !== 'object' || !types || typeof types !== 'object' || !message || typeof message !== 'object') {
    throw new SendorTransportError('flash', 'Flash typed data is missing domain, types, or message')
  }
  const domainRecord = domain as Record<string, unknown>
  const chainId = Number(domainRecord.chainId)
  const verifyingContract = domainRecord.verifyingContract
  if (!Number.isInteger(chainId) || typeof verifyingContract !== 'string' || !isEvmAddress(verifyingContract)) {
    throw new SendorTransportError('flash', 'Flash typed data domain is invalid')
  }
  const primaryType = record.primaryType
  if (typeof primaryType !== 'string' || !primaryType) {
    throw new SendorTransportError('flash', 'Flash typed data is missing primaryType')
  }
  return {
    domain: {
      name: String(domainRecord.name ?? ''),
      version: String(domainRecord.version ?? ''),
      chainId,
      verifyingContract,
    },
    types: typedFields(types as Record<string, unknown>),
    primaryType,
    message: message as Record<string, Eip712Value>,
  }
}

function typedFields(types: Record<string, unknown>): Record<string, readonly Eip712TypeField[]> {
  const fields: Record<string, Eip712TypeField[]> = {}
  for (const [name, value] of Object.entries(types)) {
    if (name === 'EIP712Domain' || !Array.isArray(value)) continue
    fields[name] = value.filter((field): field is Eip712TypeField => {
      if (!field || typeof field !== 'object') return false
      const record = field as Record<string, unknown>
      return typeof record.name === 'string' && typeof record.type === 'string'
    })
  }
  return fields
}

function rawToDecimal(amount: bigint, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new SendorTransportError('flash', 'Flash token decimals are invalid')
  }
  const base = 10n ** BigInt(decimals)
  const whole = amount / base
  const fraction = amount % base
  if (fraction === 0n) return whole.toString()
  const digits = fraction.toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${whole}.${digits}`
}

function decimalToRaw(value: string | null | undefined, decimals: number): bigint | null {
  if (!value || !/^\d+(\.\d+)?$/.test(value)) return null
  if (!Number.isInteger(decimals) || decimals < 0) return null
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length > decimals) return null
  const padded = fraction.padEnd(decimals, '0')
  return BigInt(whole ?? '0') * 10n ** BigInt(decimals) + BigInt(padded || '0')
}

function slippageDecimal(slippageBps: number): string {
  const bps =
    Number.isInteger(slippageBps) && slippageBps >= 0 && slippageBps < 10_000
      ? slippageBps
      : DEFAULT_SLIPPAGE_BPS
  const frac = String(bps).padStart(4, '0').replace(/0+$/, '')
  return frac.length === 0 ? '0' : `0.${frac}`
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function stringList(value: readonly string[] | null | undefined): string[] {
  return (value ?? []).filter((entry) => entry.length > 0)
}
