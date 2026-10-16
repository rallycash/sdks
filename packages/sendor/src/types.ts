import { SendorConfigError } from './errors.js'
import type { Lamports } from './svm/landing.js'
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
  /** Relay Hyperliquid withdrawals require `v2`. Other quoters ignore it. */
  protocolVersion?: 'v2'
}

export type EvmPreparedTx = {
  vm: 'evm'
  chainId: number
  to: string
  data: string
  value?: bigint
}

export type Eip712TypeField = {
  name: string
  type: string
}

export type Eip712Value =
  | string
  | number
  | boolean
  | null
  | Eip712Value[]
  | { [key: string]: Eip712Value }

export type Eip712TypedData = {
  domain: {
    name: string
    version: string
    chainId: number
    verifyingContract: string
  }
  types: Record<string, readonly Eip712TypeField[]>
  primaryType: string
  message: Record<string, Eip712Value>
}

export type RelaySignaturePost = {
  endpoint: string
  method: string
  body: Record<string, unknown>
}

export type EvmPreparedSignature = {
  vm: 'evm'
  kind: 'signature'
  chainId: number
  id: string
  typedData: Eip712TypedData
  post: RelaySignaturePost
  signatureFormat: 'relay' | 'hyperliquid'
}

export type SvmPreparedTx = {
  vm: 'svm'
  chainId: number
  serialized: string
}

export type PreparedTx = EvmPreparedTx | EvmPreparedSignature | SvmPreparedTx

export function isEvmPreparedSignature(
  prepared: PreparedTx,
): prepared is EvmPreparedSignature {
  return prepared.vm === 'evm' && 'kind' in prepared && prepared.kind === 'signature'
}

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
  gasLimit?: bigint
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
  filledAt: number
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

/** ERC-20 spender and raw amount the quote will pull. Null when no approval is required. */
export type QuoteAllowance = {
  spender: string
  amount: bigint
}

type QuoteBase = {
  source: string
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  expectedAmountOut: bigint
  minAmountOut?: bigint
  originChainId: number
  originVm: Vm
  /** Set by quoters that know the ERC-20 allowance. SVM quotes use null. */
  allowance?: QuoteAllowance | null
  prepared: PreparedTx
  timings?: SwapTimings
  executeOrigin?: (
    signTypedData: (typedData: Eip712TypedData) => Promise<string>,
    signTransaction?: (prepared: PreparedTx) => Promise<SignedTx>,
  ) => Promise<{ hash: string }>
  executeSvmOrigin?: (input: {
    signMessage: (message: Uint8Array) => Promise<Uint8Array>
    signTransaction: (prepared: SvmPreparedTx) => Promise<SignedTx>
    rpc?: SvmRpcLike
    broadcast?: (prepared: SvmPreparedTx) => Promise<{ hash: string }>
  }) => Promise<{ hash: string }>
  waitForFill?: (input: { originHash: string }) => Promise<SwapResult>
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

export type QuoteContext = {
  rpcUrl: string
}

export type QuoteTransport = {
  id: string
  supports(request: QuoteRequest): boolean
  quote(request: QuoteRequest, context?: QuoteContext): Promise<Quote | SvmCompilePending>
  svmCompileChainId?(request: QuoteRequest): number | undefined
  evmRpcChainId?(request: QuoteRequest): number | undefined
}

export type TransactionPollOptions = {
  intervalMs?: number
  maxIntervalMs?: number
}

export type WaitForTransactionOptions = {
  timeout?: number
  poll?: TransactionPollOptions
}

export type TokenBalanceRead = {
  tokenAddress: string
  walletAddress: string
  blockNumber: bigint
}

/**
 * The chain decides the exact bytes the wallet signs and returns a submit bound to that
 * decision. EVM returns `prepared` unchanged.
 */
export type ChainTransport = {
  chainId: number
  vm: Vm
  prepareSend(prepared: PreparedTx, order: SendOrder): Promise<PendingSend>
  waitForTransaction(hash: string, options?: WaitForTransactionOptions): Promise<TxReceipt>
  readTokenBalance?(input: TokenBalanceRead): Promise<bigint>
}

export type SendOrder = {
  quote: Quote
  landing: LandingRequest
  /** False submits on public RPC and does not append a landing tip. Setup sends use this. */
  applyLanding?: boolean
}

export type PendingSend = {
  prepared: PreparedTx
  /** Resolves on the first target that accepts. Never aborts the others. */
  submit(signed: SignedTx): Promise<Submitted>
}

export type Submitted = {
  /** Derived locally from the signed bytes, never taken from a provider response. */
  hash: string
  landing: LandingReport | null
}

/** The user's MEV pill. `reduced` and `secure` route identically on Solana today. */
export type MevMode = 'fast' | 'reduced' | 'secure'

export type UsdCents = bigint & { readonly __brand: 'UsdCents' }

export function usdCents(cents: bigint): UsdCents {
  if (cents < 0n) throw new SendorConfigError('usdCents must not be negative')
  return cents as UsdCents
}

export type LandingRequest = {
  /** Overrides the order value Sendor infers from a stablecoin leg of the quote. */
  orderValueUsdCents?: UsdCents
  /** Omit for auto. `reduced` or `secure` always tips and skips public RPCs. */
  mev?: MevMode
}

export type TipSkipReason =
  | 'below-tip-threshold'
  | 'co-signed'
  | 'too-large'
  | 'removed-by-signer'

/** Labels, not URLs, so API keys never reach logs. */
export type LandingTargetId = `temporal:${string}` | `rpc:${number}`

export type LandingReport = {
  /** Read back from the signed bytes. Null when no tip was signed. */
  tipLamports: Lamports | null
  mev: MevMode
  /** Why the signed bytes carry no tip. */
  tipSkipped: TipSkipReason | null
  targets: readonly LandingTargetId[]
  acceptedBy: LandingTargetId
}

type WalletTransportBase<V extends Vm> = {
  address: string
  chainId: number
  vm: V
  rpcUrl?: string
}

type WalletSignFor<V extends Vm> = V extends 'evm'
  ? {
      signTransaction(prepared: EvmPreparedTx): Promise<EvmSignedTx>
      signTypedData(typedData: Eip712TypedData): Promise<string>
    }
  : V extends 'svm'
    ? {
        signTransaction(prepared: SvmPreparedTx): Promise<SvmSignedTx>
        signMessage(message: Uint8Array): Promise<Uint8Array>
      }
    : never

/** EVM wallets must sign typed data. Solana wallets must sign messages. */
export type WalletTransportFor<V extends Vm> = V extends unknown
  ? WalletTransportBase<V> & WalletSignFor<V>
  : never

export type EvmWalletTransport = WalletTransportFor<'evm'>
export type SvmWalletTransport = WalletTransportFor<'svm'>
export type WalletTransport = WalletTransportFor<Vm>

export type SwapStage =
  | 'requested'
  | 'quoted'
  | 'prepared'
  | 'signed'
  | 'submitted'
  | 'confirmed'
  | 'filled'

export type SwapEventStatus = 'ok' | 'failed'

export type SwapTimings = {
  requestedAt?: number
  quotePreparedAt?: number
  transactionPreparedAt?: number
  signedAt?: number
  submittedAt?: number
  confirmedAt?: number
  filledAt?: number
}

export type SwapEvent = {
  stage: SwapStage
  status: SwapEventStatus
  at: number
  quote?: Quote
  hash?: string
  error?: unknown
}

export type SwapHooks = {
  onSwapEvent?: (event: SwapEvent) => void | Promise<void>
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
  landing?: LandingRequest
}

export type SwapConfirmation = {
  txReceipt: TxReceipt
  confirmedAt: number
}

export type ExecutedSwap = {
  hash: string
  quote: Quote
  sentAt: number
  timings: SwapTimings
  landing: LandingReport | null
  waitForConfirmation: (options?: WaitForTransactionOptions) => Promise<SwapConfirmation>
  waitForSwapResult: () => Promise<SwapResult>
}
