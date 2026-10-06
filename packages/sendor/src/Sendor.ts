import {
  classifySwapFailure,
  landedSwapError,
  slippageFromOutput,
} from './classifySwapFailure.js'
import {
  SendorConfigError,
  SendorNoChainError,
  SendorNoQuoterError,
  SendorNoWalletError,
  SendorQuoteError,
  SendorTransportError,
  SendorWalletMismatchError,
  SwapPreparationFailed,
  TransactionTimeout,
} from './errors.js'
import { mergeHooks } from './mergeHooks.js'
import { getAmountsReceivedFromBlockReceipt } from './evm/getAmountFromTransferLogs.js'
import { getBalanceChange } from './svm/getBalanceChange.js'
import type { SvmRpcLike } from './svm/svmRpc.js'
import type {
  ChainTransport,
  Eip712TypedData,
  EvmTxReceipt,
  ExecutedSwap,
  FailedResult,
  Quote,
  SwapConfirmation,
  QuoteRequest,
  QuoteTransport,
  SendInput,
  SendorConfig,
  SignedTx,
  SuccessResult,
  SvmCompilePending,
  SwapHooks,
  SwapResult,
  TxReceipt,
  WaitForTransactionOptions,
  WalletTransport,
} from './types.js'

function chainKey(vm: string, chainId: number): string {
  return `${vm}:${chainId}`
}

export class Sendor {
  private readonly quoters: QuoteTransport[]
  private readonly chains: Map<string, ChainTransport>
  private readonly defaultWallet: WalletTransport | undefined
  private readonly hooks: SwapHooks

  constructor(config: SendorConfig) {
    if (config.quoters.length === 0) {
      throw new SendorConfigError('Sendor requires at least one quote transport')
    }
    if (config.chains.length === 0) {
      throw new SendorConfigError('Sendor requires at least one chain transport')
    }

    const chains = new Map<string, ChainTransport>()
    for (const chain of config.chains) {
      const key = chainKey(chain.vm, chain.chainId)
      if (chains.has(key)) {
        throw new SendorConfigError(
          `duplicate chain transport for ${chain.vm} chain ${chain.chainId}`,
        )
      }
      chains.set(key, chain)
    }

    this.quoters = config.quoters
    this.chains = chains
    this.defaultWallet = config.defaultWallet
    this.hooks = config.hooks ?? {}
  }

  async quote(request: QuoteRequest): Promise<Quote> {
    if (request.amountIn <= 0n) {
      throw new SendorConfigError('quote amountIn must be greater than 0')
    }

    const eligible = this.quoters.filter((quoter) => quoter.supports(request))
    if (eligible.length === 0) {
      throw new SendorNoQuoterError(request)
    }

    const settled = await Promise.allSettled(
      eligible.map((quoter) => this.quoteOne(quoter, request)),
    )
    const quotes: Quote[] = []
    const errors: unknown[] = []
    for (const result of settled) {
      if (result.status === 'fulfilled') {
        quotes.push(result.value)
      } else {
        errors.push(result.reason)
      }
    }

    if (quotes.length === 0) {
      if (errors.length > 0 && errors.every((error) => error instanceof SendorNoChainError)) {
        throw errors[0]
      }
      throw new SendorQuoteError(errors)
    }

    const best = quotes.reduce((best, candidate) =>
      candidate.expectedAmountOut > best.expectedAmountOut ? candidate : best,
    )
    const quote = bindSlippageBound(best, request.slippageBps)

    await this.hooks.onQuote?.({ quote })
    return quote
  }

  async send(input: SendInput): Promise<ExecutedSwap> {
    const hooks = mergeHooks(this.hooks, input.hooks)
    const { quote } = input

    let wallet: WalletTransport
    let chain: ChainTransport | undefined
    let signed: SignedTx | undefined
    let signTypedData: ((typedData: Eip712TypedData) => Promise<string>) | undefined
    try {
      const selected = input.wallet ?? this.defaultWallet
      if (!selected) {
        throw new SendorNoWalletError()
      }
      wallet = selected
      const signatureOrigin = quote.executeOrigin !== undefined
      if (
        wallet.vm !== quote.originVm ||
        (!signatureOrigin && wallet.chainId !== quote.originChainId)
      ) {
        throw new SendorWalletMismatchError(
          `wallet ${wallet.vm}:${wallet.chainId} does not match origin ${quote.originVm}:${quote.originChainId}`,
        )
      }
      if (wallet.vm !== quote.prepared.vm) {
        throw new SendorWalletMismatchError(
          `wallet vm ${wallet.vm} does not match prepared tx vm ${quote.prepared.vm}`,
        )
      }

      if (quote.executeOrigin) {
        if (!wallet.signTypedData) {
          throw new SendorConfigError('signature origin requires wallet.signTypedData')
        }
        signTypedData = wallet.signTypedData
      } else {
        const registered = this.chains.get(chainKey(quote.originVm, quote.originChainId))
        if (!registered) {
          throw new SendorNoChainError(quote.originChainId, quote.originVm)
        }
        chain = registered

        signed = await wallet.signTransaction(quote.prepared)
        if (signed.vm !== wallet.vm || signed.chainId !== wallet.chainId) {
          throw new SendorWalletMismatchError(
            `wallet ${wallet.vm}:${wallet.chainId} cannot sign ${signed.vm}:${signed.chainId}`,
          )
        }
      }
    } catch (error) {
      throw preparationFailure(error)
    }

    let hash: string
    try {
      if (quote.executeOrigin) {
        if (!signTypedData) {
          throw new SendorConfigError('signature origin requires wallet.signTypedData')
        }
        const submitted = await quote.executeOrigin(signTypedData)
        hash = submitted.hash
      } else {
        if (!chain || !signed) {
          throw new SendorConfigError('missing signed origin transaction')
        }
        const sent = await chain.sendTransaction(signed)
        hash = sent.hash
      }
    } catch (error) {
      if (isChainValidationError(error)) throw preparationFailure(error)
      return failedSend({ quote, hooks, error })
    }

    const sentAt = Date.now()
    await hooks.onSubmitted?.({ quote, hash })

    let confirmation: Promise<SwapConfirmation> | undefined
    let result: Promise<SwapResult> | undefined
    const begin = (options?: WaitForTransactionOptions) => {
      if (confirmation && result) return { confirmation, result }
      const origin = chain
        ? this.confirmOrigin({
            chain,
            hash,
            quote,
            hooks,
            ...(options !== undefined ? { options } : {}),
          })
        : this.confirmSignatureOrigin({ hash, quote, hooks })
      const settled = this.settleResult({
        confirmation: origin,
        hash,
        quote,
        hooks,
        taker: wallet.address,
      })
      void settled.catch(() => undefined)
      confirmation = origin
      result = settled
      return { confirmation: origin, result: settled }
    }

    // Macrotask, not a microtask: `await send()` resumes before this timer, so a
    // synchronous `waitForConfirmation(options)` still supplies the deadline.
    void setTimeout(() => {
      begin()
    }, 0)

    return {
      hash,
      quote,
      sentAt,
      waitForConfirmation: (options) => begin(options).confirmation,
      waitForSwapResult: () => begin().result,
    }
  }

  private async quoteOne(quoter: QuoteTransport, request: QuoteRequest): Promise<Quote> {
    const svmChainId = quoter.svmCompileChainId?.(request)
    if (svmChainId !== undefined) this.svmRpcFor(svmChainId)
    const result = await quoter.quote(request)
    if (!isSvmCompilePending(result)) return result
    return result.compile(this.svmRpcFor(result.originChainId))
  }

  private svmRpcFor(chainId: number): SvmRpcLike {
    const chain = this.chains.get(chainKey('svm', chainId))
    if (!chain || !hasSvmRpc(chain)) {
      throw new SendorNoChainError(chainId, 'svm')
    }
    return chain.rpc
  }

  private async confirmOrigin({
    chain,
    hash,
    quote,
    hooks,
    options,
  }: {
    chain: ChainTransport
    hash: string
    quote: Quote
    hooks: SwapHooks
    options?: WaitForTransactionOptions
  }): Promise<SwapConfirmation> {
    try {
      const txReceipt = await chain.waitForTransaction(hash, options)
      const confirmedAt = Date.now()
      await hooks.onOriginConfirmed?.({ quote, hash, receipt: txReceipt })
      return { txReceipt, confirmedAt }
    } catch (error) {
      const classified = classifySwapFailure(error, hash, quote.originVm)
      if (TransactionTimeout.matchesError(classified)) throw classified
      throw error
    }
  }

  private async confirmSignatureOrigin({
    hash,
    quote,
    hooks,
  }: {
    hash: string
    quote: Quote
    hooks: SwapHooks
  }): Promise<SwapConfirmation> {
    const txReceipt: EvmTxReceipt = {
      chainType: 'evm',
      hash,
      chainId: quote.originChainId,
      status: 'success',
      blockNumber: 0n,
      gasUsed: 0n,
      logs: [],
    }
    const confirmedAt = Date.now()
    await hooks.onOriginConfirmed?.({ quote, hash, receipt: txReceipt })
    return { txReceipt, confirmedAt }
  }

  private async settleResult({
    confirmation,
    hash,
    quote,
    hooks,
    taker,
  }: {
    confirmation: Promise<SwapConfirmation>
    hash: string
    quote: Quote
    hooks: SwapHooks
    taker: string
  }): Promise<SwapResult> {
    let observed: SwapConfirmation | undefined
    try {
      observed = await confirmation
      const receipt = observed.txReceipt
      const landed = landedSwapError(receipt)
      if (landed) {
        const failed = toFailedResult(quote, transactionIdOf(receipt), landed, receipt)
        await hooks.onFailed?.({ quote, error: failed.error })
        return failed
      }
      const filled =
        quote.kind === 'same-chain'
          ? successFromReceipt(quote, receipt, taker)
          : await quote.waitForFill({ originHash: hash })
      if (filled.status === 'failed') {
        const error = classifySwapFailure(filled.error, filled.transactionId, quote.originVm)
        const failed = error === filled.error ? filled : { ...filled, error }
        await hooks.onFailed?.({ quote, error: failed.error })
        return failed
      }
      const shortfall = slippageFromOutput(quote, filled.amountOut, filled.txReceipt)
      if (shortfall) {
        const failed = toFailedResult(
          quote,
          filled.transactionId,
          shortfall,
          filled.txReceipt,
        )
        await hooks.onFailed?.({ quote, error: failed.error })
        return failed
      }
      await hooks.onFilled?.(filled)
      return filled
    } catch (error) {
      const classified = classifySwapFailure(error, hash, quote.originVm)
      if (TransactionTimeout.matchesError(classified)) {
        await hooks.onFailed?.({ quote, error: classified })
        throw classified
      }
      const failed = toFailedResult(quote, hash, classified, observed?.txReceipt)
      await hooks.onFailed?.({ quote, error: failed.error })
      return failed
    }
  }
}

function successFromReceipt(
  quote: Quote,
  receipt: TxReceipt,
  taker: string,
): SuccessResult {
  if (receipt.chainType === 'evm') {
    return {
      chainType: 'evm',
      status: 'success',
      quote,
      amountIn: quote.amountIn,
      amountOut: getAmountsReceivedFromBlockReceipt(receipt, taker, quote.tokenOut.address),
      chainId: receipt.chainId,
      transactionId: receipt.hash,
      hash: receipt.hash,
      blockNumber: receipt.blockNumber,
      gasUsed: receipt.gasUsed,
      txReceipt: receipt,
    }
  }
  if (!receipt.transaction) {
    throw new SendorTransportError(
      'svm',
      `transaction ${receipt.signature} is missing parsed meta`,
    )
  }
  const { change } = getBalanceChange({
    transaction: receipt.transaction,
    accountAddress: taker,
    tokenAddress: quote.tokenOut.address,
  })
  return {
    chainType: 'svm',
    status: 'success',
    quote,
    amountIn: quote.amountIn,
    amountOut: change,
    chainId: receipt.chainId,
    transactionId: receipt.signature,
    signature: receipt.signature,
    slot: receipt.slot,
    confirmationStatus: receipt.confirmationStatus,
    txReceipt: receipt,
  }
}

function failedSend({
  quote,
  hooks,
  error,
}: {
  quote: Quote
  hooks: SwapHooks
  error: unknown
}): ExecutedSwap {
  const failed = toFailedResult(quote, null, error)
  const settled = (async () => {
    await hooks.onFailed?.({ quote, error: failed.error })
    return failed
  })()
  void settled.catch(() => undefined)
  return {
    hash: '',
    quote,
    sentAt: Date.now(),
    waitForConfirmation: async () => {
      await settled
      throw failed.error
    },
    waitForSwapResult: () => settled,
  }
}

function toFailedResult(
  quote: Quote,
  transactionId: string | null,
  error: unknown,
  txReceipt?: TxReceipt,
): FailedResult {
  return {
    status: 'failed',
    quote,
    chainId: quote.originChainId,
    transactionId,
    error: classifySwapFailure(error, transactionId, quote.originVm),
    ...(txReceipt ? { txReceipt } : {}),
  }
}

function transactionIdOf(receipt: TxReceipt): string {
  return receipt.chainType === 'evm' ? receipt.hash : receipt.signature
}

function bindSlippageBound(quote: Quote, slippageBps: number | undefined): Quote {
  if (quote.minAmountOut != null || slippageBps == null) return quote
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) return quote
  return {
    ...quote,
    minAmountOut: (quote.expectedAmountOut * BigInt(10_000 - slippageBps)) / 10_000n,
  }
}

function preparationFailure(error: unknown): SwapPreparationFailed {
  if (SwapPreparationFailed.matchesError(error)) return error
  return new SwapPreparationFailed(error)
}

function isChainValidationError(error: unknown): boolean {
  if (!(error instanceof SendorTransportError)) return false
  const message = error.message
  return (
    message.includes('cannot send') ||
    message.includes('does not match chain') ||
    message.includes('signed transaction is empty') ||
    message.includes('empty signature') ||
    message.includes('did not return base64')
  )
}

function isSvmCompilePending(
  value: Quote | SvmCompilePending,
): value is SvmCompilePending {
  return value.kind === 'svm-compile-pending'
}

function hasSvmRpc(
  chain: ChainTransport,
): chain is ChainTransport & { rpc: SvmRpcLike } {
  if (chain.vm !== 'svm' || !('rpc' in chain)) return false
  const rpc = chain.rpc
  return (
    typeof rpc === 'object' &&
    rpc !== null &&
    'getLatestBlockhash' in rpc &&
    typeof rpc.getLatestBlockhash === 'function'
  )
}
