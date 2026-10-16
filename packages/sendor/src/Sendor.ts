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
import { isEvmPreparedSignature } from './types.js'
import type {
  ChainTransport,
  Eip712TypedData,
  EvmSwapResult,
  ExecutedSwap,
  FailedResult,
  LandingReport,
  LandingRequest,
  PendingSend,
  PreparedTx,
  Quote,
  SwapConfirmation,
  QuoteRequest,
  QuoteTransport,
  SendInput,
  SendorConfig,
  SignedTx,
  SuccessResult,
  SvmCompilePending,
  SvmPreparedTx,
  SvmSwapResult,
  SvmWalletTransport,
  SwapEvent,
  SwapHooks,
  SwapResult,
  SwapStage,
  SwapTimings,
  TxReceipt,
  WaitForTransactionOptions,
  WalletTransport,
} from './types.js'

function chainKey(vm: string, chainId: number): string {
  return `${vm}:${chainId}`
}

function signPrepared(wallet: WalletTransport, prepared: PreparedTx): Promise<SignedTx> {
  if (wallet.vm === 'evm') {
    if (prepared.vm !== 'evm' || isEvmPreparedSignature(prepared)) {
      throw new SendorWalletMismatchError(
        prepared.vm !== 'evm'
          ? `evm wallet cannot sign ${prepared.vm} transaction`
          : 'evm wallet cannot sign a typed-data signature as a transaction',
      )
    }
    return wallet.signTransaction(prepared)
  }
  if (prepared.vm !== 'svm') {
    throw new SendorWalletMismatchError(`svm wallet cannot sign ${prepared.vm} transaction`)
  }
  return wallet.signTransaction(prepared)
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

  private readTokenInBalance(vm: string, chainId: number) {
    const chain = this.chains.get(chainKey(vm, chainId))
    if (!chain?.readTokenBalance) return undefined
    const read = chain.readTokenBalance.bind(chain)
    return (input: {
      tokenAddress: string
      walletAddress: string
      blockNumber: bigint
    }) => read(input)
  }

  async quote(request: QuoteRequest): Promise<Quote> {
    if (request.amountIn <= 0n) {
      throw new SendorConfigError('quote amountIn must be greater than 0')
    }

    const requestedAt = Date.now()
    await emitSwapEvent(this.hooks, {
      stage: 'requested',
      status: 'ok',
      at: requestedAt,
    })

    const eligible = this.quoters.filter((quoter) => quoter.supports(request))
    if (eligible.length === 0) {
      const error = new SendorNoQuoterError(request)
      await emitSwapEvent(this.hooks, {
        stage: 'quoted',
        status: 'failed',
        at: Date.now(),
        error,
      })
      throw error
    }

    const settled = await Promise.allSettled(
      eligible.map((quoter) => this.quoteOne(quoter, request)),
    )
    const quotes: TimedQuote[] = []
    const errors: unknown[] = []
    for (const result of settled) {
      if (result.status === 'fulfilled') {
        quotes.push(result.value)
      } else {
        errors.push(result.reason)
      }
    }

    if (quotes.length === 0) {
      const error =
        errors.length > 0 && errors.every((cause) => cause instanceof SendorNoChainError)
          ? errors[0]
          : new SendorQuoteError(errors)
      await emitSwapEvent(this.hooks, {
        stage: 'quoted',
        status: 'failed',
        at: Date.now(),
        error,
      })
      throw error
    }

    const best = quotes.reduce((winner, candidate) =>
      candidate.quote.expectedAmountOut > winner.quote.expectedAmountOut ? candidate : winner,
    )
    const quote: Quote = {
      ...bindSlippageBound(best.quote, request.slippageBps),
      timings: {
        requestedAt,
        quotePreparedAt: best.quotedAt,
        transactionPreparedAt: best.preparedAt,
      },
    }
    await emitSwapEvent(this.hooks, {
      stage: 'quoted',
      status: 'ok',
      at: best.quotedAt,
      quote,
    })
    await emitSwapEvent(this.hooks, {
      stage: 'prepared',
      status: 'ok',
      at: best.preparedAt,
      quote,
    })
    return quote
  }

  async send(input: SendInput): Promise<ExecutedSwap> {
    const hooks = mergeHooks(this.hooks, input.hooks)
    const { quote } = input

    let wallet: WalletTransport
    let chain: ChainTransport | undefined
    let submit: PendingSend['submit'] | undefined
    let signed: SignedTx | undefined
    let signTypedData: ((typedData: Eip712TypedData) => Promise<string>) | undefined
    let signedAt: number | undefined
    let signedEmitted = false
    try {
      const selected = input.wallet ?? this.defaultWallet
      if (!selected) {
        throw new SendorNoWalletError()
      }
      wallet = selected
      const signatureOrigin =
        quote.executeOrigin !== undefined || quote.executeSvmOrigin !== undefined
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

      if (quote.executeSvmOrigin) {
        if (wallet.vm !== 'svm') {
          throw new SendorWalletMismatchError(
            `wallet ${wallet.vm}:${wallet.chainId} cannot sign a Solana origin`,
          )
        }
      } else if (quote.executeOrigin) {
        if (wallet.vm !== 'evm') {
          throw new SendorWalletMismatchError(
            `wallet ${wallet.vm}:${wallet.chainId} cannot sign an EVM origin`,
          )
        }
        const sign = wallet.signTypedData.bind(wallet)
        signTypedData = async (typedData) => {
          const signature = await sign(typedData)
          const at = Date.now()
          signedAt = at
          signedEmitted = true
          await emitSwapEvent(hooks, { stage: 'signed', status: 'ok', at, quote })
          return signature
        }
      } else {
        const registered = this.chains.get(chainKey(quote.originVm, quote.originChainId))
        if (!registered) {
          throw new SendorNoChainError(quote.originChainId, quote.originVm)
        }
        chain = registered

        const pending = await registered.prepareSend(quote.prepared, {
          quote,
          landing: input.landing ?? {},
        })
        submit = pending.submit
        signed = await signPrepared(wallet, pending.prepared)
        if (signed.vm !== wallet.vm || signed.chainId !== wallet.chainId) {
          throw new SendorWalletMismatchError(
            `wallet ${wallet.vm}:${wallet.chainId} cannot sign ${signed.vm}:${signed.chainId}`,
          )
        }
        const at = Date.now()
        signedAt = at
        signedEmitted = true
        await emitSwapEvent(hooks, { stage: 'signed', status: 'ok', at, quote })
      }
    } catch (error) {
      const wrapped = preparationFailure(error)
      if (!signedEmitted) {
        await emitSwapEvent(hooks, {
          stage: 'signed',
          status: 'failed',
          at: Date.now(),
          quote,
          error: wrapped,
        })
      }
      throw wrapped
    }

    let hash: string
    let landing: LandingReport | null = null
    try {
      if (quote.executeSvmOrigin) {
        if (wallet.vm !== 'svm') {
          throw new SendorWalletMismatchError(
            `wallet ${wallet.vm}:${wallet.chainId} cannot sign a Solana origin`,
          )
        }
        const svmWallet = wallet
        const svmChain = this.optionalSvmChain(quote.originChainId)
        const signMessage = svmWallet.signMessage.bind(svmWallet)
        const submitted = await quote.executeSvmOrigin({
          signMessage: async (message) => {
            const signature = await signMessage(message)
            const at = Date.now()
            signedAt = at
            signedEmitted = true
            await emitSwapEvent(hooks, { stage: 'signed', status: 'ok', at, quote })
            return signature
          },
          signTransaction: (prepared) => svmWallet.signTransaction(prepared),
          ...(svmChain
            ? {
                rpc: svmChain.rpc,
                broadcast: (prepared) =>
                  broadcastOnSvmChain({
                    chain: svmChain,
                    wallet: svmWallet,
                    prepared,
                    quote,
                    landing: input.landing ?? {},
                  }),
              }
            : {}),
        })
        hash = submitted.hash
      } else if (quote.executeOrigin) {
        if (wallet.vm !== 'evm' || !signTypedData) {
          throw new SendorWalletMismatchError(
            `wallet ${wallet.vm}:${wallet.chainId} cannot sign an EVM origin`,
          )
        }
        const submitted = await quote.executeOrigin(signTypedData, (prepared) =>
          signPrepared(wallet, prepared),
        )
        hash = submitted.hash
      } else {
        if (!submit || !signed) {
          throw new SendorConfigError('missing signed origin transaction')
        }
        const sent = await submit(signed)
        hash = sent.hash
        landing = sent.landing
      }
    } catch (error) {
      const stage: SwapStage = signedAt === undefined ? 'signed' : 'submitted'
      if (isChainValidationError(error)) {
        const wrapped = preparationFailure(error)
        await emitSwapEvent(hooks, {
          stage,
          status: 'failed',
          at: Date.now(),
          quote,
          error: wrapped,
        })
        throw wrapped
      }
      return failedSend({ quote, hooks, error, stage, signedAt })
    }

    const submittedAt = Date.now()
    const timings: SwapTimings = {
      ...quote.timings,
      ...(signedAt !== undefined ? { signedAt } : {}),
      submittedAt,
    }
    await emitSwapEvent(hooks, {
      stage: 'submitted',
      status: 'ok',
      at: submittedAt,
      quote,
      hash,
    })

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
      sentAt: submittedAt,
      timings,
      landing,
      waitForConfirmation: (options) => begin(options).confirmation,
      waitForSwapResult: () => begin().result,
    }
  }

  private async quoteOne(quoter: QuoteTransport, request: QuoteRequest): Promise<TimedQuote> {
    const svmChainId = quoter.svmCompileChainId?.(request)
    if (svmChainId !== undefined) this.svmRpcFor(svmChainId)
    const evmChainId = quoter.evmRpcChainId?.(request)
    const context =
      evmChainId === undefined ? undefined : { rpcUrl: this.simulationRpcUrl(evmChainId) }
    const result = await quoter.quote(request, context)
    const quotedAt = Date.now()
    if (!isSvmCompilePending(result)) {
      return { quote: result, quotedAt, preparedAt: quotedAt }
    }
    const quote = await result.compile(this.svmRpcFor(result.originChainId))
    return { quote, quotedAt, preparedAt: Date.now() }
  }

  private simulationRpcUrl(chainId: number): string {
    const wallet = this.defaultWallet
    const walletRpcUrl = wallet?.vm === 'evm' && wallet.chainId === chainId ? wallet.rpcUrl?.trim() : undefined
    if (walletRpcUrl) return walletRpcUrl
    return this.evmRpcUrlFor(chainId)
  }

  private evmRpcUrlFor(chainId: number): string {
    const chain = this.chains.get(chainKey('evm', chainId))
    if (!chain || !hasEvmRpcUrls(chain)) {
      throw new SendorNoChainError(chainId, 'evm')
    }
    const rpcUrl = chain.rpcUrls.find((url) => url.trim())
    if (!rpcUrl) throw new SendorNoChainError(chainId, 'evm')
    return rpcUrl.trim()
  }

  private optionalSvmChain(
    chainId: number,
  ): (ChainTransport & { rpc: SvmRpcLike }) | undefined {
    const chain = this.chains.get(chainKey('svm', chainId))
    if (!chain || !hasSvmRpc(chain)) return undefined
    return chain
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
      await emitSwapEvent(hooks, {
        stage: 'confirmed',
        status: 'ok',
        at: confirmedAt,
        quote,
        hash,
      })
      return { txReceipt, confirmedAt }
    } catch (error) {
      const classified = classifySwapFailure(error, hash, quote.originVm)
      await emitSwapEvent(hooks, {
        stage: 'confirmed',
        status: 'failed',
        at: Date.now(),
        quote,
        hash,
        error: classified,
      })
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
    const txReceipt: TxReceipt =
      quote.originVm === 'svm'
        ? {
            chainType: 'svm',
            signature: hash,
            chainId: quote.originChainId,
            slot: null,
            confirmationStatus: 'confirmed',
            transaction: null,
          }
        : {
            chainType: 'evm',
            hash,
            chainId: quote.originChainId,
            status: 'success',
            blockNumber: 0n,
            gasUsed: 0n,
            logs: [],
          }
    const confirmedAt = Date.now()
    await emitSwapEvent(hooks, {
      stage: 'confirmed',
      status: 'ok',
      at: confirmedAt,
      quote,
      hash,
    })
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
      const readTokenInBalance = this.readTokenInBalance(quote.originVm, quote.originChainId)
      const landed = await landedSwapError(receipt, {
        amountIn: quote.amountIn,
        tokenInAddress: quote.tokenIn.address,
        taker,
        ...(readTokenInBalance ? { readTokenInBalance } : {}),
      })
      if (landed) {
        const failed = toFailedResult(quote, transactionIdOf(receipt), landed, receipt)
        await emitSwapEvent(hooks, {
          stage: 'filled',
          status: 'failed',
          at: Date.now(),
          quote,
          hash,
          error: failed.error,
        })
        return failed
      }
      const filled = quote.waitForFill
        ? await quote.waitForFill({ originHash: hash })
        : successFromReceipt(quote, receipt, taker)
      if (filled.status === 'failed') {
        const error = classifySwapFailure(filled.error, filled.transactionId, quote.originVm)
        const failed = error === filled.error ? filled : { ...filled, error }
        await emitSwapEvent(hooks, {
          stage: 'filled',
          status: 'failed',
          at: Date.now(),
          quote,
          hash,
          error: failed.error,
        })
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
        await emitSwapEvent(hooks, {
          stage: 'filled',
          status: 'failed',
          at: Date.now(),
          quote,
          hash,
          error: failed.error,
        })
        return failed
      }
      const filledAt = Date.now()
      const stamped = stampFilledAt(filled, filledAt)
      await emitSwapEvent(hooks, {
        stage: 'filled',
        status: 'ok',
        at: filledAt,
        quote,
        hash,
      })
      return stamped
    } catch (error) {
      const classified = classifySwapFailure(error, hash, quote.originVm)
      if (TransactionTimeout.matchesError(classified)) throw classified
      if (observed) {
        const failed = toFailedResult(quote, hash, classified, observed.txReceipt)
        await emitSwapEvent(hooks, {
          stage: 'filled',
          status: 'failed',
          at: Date.now(),
          quote,
          hash,
          error: failed.error,
        })
        return failed
      }
      return toFailedResult(quote, hash, classified)
    }
  }
}

type PendingSuccess = Omit<EvmSwapResult, 'filledAt'> | Omit<SvmSwapResult, 'filledAt'>

function stampFilledAt<T extends PendingSuccess | SuccessResult>(
  result: T,
  filledAt: number,
): T & { filledAt: number } {
  return { ...result, filledAt }
}

function successFromReceipt(
  quote: Quote,
  receipt: TxReceipt,
  taker: string,
): PendingSuccess {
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
  stage,
  signedAt,
}: {
  quote: Quote
  hooks: SwapHooks
  error: unknown
  stage: SwapStage
  signedAt: number | undefined
}): ExecutedSwap {
  const failed = toFailedResult(quote, null, error)
  const at = Date.now()
  const timings: SwapTimings = {
    ...quote.timings,
    ...(signedAt !== undefined ? { signedAt } : {}),
    ...(stage === 'submitted' ? { submittedAt: at } : {}),
  }
  const settled = (async () => {
    await emitSwapEvent(hooks, {
      stage,
      status: 'failed',
      at,
      quote,
      error: failed.error,
    })
    return failed
  })()
  void settled.catch(() => undefined)
  return {
    hash: '',
    quote,
    sentAt: at,
    timings,
    landing: null,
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
    message.includes('has no landing tip') ||
    message.includes('did not return base64')
  )
}

function isSvmCompilePending(
  value: Quote | SvmCompilePending,
): value is SvmCompilePending {
  return value.kind === 'svm-compile-pending'
}

type TimedQuote = {
  quote: Quote
  quotedAt: number
  preparedAt: number
}

async function emitSwapEvent(hooks: SwapHooks, event: SwapEvent): Promise<void> {
  await hooks.onSwapEvent?.(event)
}

async function broadcastOnSvmChain(input: {
  chain: ChainTransport
  wallet: SvmWalletTransport
  prepared: SvmPreparedTx
  quote: Quote
  landing: LandingRequest
}): Promise<{ hash: string }> {
  const pending = await input.chain.prepareSend(input.prepared, {
    quote: input.quote,
    landing: input.landing,
  })
  const prepared = pending.prepared.vm === 'svm' ? pending.prepared : input.prepared
  const signed = await input.wallet.signTransaction(prepared)
  const sent = await pending.submit(signed)
  return { hash: sent.hash }
}

function hasEvmRpcUrls(
  chain: ChainTransport,
): chain is ChainTransport & { rpcUrls: readonly string[] } {
  if (chain.vm !== 'evm' || !('rpcUrls' in chain)) return false
  const rpcUrls = chain.rpcUrls
  return (
    Array.isArray(rpcUrls) && rpcUrls.some((url) => typeof url === 'string' && url.trim() !== '')
  )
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
