import { isEvmAddress } from '../address.js'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import { jsonFetch, type FetchLike } from '../http/jsonFetch.js'
import type {
  EvmPreparedTx,
  Quote,
  QuoteRequest,
  QuoteTransport,
} from '../types.js'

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
  transaction?: {
    to?: string
    data?: string
    value?: string
  }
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

  supports(request: QuoteRequest): boolean {
    if (request.tokenIn.chainId !== request.tokenOut.chainId) {
      return false
    }
    if (!isEvmAddress(request.tokenIn.address) || !isEvmAddress(request.tokenOut.address)) {
      return false
    }
    if (this.chainIds && !this.chainIds.includes(request.tokenIn.chainId)) {
      return false
    }
    return true
  }

  async quote(request: QuoteRequest): Promise<Quote> {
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
      prepared,
    }
  }
}
