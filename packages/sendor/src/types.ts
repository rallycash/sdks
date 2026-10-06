export type Vm = 'evm' | 'svm'

export type TokenRef = {
  chainId: number
  address: string
  decimals: number
}

export type QuoteRequest = {
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  slippageBps?: number
  taker?: string
}

export type EvmPreparedTx = {
  vm: 'evm'
  chainId: number
  to: string
  data: string
  value?: bigint
}

export type SvmPreparedTx = {
  vm: 'svm'
  chainId: number
  serialized: string
}

export type PreparedTx = EvmPreparedTx | SvmPreparedTx

export type TxReceipt = {
  hash: string
  chainId: number
  status: 'success' | 'reverted'
}

export type SwapResult = {
  quote: Quote
  originHash: string
  destinationHash?: string
  receipt: TxReceipt
}

type QuoteBase = {
  source: string
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  expectedAmountOut: bigint
  originChainId: number
  originVm: Vm
  prepared: PreparedTx
}

export type SameChainQuote = QuoteBase & {
  kind: 'same-chain'
}

export type CrossChainQuote = QuoteBase & {
  kind: 'cross-chain'
  destinationChainId: number
  destinationVm: Vm
  waitForFill: (input: { originHash: string }) => Promise<SwapResult>
}

export type Quote = SameChainQuote | CrossChainQuote

export type QuoteTransport = {
  id: string
  supports(request: QuoteRequest): boolean
  quote(request: QuoteRequest): Promise<Quote>
}

export type ChainTransport = {
  chainId: number
  vm: Vm
  waitForTransaction(hash: string): Promise<TxReceipt>
}

export type WalletTransport = {
  address: string
  chainId: number
  vm: Vm
  send(prepared: PreparedTx): Promise<{ hash: string }>
}

export type SwapHooks = {
  onQuote?: (ctx: { quote: Quote }) => void | Promise<void>
  onSubmitted?: (ctx: { quote: Quote; hash: string }) => void | Promise<void>
  onOriginConfirmed?: (ctx: {
    quote: Quote
    hash: string
    receipt: TxReceipt
  }) => void | Promise<void>
  onFilled?: (ctx: SwapResult) => void | Promise<void>
  onFailed?: (ctx: { quote: Quote; error: unknown }) => void | Promise<void>
}

export type SendorConfig = {
  quoters: QuoteTransport[]
  chains: ChainTransport[]
  defaultWallet?: WalletTransport
  hooks?: SwapHooks
}

export type SendInput = {
  quote: Quote
  wallet?: WalletTransport
  hooks?: SwapHooks
}

export type ExecutedSwap = {
  hash: string
  quote: Quote
  waitForConfirmation: () => Promise<TxReceipt>
  waitForResult: () => Promise<SwapResult>
}
