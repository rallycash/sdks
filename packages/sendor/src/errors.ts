import type { QuoteRequest } from './types.js'

export class SendorError extends Error {
  readonly _isSendorError = true as const
  static readonly errorName: string = 'SendorError'

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = new.target.errorName
  }

  /**
   * @description Bundle-safe check that `error` is this class. `instanceof` misses the same class loaded from a second copy.
   */
  static matchesError<T extends SendorError>(
    this: { readonly errorName: string; prototype: T },
    error: unknown,
  ): error is T {
    return (
      error instanceof Error &&
      '_isSendorError' in error &&
      error._isSendorError === true &&
      error.name === this.errorName
    )
  }
}

export class SendorConfigError extends SendorError {
  static override readonly errorName: string = 'SendorConfigError'

  constructor(message: string) {
    super(message)
  }
}

export class SendorNoQuoterError extends SendorError {
  static override readonly errorName: string = 'SendorNoQuoterError'
  readonly request: QuoteRequest

  constructor(request: QuoteRequest) {
    super(
      `no quote transport supports ${request.tokenIn.chainId}:${request.tokenIn.address} -> ${request.tokenOut.chainId}:${request.tokenOut.address}`,
    )
    this.request = request
  }
}

export class SendorQuoteError extends SendorError {
  static override readonly errorName: string = 'SendorQuoteError'
  readonly errors: unknown[]

  constructor(errors: unknown[]) {
    super('all quote transports failed')
    this.errors = errors
  }
}

export class SendorNoWalletError extends SendorError {
  static override readonly errorName: string = 'SendorNoWalletError'

  constructor() {
    super('send requires a wallet transport')
  }
}

export class SendorNoChainError extends SendorError {
  static override readonly errorName: string = 'SendorNoChainError'

  constructor(chainId: number, vm: string) {
    super(`no chain transport registered for ${vm} chain ${chainId}`)
  }
}

export class SendorWalletMismatchError extends SendorError {
  static override readonly errorName: string = 'SendorWalletMismatchError'

  constructor(message: string) {
    super(message)
  }
}

export class SendorTransportError extends SendorError {
  static override readonly errorName: string = 'SendorTransportError'
  readonly source: string

  constructor(source: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.source = source
  }
}

export class SwapPreparationFailed extends SendorError {
  static override readonly errorName: string = 'SwapPreparationFailed'

  constructor(cause: unknown) {
    super(composeErrorMessage('swap preparation failed', underlyingMessage(cause)), { cause })
  }
}

export class TransactionReverted extends SendorError {
  static override readonly errorName: string = 'TransactionReverted'
  readonly txHash: string
  readonly reason: string | null

  constructor({
    txHash,
    reason,
    cause,
  }: {
    txHash: string
    reason?: string | null
    cause?: unknown
  }) {
    const detail = reason?.trim() ? reason.trim() : null
    const base = detail
      ? `transaction ${txHash} reverted: ${detail}`
      : `transaction ${txHash} reverted`
    super(composeErrorMessage(base, underlyingMessage(cause)), causeOptions(cause))
    this.txHash = txHash
    this.reason = detail
  }
}

export class TransactionDropped extends SendorError {
  static override readonly errorName: string = 'TransactionDropped'
  readonly txHash: string

  constructor(txHash: string, cause?: unknown) {
    const base = txHash
      ? `Transaction ${txHash} was dropped from mempool`
      : 'Transaction was dropped from mempool'
    super(composeErrorMessage(base, underlyingMessage(cause)), causeOptions(cause))
    this.txHash = txHash
  }
}

export class OutOfGas extends SendorError {
  static override readonly errorName: string = 'OutOfGas'
  readonly txHash: string
  readonly gasUsed: bigint
  readonly gasLimit: bigint

  constructor({
    txHash,
    gasUsed,
    gasLimit,
  }: {
    txHash: string
    gasUsed: bigint
    gasLimit: bigint
  }) {
    super(`transaction ${txHash} reverted: out of gas (used ${gasUsed} of ${gasLimit})`)
    this.txHash = txHash
    this.gasUsed = gasUsed
    this.gasLimit = gasLimit
  }
}

export class InsufficientBalance extends SendorError {
  static override readonly errorName: string = 'InsufficientBalance'
  readonly txHash: string
  readonly reason: string | null
  readonly balance: bigint | null
  readonly amountIn: bigint | null

  constructor({
    txHash,
    reason,
    balance,
    amountIn,
    cause,
  }: {
    txHash: string
    reason?: string | null
    balance?: bigint | null
    amountIn?: bigint | null
    cause?: unknown
  }) {
    const detail = reason?.trim() ? reason.trim() : null
    const had = balance ?? null
    const needed = amountIn ?? null
    const base = detail
      ? `transaction ${txHash} reverted: ${detail}`
      : had != null && needed != null
        ? `transaction ${txHash} reverted: balance ${had} is below amount in ${needed}`
        : `transaction ${txHash} reverted: insufficient balance`
    super(composeErrorMessage(base, underlyingMessage(cause)), causeOptions(cause))
    this.txHash = txHash
    this.reason = detail
    this.balance = had
    this.amountIn = needed
  }
}

export class TransactionTimeout extends SendorError {
  static override readonly errorName: string = 'TransactionTimeout'
  readonly txHash: string

  constructor(txHash: string, cause?: unknown) {
    const base = txHash
      ? `timed out waiting for transaction ${txHash}`
      : 'timed out waiting for transaction'
    super(composeErrorMessage(base, underlyingMessage(cause)), causeOptions(cause))
    this.txHash = txHash
  }
}

export class SlippageExceeded extends SendorError {
  static override readonly errorName: string = 'SlippageExceeded'
  readonly reason: string | null
  readonly expectedMinAmountOut: bigint | null
  readonly quotedAmountOut: bigint | null
  readonly amountOut: bigint | null

  constructor(
    input: {
      reason?: string | null
      expectedMinAmountOut?: bigint | null
      quotedAmountOut?: bigint | null
      amountOut?: bigint | null
      cause?: unknown
    } = {},
  ) {
    const reason = input.reason?.trim() ? input.reason.trim() : null
    const expectedMinAmountOut = input.expectedMinAmountOut ?? null
    const quotedAmountOut = input.quotedAmountOut ?? null
    const amountOut = input.amountOut ?? null
    const base =
      reason != null
        ? `slippage exceeded: ${reason}`
        : expectedMinAmountOut != null && amountOut != null
          ? `slippage exceeded: amountOut ${amountOut} is below minimum ${expectedMinAmountOut}`
          : 'slippage exceeded'
    super(composeErrorMessage(base, underlyingMessage(input.cause)), causeOptions(input.cause))
    this.reason = reason
    this.expectedMinAmountOut = expectedMinAmountOut
    this.quotedAmountOut = quotedAmountOut
    this.amountOut = amountOut
  }
}

function underlyingMessage(cause: unknown): string | null {
  if (cause instanceof Error) {
    const message = cause.message.trim()
    return message.length > 0 ? message : null
  }
  if (typeof cause === 'string') {
    const message = cause.trim()
    return message.length > 0 ? message : null
  }
  return null
}

function composeErrorMessage(prefix: string, original: string | null): string {
  if (!original) return prefix
  if (prefix.includes(original) || original.includes(prefix)) {
    return prefix.includes(original) ? prefix : original
  }
  return `${prefix}: ${original}`
}

function causeOptions(cause: unknown): { cause: unknown } | undefined {
  return cause === undefined ? undefined : { cause }
}
