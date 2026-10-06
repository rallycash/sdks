import type {
  PreparedTx,
  Quote,
  QuoteRequest,
  QuoteTransport,
} from '../types.js'

export class MockQuoteTransport implements QuoteTransport {
  readonly id: string
  private readonly chainId: number | undefined
  private readonly expectedAmountOut: bigint | undefined
  private readonly prepared: PreparedTx | undefined

  constructor(options?: {
    id?: string
    chainId?: number
    expectedAmountOut?: bigint
    prepared?: PreparedTx
  }) {
    this.id = options?.id ?? 'mock'
    this.chainId = options?.chainId
    this.expectedAmountOut = options?.expectedAmountOut
    this.prepared = options?.prepared
  }

  supports(request: QuoteRequest): boolean {
    if (request.tokenIn.chainId !== request.tokenOut.chainId) {
      return false
    }
    if (this.chainId !== undefined) {
      return request.tokenIn.chainId === this.chainId
    }
    return true
  }

  async quote(request: QuoteRequest): Promise<Quote> {
    const originChainId = request.tokenIn.chainId
    return {
      kind: 'same-chain',
      source: this.id,
      tokenIn: request.tokenIn,
      tokenOut: request.tokenOut,
      amountIn: request.amountIn,
      expectedAmountOut: this.expectedAmountOut ?? request.amountIn,
      originChainId,
      originVm: 'evm',
      prepared:
        this.prepared ??
        ({
          vm: 'evm',
          chainId: originChainId,
          to: request.tokenOut.address,
          data: '0x',
        } satisfies PreparedTx),
    }
  }
}
