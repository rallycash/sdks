import { isEvmAddress, isSolanaAddress } from '../address.js'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import { jsonFetch, type FetchLike } from '../http/jsonFetch.js'
import { SOLANA_CHAIN_ID } from '../svm/solanaChainId.js'
import type {
  EvmPreparedTx,
  Quote,
  QuoteAllowance,
  QuoteRequest,
  QuoteTransport,
  SvmCompilePending,
  SvmPreparedTx,
} from '../types.js'
import {
  compileZeroExSolanaSwap,
  type ZeroExSolanaInstruction,
} from './compileZeroExSolanaSwap.js'

export const ZEROEX_API_BASE_URL = 'https://api.0x.org'

const DEFAULT_SLIPPAGE_BPS = 50

export type ZeroExSwapFee = {
  recipient: string
  bps: number
  token?: string
}

export type ZeroExQuoteTransportConfig = {
  apiKey: string
  baseUrl?: string
  fetch?: FetchLike
  slippageBps?: number
  chainIds?: number[]
  swapFee?: ZeroExSwapFee
  excludedSources?: string[]
}

type ZeroExQuoteResponse = {
  buyAmount?: string
  sellAmount?: string
  liquidityAvailable?: boolean
  issues?: {
    allowance?: {
      spender?: string
    } | null
  }
  transaction?: {
    to?: string
    data?: string
    value?: string
  }
}

type ZeroExSolanaSwapResponse = {
  amount_out?: string
  instructions?: ZeroExSolanaInstruction[]
  address_lookup_tables?: string[]
}

export class ZeroExQuoteTransport implements QuoteTransport {
  readonly id = '0x'
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: FetchLike
  private readonly slippageBps: number
  private readonly chainIds: number[] | undefined
  private readonly swapFee: ZeroExSwapFee | undefined
  private readonly excludedSources: string[] | undefined

  constructor(config: ZeroExQuoteTransportConfig) {
    if (!config.apiKey) {
      throw new SendorConfigError('ZeroExQuoteTransport requires apiKey')
    }
    this.apiKey = config.apiKey
    this.baseUrl = config.baseUrl ?? ZEROEX_API_BASE_URL
    this.fetchImpl = config.fetch ?? fetch
    this.slippageBps = config.slippageBps ?? DEFAULT_SLIPPAGE_BPS
    this.chainIds = config.chainIds
    this.swapFee = config.swapFee
    this.excludedSources = config.excludedSources
  }

  svmCompileChainId(request: QuoteRequest): number | undefined {
    if (!this.supports(request)) return undefined
    if (request.tokenIn.chainId !== SOLANA_CHAIN_ID) return undefined
    return SOLANA_CHAIN_ID
  }

  supports(request: QuoteRequest): boolean {
    if (request.tokenIn.chainId !== request.tokenOut.chainId) {
      return false
    }
    if (this.chainIds && !this.chainIds.includes(request.tokenIn.chainId)) {
      return false
    }
    if (isEvmAddress(request.tokenIn.address) && isEvmAddress(request.tokenOut.address)) {
      return true
    }
    return (
      request.tokenIn.chainId === SOLANA_CHAIN_ID &&
      isSolanaAddress(request.tokenIn.address) &&
      isSolanaAddress(request.tokenOut.address)
    )
  }

  async quote(request: QuoteRequest): Promise<Quote | SvmCompilePending> {
    if (
      request.tokenIn.chainId === SOLANA_CHAIN_ID &&
      request.tokenOut.chainId === SOLANA_CHAIN_ID
    ) {
      return this.quoteSolana(request)
    }
    return this.quoteEvm(request)
  }

  private async quoteSolana(request: QuoteRequest): Promise<SvmCompilePending> {
    if (
      !isSolanaAddress(request.tokenIn.address) ||
      !isSolanaAddress(request.tokenOut.address) ||
      (request.taker !== undefined && !isSolanaAddress(request.taker))
    ) {
      throw new SendorTransportError(this.id, 'Solana swap requires base58 addresses')
    }
    if (!request.taker) {
      throw new SendorConfigError('ZeroExQuoteTransport.quote requires request.taker')
    }

    const slippageBps = request.slippageBps ?? this.slippageBps
    const body: Record<string, unknown> = {
      amount_in: request.amountIn.toString(),
      taker: request.taker,
      token_in: request.tokenIn.address,
      token_out: request.tokenOut.address,
      slippage_bps: slippageBps,
    }
    if (this.swapFee) {
      const feeToken = this.swapFee.token ?? request.tokenIn.address
      const side =
        feeToken === request.tokenOut.address
          ? 'buy'
          : feeToken === request.tokenIn.address
            ? 'sell'
            : null
      if (!side) {
        throw new SendorConfigError('ZeroEx swap fee token must be the sell or buy mint')
      }
      body.swap_fee_ppm = String(this.swapFee.bps * 100)
      body.swap_fee_recipient = this.swapFee.recipient
      body.swap_fee_side = side
    }
    if (this.excludedSources?.length) {
      body.disabled_sources = this.excludedSources
    }

    const response = (await jsonFetch(
      this.fetchImpl,
      this.id,
      new URL('/solana/swap-instructions', this.baseUrl).toString(),
      {
        method: 'POST',
        headers: { '0x-api-key': this.apiKey },
        body,
      },
    )) as ZeroExSolanaSwapResponse

    if (!response.amount_out || !response.instructions?.length) {
      throw new SendorTransportError(
        this.id,
        '0x Solana swap is missing instructions or amount_out',
      )
    }

    const instructions = response.instructions
    const addressLookupTables = response.address_lookup_tables ?? []
    const feePayer = request.taker
    const expectedAmountOut = BigInt(response.amount_out)
    return {
      kind: 'svm-compile-pending',
      originChainId: request.tokenIn.chainId,
      compile: async (rpc) => {
        const serialized = await compileZeroExSolanaSwap({
          feePayer,
          instructions,
          addressLookupTables,
          rpc,
        })
        const prepared: SvmPreparedTx = {
          vm: 'svm',
          chainId: request.tokenIn.chainId,
          serialized,
        }
        return {
          kind: 'same-chain',
          source: this.id,
          tokenIn: request.tokenIn,
          tokenOut: request.tokenOut,
          amountIn: request.amountIn,
          expectedAmountOut,
          originChainId: request.tokenIn.chainId,
          originVm: 'svm',
          allowance: null,
          prepared,
        }
      },
    }
  }

  private async quoteEvm(request: QuoteRequest): Promise<Quote> {
    if (!isEvmAddress(request.tokenIn.address) || !isEvmAddress(request.tokenOut.address)) {
      throw new SendorTransportError(this.id, '0x EVM quote requires 0x addresses')
    }
    if (request.tokenIn.chainId !== request.tokenOut.chainId) {
      throw new SendorTransportError(this.id, '0x quotes same-chain pairs only')
    }
    if (!request.taker) {
      throw new SendorConfigError('ZeroExQuoteTransport.quote requires request.taker')
    }

    const url = new URL('/swap/allowance-holder/quote', this.baseUrl)
    url.searchParams.set('chainId', String(request.tokenIn.chainId))
    url.searchParams.set('sellToken', request.tokenIn.address)
    url.searchParams.set('buyToken', request.tokenOut.address)
    url.searchParams.set('sellAmount', request.amountIn.toString())
    url.searchParams.set(
      'slippageBps',
      String(request.slippageBps ?? this.slippageBps),
    )
    url.searchParams.set('taker', request.taker)
    if (this.swapFee) {
      url.searchParams.set('swapFeeRecipient', this.swapFee.recipient)
      url.searchParams.set('swapFeeBps', String(this.swapFee.bps))
      url.searchParams.set('swapFeeToken', this.swapFee.token ?? request.tokenIn.address)
    }
    if (this.excludedSources?.length) {
      url.searchParams.set('excludedSources', this.excludedSources.join(','))
    }

    const body = (await jsonFetch(this.fetchImpl, this.id, url.toString(), {
      headers: {
        '0x-api-key': this.apiKey,
        '0x-version': 'v2',
      },
    })) as ZeroExQuoteResponse

    if (body.liquidityAvailable === false) {
      throw new SendorTransportError(this.id, '0x quote has no liquidity')
    }
    const to = body.transaction?.to
    const data = body.transaction?.data
    const buyAmount = body.buyAmount
    if (!to || !data || !buyAmount) {
      throw new SendorTransportError(this.id, '0x quote is missing transaction or buyAmount')
    }

    const prepared: EvmPreparedTx = {
      vm: 'evm',
      chainId: request.tokenIn.chainId,
      to,
      data,
    }
    if (body.transaction?.value && body.transaction.value !== '0') {
      prepared.value = BigInt(body.transaction.value)
    }

    return {
      kind: 'same-chain',
      source: this.id,
      tokenIn: request.tokenIn,
      tokenOut: request.tokenOut,
      amountIn: request.amountIn,
      expectedAmountOut: BigInt(buyAmount),
      originChainId: request.tokenIn.chainId,
      originVm: 'evm',
      allowance: allowanceFromZeroExQuote(body, request.amountIn),
      prepared,
    }
  }
}

function allowanceFromZeroExQuote(
  body: ZeroExQuoteResponse,
  amountIn: bigint,
): QuoteAllowance | null {
  const spender = body.issues?.allowance?.spender
  if (!spender || !isEvmAddress(spender)) return null
  const sellAmount = positiveRawAmount(body.sellAmount)
  const amount = sellAmount ?? (amountIn > 0n ? amountIn : null)
  if (amount == null) return null
  return { spender, amount }
}

function positiveRawAmount(value: string | undefined): bigint | null {
  if (!value || !/^\d+$/.test(value)) return null
  const amount = BigInt(value)
  return amount > 0n ? amount : null
}
