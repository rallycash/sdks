import {
  SendorConfigError,
  SendorNoChainError,
  SendorNoQuoterError,
  SendorNoWalletError,
  SendorQuoteError,
  SendorWalletMismatchError,
} from './errors.js'
import { mergeHooks } from './mergeHooks.js'
import type {
  ChainTransport,
  ExecutedSwap,
  Quote,
  QuoteRequest,
  QuoteTransport,
  SendInput,
  SendorConfig,
  SwapHooks,
  SwapResult,
  TxReceipt,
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
      eligible.map((quoter) => quoter.quote(request)),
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
      throw new SendorQuoteError(errors)
    }

    const quote = quotes.reduce((best, candidate) =>
      candidate.expectedAmountOut > best.expectedAmountOut ? candidate : best,
    )

    await this.hooks.onQuote?.({ quote })
    return quote
  }

  async send(input: SendInput): Promise<ExecutedSwap> {
    const hooks = mergeHooks(this.hooks, input.hooks)
    const wallet = input.wallet ?? this.defaultWallet
    if (!wallet) {
      throw new SendorNoWalletError()
    }

    const { quote } = input
    if (wallet.chainId !== quote.originChainId || wallet.vm !== quote.originVm) {
      throw new SendorWalletMismatchError(
        `wallet ${wallet.vm}:${wallet.chainId} does not match origin ${quote.originVm}:${quote.originChainId}`,
      )
    }
    if (wallet.vm !== quote.prepared.vm) {
      throw new SendorWalletMismatchError(
        `wallet vm ${wallet.vm} does not match prepared tx vm ${quote.prepared.vm}`,
      )
    }

    const chain = this.chains.get(chainKey(quote.originVm, quote.originChainId))
    if (!chain) {
      throw new SendorNoChainError(quote.originChainId, quote.originVm)
    }

    const { hash } = await wallet.send(quote.prepared)
    await hooks.onSubmitted?.({ quote, hash })

    const confirmation = this.confirmOrigin({ chain, hash, quote, hooks })
    const result = this.settleResult({ confirmation, hash, quote, hooks })
    void result.catch(() => undefined)

    return {
      hash,
      quote,
      waitForConfirmation: () => confirmation,
      waitForResult: () => result,
    }
  }

  private async confirmOrigin({
    chain,
    hash,
    quote,
    hooks,
  }: {
    chain: ChainTransport
    hash: string
    quote: Quote
    hooks: SwapHooks
  }): Promise<TxReceipt> {
    const receipt = await chain.waitForTransaction(hash)
    await hooks.onOriginConfirmed?.({ quote, hash, receipt })
    return receipt
  }

  private async settleResult({
    confirmation,
    hash,
    quote,
    hooks,
  }: {
    confirmation: Promise<TxReceipt>
    hash: string
    quote: Quote
    hooks: SwapHooks
  }): Promise<SwapResult> {
    try {
      const receipt = await confirmation
      const filled =
        quote.kind === 'same-chain'
          ? { quote, originHash: hash, receipt }
          : await quote.waitForFill({ originHash: hash })
      await hooks.onFilled?.(filled)
      return filled
    } catch (error) {
      await hooks.onFailed?.({ quote, error })
      throw error
    }
  }
}
