import { isSolanaAddress } from '../address.js'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import { jsonFetch, type FetchLike } from '../http/jsonFetch.js'
import { SOLANA_CHAIN_ID } from '../svm/solanaChainId.js'
import type { Quote, QuoteRequest, QuoteTransport, SvmPreparedTx } from '../types.js'

export const JUPITER_API_BASE_URL = 'https://api.jup.ag/swap/v2'

const DEFAULT_SLIPPAGE_BPS = 50

export type JupiterQuoteTransportConfig = {
  apiKey: string
  baseUrl?: string
  fetch?: FetchLike
  slippageBps?: number
}

type JupiterOrderResponse = {
  transaction?: string | null
  outAmount?: string
  errorMessage?: string
}

function orderUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}/order`
}

export class JupiterQuoteTransport implements QuoteTransport {
  readonly id = 'jupiter'
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: FetchLike
  private readonly slippageBps: number

  constructor(config: JupiterQuoteTransportConfig) {
    if (!config.apiKey) {
      throw new SendorConfigError('JupiterQuoteTransport requires apiKey')
    }
    this.apiKey = config.apiKey
    this.baseUrl = config.baseUrl ?? JUPITER_API_BASE_URL
    this.fetchImpl = config.fetch ?? fetch
    this.slippageBps = config.slippageBps ?? DEFAULT_SLIPPAGE_BPS
  }

  supports(request: QuoteRequest): boolean {
    if (request.tokenIn.chainId !== request.tokenOut.chainId) {
      return false
    }
    if (request.tokenIn.chainId !== SOLANA_CHAIN_ID) {
      return false
    }
    return (
      isSolanaAddress(request.tokenIn.address) && isSolanaAddress(request.tokenOut.address)
    )
  }

  async quote(request: QuoteRequest): Promise<Quote> {
    if (!this.supports(request)) {
      throw new SendorTransportError(
        this.id,
        'Jupiter quotes Solana mints only',
      )
    }
    if (!request.taker) {
      throw new SendorConfigError('JupiterQuoteTransport.quote requires request.taker')
    }
    if (!isSolanaAddress(request.taker)) {
      throw new SendorTransportError(this.id, 'Jupiter taker must be a Solana address')
    }

    const url = new URL(orderUrl(this.baseUrl))
    url.searchParams.set('inputMint', request.tokenIn.address)
    url.searchParams.set('outputMint', request.tokenOut.address)
    url.searchParams.set('amount', request.amountIn.toString())
    url.searchParams.set('taker', request.taker)
    url.searchParams.set('slippageBps', String(request.slippageBps ?? this.slippageBps))

    const body = (await jsonFetch(this.fetchImpl, this.id, url.toString(), {
      headers: { 'x-api-key': this.apiKey },
    })) as JupiterOrderResponse

    if (!body.transaction) {
      throw new SendorTransportError(
        this.id,
        body.errorMessage ?? 'Jupiter order is missing a transaction',
      )
    }
    if (!body.outAmount) {
      throw new SendorTransportError(this.id, 'Jupiter order is missing outAmount')
    }

    const prepared: SvmPreparedTx = {
      vm: 'svm',
      chainId: request.tokenIn.chainId,
      serialized: body.transaction,
    }

    return {
      kind: 'same-chain',
      source: this.id,
      tokenIn: request.tokenIn,
      tokenOut: request.tokenOut,
      amountIn: request.amountIn,
      expectedAmountOut: BigInt(body.outAmount),
      originChainId: request.tokenIn.chainId,
      originVm: 'svm',
      prepared,
    }
  }
}
