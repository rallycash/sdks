import type { SvmRpcLike } from './svm/svmRpc.js'
import type { SvmParsedTransaction } from './svm/svmTransaction.js'

export type Vm = 'evm' | 'svm'

export type ChainType = 'evm' | 'svm'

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

export type EvmSignedTx = {
  vm: 'evm'
  chainId: number
  serialized: string
}

export type SvmSignedTx = {
  vm: 'svm'
  chainId: number
  serialized: string
}

export type SignedTx = EvmSignedTx | SvmSignedTx

export type EvmTransferLog = {
  address?: string | null
  topics?: readonly (string | null)[] | null
  data?: string | null
}

export type EvmTxReceipt = {
  chainType: 'evm'
  hash: string
  chainId: number
  status: 'success' | 'reverted'
  blockNumber: bigint
  gasUsed: bigint
  logs: readonly EvmTransferLog[]
  revertReason?: string | null
}

export type { SvmAccountKey, SvmParsedTransaction, SvmTokenBalance } from './svm/svmTransaction.js'

export type SvmTxReceipt = {
  chainType: 'svm'
  signature: string
  chainId: number
  slot: number | null
  confirmationStatus: 'processed' | 'confirmed' | 'finalized'
  transaction: SvmParsedTransaction | null
}

export type TxReceipt = EvmTxReceipt | SvmTxReceipt

type SwapResultBase = {
  quote: Quote
  amountIn: bigint
  amountOut: bigint
  chainId: number
  transactionId: string
  status: 'success'
}

export type EvmSwapResult = SwapResultBase & {
  chainType: 'evm'
  hash: string
  blockNumber: bigint
  gasUsed: bigint
  txReceipt: EvmTxReceipt
}

export type SvmSwapResult = SwapResultBase & {
  chainType: 'svm'
  signature: string
  slot: number | null
  confirmationStatus: 'processed' | 'confirmed' | 'finalized'
  txReceipt: SvmTxReceipt
}

export type SuccessResult = EvmSwapResult | SvmSwapResult

export type FailedResult = {
  status: 'failed'
  quote: Quote
  chainId: number
  transactionId: string | null
  error: Error
  txReceipt?: TxReceipt
}

export type SwapResult = SuccessResult | FailedResult

type QuoteBase = {
  source: string
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  expectedAmountOut: bigint
  minAmountOut?: bigint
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

export type SvmCompilePending = {
  kind: 'svm-compile-pending'
  originChainId: number
  compile(rpc: SvmRpcLike): Promise<Quote>
}

export type QuoteTransport = {
  id: string
  supports(request: QuoteRequest): boolean
  quote(request: QuoteRequest): Promise<Quote | SvmCompilePending>
  svmCompileChainId?(request: QuoteRequest): number | undefined
}

export type ChainTransport = {
  chainId: number
  vm: Vm
  sendTransaction(signed: SignedTx): Promise<{ hash: string }>
  waitForTransaction(hash: string): Promise<TxReceipt>
}

export type WalletTransport = {
  address: string
  chainId: number
  vm: Vm
  signTransaction(prepared: PreparedTx): Promise<SignedTx>
}

export type SwapHooks = {
  onQuote?: (ctx: { quote: Quote }) => void | Promise<void>
  onSubmitted?: (ctx: { quote: Quote; hash: string }) => void | Promise<void>
  onOriginConfirmed?: (ctx: {
    quote: Quote
    hash: string
    receipt: TxReceipt
  }) => void | Promise<void>
  onFilled?: (ctx: SuccessResult) => void | Promise<void>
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

export type SwapConfirmation = {
  txReceipt: TxReceipt
  confirmedAt: number
}

export type ExecutedSwap = {
  hash: string
  quote: Quote
  sentAt: number
  waitForConfirmation: () => Promise<SwapConfirmation>
  waitForSwapResult: () => Promise<SwapResult>
}
