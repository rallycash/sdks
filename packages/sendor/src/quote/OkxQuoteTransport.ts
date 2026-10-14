import { hmac } from '@noble/hashes/hmac'
import { sha256 } from '@noble/hashes/sha2'
import { getBase58Encoder, getBase64Decoder } from '@solana/kit'
import { isEvmAddress, isSolanaAddress } from '../address.js'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import { SOLANA_CHAIN_ID } from '../svm/solanaChainId.js'
import type {
  EvmPreparedTx,
  Quote,
  QuoteAllowance,
  QuoteRequest,
  QuoteTransport,
  SvmPreparedTx,
} from '../types.js'

export const OKX_DEX_API_BASE_URL = 'https://web3.okx.com'
export const OKX_SWAP_PATH = '/api/v6/dex/aggregator/swap'

/** OKX chainIndex for Solana. Sendor's Solana chain id is not 501. */
export const OKX_SOLANA_CHAIN_INDEX = '501'

const DEFAULT_SLIPPAGE_BPS = 50

export type OkxQuoteTransportConfig = {
  apiKey: string
  secretKey: string
  passphrase: string
  baseUrl?: string
  fetch?: FetchLike
  slippageBps?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function slippagePercent(slippageBps: number): string {
  const bps =
    Number.isInteger(slippageBps) && slippageBps >= 0 && slippageBps < 10_000
      ? slippageBps
      : DEFAULT_SLIPPAGE_BPS
  const whole = Math.floor(bps / 100)
  const hundredths = bps % 100
  if (hundredths === 0) return String(whole)
  return `${whole}.${String(hundredths).padStart(2, '0').replace(/0+$/, '')}`
}

function okxChainIndex(chainId: number): string | null {
  if (chainId === SOLANA_CHAIN_ID) return OKX_SOLANA_CHAIN_INDEX
  if (Number.isSafeInteger(chainId) && chainId > 0) return String(chainId)
  return null
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/**
 * @description HMAC-SHA256 for the OK-ACCESS-SIGN header.
 * Hermes exposes `crypto` without `subtle`, so this does not use Web Crypto.
 */
export async function okxAccessSign(secret: string, message: string): Promise<string> {
  const signature = hmac(
    sha256,
    new TextEncoder().encode(secret),
    new TextEncoder().encode(message),
  )
  return bytesToBase64(signature)
}

function firstSwap(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body)) return null
  const data = body.data
  if (Array.isArray(data)) {
    const first = data[0]
    return isRecord(first) ? first : null
  }
  return isRecord(data) ? data : null
}

function okxFailureMessage(body: unknown, status: number): string {
  if (!isRecord(body)) return `OKX request failed (${status})`
  const msg = stringField(body, 'msg')
  if (msg) return msg
  const code = body.code
  if (typeof code === 'string' && code !== '0') return `OKX request failed (${code})`
  return `OKX request failed (${status})`
}

function base58TransactionToBase64(value: string): string {
  try {
    return getBase64Decoder().decode(getBase58Encoder().encode(value))
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'invalid base58'
    throw new SendorTransportError('okx', `OKX Solana transaction is not base58: ${detail}`)
  }
}

export class OkxQuoteTransport implements QuoteTransport {
  readonly id = 'okx'
  private readonly apiKey: string
  private readonly secretKey: string
  private readonly passphrase: string
  private readonly baseUrl: string
  private readonly fetchImpl: FetchLike
  private readonly slippageBps: number

  constructor(config: OkxQuoteTransportConfig) {
    if (!config.apiKey || !config.secretKey || !config.passphrase) {
      throw new SendorConfigError(
        'OkxQuoteTransport requires apiKey, secretKey, and passphrase',
      )
    }
    this.apiKey = config.apiKey
    this.secretKey = config.secretKey
    this.passphrase = config.passphrase
    this.baseUrl = (config.baseUrl ?? OKX_DEX_API_BASE_URL).replace(/\/$/, '')
    this.fetchImpl = config.fetch ?? fetch
    this.slippageBps = config.slippageBps ?? DEFAULT_SLIPPAGE_BPS
  }

  supports(request: QuoteRequest): boolean {
    if (request.tokenIn.chainId !== request.tokenOut.chainId) return false
    if (request.tokenIn.chainId === SOLANA_CHAIN_ID) {
      return (
        isSolanaAddress(request.tokenIn.address) && isSolanaAddress(request.tokenOut.address)
      )
    }
    return isEvmAddress(request.tokenIn.address) && isEvmAddress(request.tokenOut.address)
  }

  async quote(request: QuoteRequest): Promise<Quote> {
    if (!this.supports(request)) {
      throw new SendorTransportError(
        this.id,
        'OKX quotes same-chain EVM and Solana swaps only',
      )
    }
    if (!request.taker) {
      throw new SendorConfigError('OkxQuoteTransport.quote requires request.taker')
    }

    const chainIndex = okxChainIndex(request.tokenIn.chainId)
    if (!chainIndex) {
      throw new SendorTransportError(
        this.id,
        `OKX does not support chain ${request.tokenIn.chainId}`,
      )
    }
    if (chainIndex === OKX_SOLANA_CHAIN_INDEX && !isSolanaAddress(request.taker)) {
      throw new SendorTransportError(this.id, 'OKX Solana taker must be a Solana address')
    }
    if (chainIndex !== OKX_SOLANA_CHAIN_INDEX && !isEvmAddress(request.taker)) {
      throw new SendorTransportError(this.id, 'OKX EVM taker must be an EVM address')
    }

    const params = new URLSearchParams({
      amount: request.amountIn.toString(),
      chainIndex,
      fromTokenAddress: request.tokenIn.address,
      slippagePercent: slippagePercent(request.slippageBps ?? this.slippageBps),
      toTokenAddress: request.tokenOut.address,
      userWalletAddress: request.taker,
    })
    if (chainIndex !== OKX_SOLANA_CHAIN_INDEX) {
      params.set('approveTransaction', 'true')
      params.set('approveAmount', request.amountIn.toString())
    }
    const query = `?${params.toString()}`
    const timestamp = new Date().toISOString()
    const url = `${this.baseUrl}${OKX_SWAP_PATH}${query}`
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'OK-ACCESS-KEY': this.apiKey,
        'OK-ACCESS-PASSPHRASE': this.passphrase,
        'OK-ACCESS-SIGN': await okxAccessSign(
          this.secretKey,
          `${timestamp}GET${OKX_SWAP_PATH}${query}`,
        ),
        'OK-ACCESS-TIMESTAMP': timestamp,
      },
    })
    const body = await response.json().catch(() => null)
    if (!response.ok || !isRecord(body) || body.code !== '0') {
      throw new SendorTransportError(this.id, okxFailureMessage(body, response.status))
    }

    const swap = firstSwap(body)
    if (!swap) {
      throw new SendorTransportError(this.id, 'OKX swap response is missing data')
    }
    const router = isRecord(swap.routerResult) ? swap.routerResult : null
    const amountOut = router ? stringField(router, 'toTokenAmount') : null
    if (!amountOut || !/^\d+$/.test(amountOut)) {
      throw new SendorTransportError(this.id, 'OKX swap is missing toTokenAmount')
    }

    const prepared =
      chainIndex === OKX_SOLANA_CHAIN_INDEX
        ? solanaPrepared(request, swap)
        : evmPrepared(request, swap)

    return {
      kind: 'same-chain',
      source: this.id,
      tokenIn: request.tokenIn,
      tokenOut: request.tokenOut,
      amountIn: request.amountIn,
      expectedAmountOut: BigInt(amountOut),
      originChainId: request.tokenIn.chainId,
      originVm: chainIndex === OKX_SOLANA_CHAIN_INDEX ? 'svm' : 'evm',
      allowance:
        chainIndex === OKX_SOLANA_CHAIN_INDEX ? null : allowanceFromOkxSwap(swap),
      prepared,
    }
  }
}

const APPROVE_SELECTOR = '095ea7b3'

/**
 * @description Allowance the OKX swap will pull.
 * `approveContract` is the token-approve spender. `tx.to` is not.
 * The amount covers both `fromTokenAmount` and the approve calldata amount.
 */
export function allowanceFromOkxSwap(swap: Record<string, unknown>): QuoteAllowance | null {
  const signature = okxApproveSignature(swap)
  if (!signature) return null
  const amount = coveringRawAmount(fromTokenAmount(swap), signature.approveAmount)
  if (amount == null) return null
  return { spender: signature.spender, amount }
}

function okxApproveSignature(
  swap: Record<string, unknown>,
): { spender: string; approveAmount: bigint | null } | null {
  const tx = isRecord(swap.tx) ? swap.tx : null
  if (!tx || !Array.isArray(tx.signatureData)) return null
  for (const entry of tx.signatureData) {
    const signature = approveSignatureFromEntry(entry)
    if (signature) return signature
  }
  return null
}

function approveSignatureFromEntry(
  entry: unknown,
): { spender: string; approveAmount: bigint | null } | null {
  if (typeof entry === 'string') {
    let parsed: unknown
    try {
      parsed = JSON.parse(entry) as unknown
    } catch {
      return null
    }
    return approveSignatureFromEntry(parsed)
  }
  if (!isRecord(entry)) return null
  const spender = stringField(entry, 'approveContract')
  if (!spender || !isEvmAddress(spender)) return null
  const approveAmount = amountFromApproveCalldata(entry.approveTxCalldata)
  return { spender, approveAmount }
}

function fromTokenAmount(swap: Record<string, unknown>): bigint | null {
  const router = isRecord(swap.routerResult) ? swap.routerResult : null
  if (!router) return null
  return positiveRawAmount(router.fromTokenAmount)
}

function amountFromApproveCalldata(calldata: unknown): bigint | null {
  if (typeof calldata !== 'string' || !calldata.startsWith('0x')) return null
  const hex = calldata.slice(2)
  if (!hex.toLowerCase().startsWith(APPROVE_SELECTOR) || hex.length < 8 + 64 + 64) return null
  return positiveRawAmount(`0x${hex.slice(8 + 64, 8 + 128)}`)
}

function coveringRawAmount(pullAmount: bigint | null, approveAmount: bigint | null): bigint | null {
  if (pullAmount != null && approveAmount != null) {
    return pullAmount > approveAmount ? pullAmount : approveAmount
  }
  return pullAmount ?? approveAmount
}

function positiveRawAmount(value: unknown): bigint | null {
  if (typeof value !== 'string') return null
  const decimal = /^\d+$/.test(value)
  const hex = /^0x[0-9a-fA-F]+$/.test(value)
  if (!decimal && !hex) return null
  const amount = BigInt(value)
  return amount > 0n ? amount : null
}

function evmPrepared(request: QuoteRequest, swap: Record<string, unknown>): EvmPreparedTx {
  const tx = isRecord(swap.tx) ? swap.tx : null
  const to = tx ? stringField(tx, 'to') : null
  const data = tx ? stringField(tx, 'data') : null
  if (!to || !isEvmAddress(to) || !data || !data.startsWith('0x')) {
    throw new SendorTransportError('okx', 'OKX EVM swap is missing transaction to or data')
  }
  const prepared: EvmPreparedTx = {
    vm: 'evm',
    chainId: request.tokenIn.chainId,
    to,
    data,
  }
  const value = tx ? stringField(tx, 'value') : null
  if (value && value !== '0') {
    if (!/^\d+$/.test(value)) {
      throw new SendorTransportError('okx', 'OKX EVM swap value is not an integer')
    }
    prepared.value = BigInt(value)
  }
  return prepared
}

function solanaPrepared(request: QuoteRequest, swap: Record<string, unknown>): SvmPreparedTx {
  const tx = isRecord(swap.tx) ? swap.tx : null
  const data = tx ? stringField(tx, 'data') : null
  if (!data || data.startsWith('0x')) {
    throw new SendorTransportError('okx', 'OKX Solana swap is missing a base58 transaction')
  }
  return {
    vm: 'svm',
    chainId: request.tokenIn.chainId,
    serialized: base58TransactionToBase64(data),
  }
}
