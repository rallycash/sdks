import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  InsufficientBalance,
  OutOfGas,
  SendorConfigError,
  SendorNoChainError,
  SendorNoQuoterError,
  SendorNoWalletError,
  SendorQuoteError,
  SendorTransportError,
  SendorWalletMismatchError,
  SlippageExceeded,
  SwapPreparationFailed,
  TransactionDropped,
  TransactionReverted,
  TransactionTimeout,
} from './errors.js'
import { MockQuoteTransport } from './mock/MockQuoteTransport.js'
import { Sendor } from './Sendor.js'
import type {
  ChainTransport,
  CrossChainQuote,
  QuoteRequest,
  QuoteTransport,
  SwapEvent,
  SwapResult,
  TokenRef,
  EvmWalletTransport,
} from './types.js'

const srcDir = dirname(fileURLToPath(import.meta.url))

const usdc: TokenRef = {
  chainId: 8453,
  address: '0xusdc',
  decimals: 6,
}

const weth: TokenRef = {
  chainId: 8453,
  address: '0xweth',
  decimals: 18,
}

const solUsdc: TokenRef = {
  chainId: 792703809,
  address: 'So111',
  decimals: 6,
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected promise to reject')
}

function request(overrides?: Partial<QuoteRequest>): QuoteRequest {
  return {
    tokenIn: usdc,
    tokenOut: weth,
    amountIn: 1_000_000n,
    ...overrides,
  }
}

function submitsHash(hash: string): ChainTransport['prepareSend'] {
  return async (prepared) => ({ prepared, submit: async () => ({ hash, landing: null }) })
}

function mockChain(chainId = 8453): ChainTransport {
  return {
    chainId,
    vm: 'evm',
    prepareSend: submitsHash('0xhash'),
    async waitForTransaction(hash) {
      return {
        chainType: 'evm' as const,
        hash,
        chainId,
        status: 'success' as const,
        blockNumber: 10n,
        gasUsed: 21_000n,
        logs: [],
      }
    },
  }
}

function mockWallet(chainId = 8453): EvmWalletTransport {
  return {
    address: '0xwallet',
    chainId,
    vm: 'evm',
    async signTransaction(prepared) {
      return { vm: 'evm', chainId: prepared.chainId, serialized: '0xsigned' }
    },
    async signTypedData() {
      return '0xsig'
    },
  }
}

function collectTsFiles(dir: string): string[] {
  const entries = readdirSync(dir)
  const files: string[] = []
  for (const entry of entries) {
    const path = join(dir, entry)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      files.push(...collectTsFiles(path))
      continue
    }
    if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      files.push(path)
    }
  }
  return files
}

describe('Sendor constructor', () => {
  it('requires at least one quoter and one chain', () => {
    expect(
      () => new Sendor({ quoters: [], chains: [mockChain()] }),
    ).toThrow(SendorConfigError)
    expect(
      () => new Sendor({ quoters: [new MockQuoteTransport()], chains: [] }),
    ).toThrow(SendorConfigError)
  })

  it('rejects duplicate chain transports', () => {
    expect(
      () =>
        new Sendor({
          quoters: [new MockQuoteTransport()],
          chains: [mockChain(), mockChain()],
        }),
    ).toThrow(/duplicate chain transport/)
  })
})

describe('Sendor.quote', () => {
  it('rejects non-positive amountIn', async () => {
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })
    await expect(sendor.quote(request({ amountIn: 0n }))).rejects.toBeInstanceOf(
      SendorConfigError,
    )
  })

  it('filters quoters with supports()', async () => {
    const sendor = new Sendor({
      quoters: [
        new MockQuoteTransport({ id: 'base-only', chainId: 8453 }),
        new MockQuoteTransport({ id: 'eth-only', chainId: 1 }),
      ],
      chains: [mockChain()],
    })

    const quote = await sendor.quote(request())
    expect(quote.source).toBe('base-only')

    await expect(
      sendor.quote(
        request({
          tokenIn: { ...usdc, chainId: 10 },
          tokenOut: { ...weth, chainId: 10 },
        }),
      ),
    ).rejects.toBeInstanceOf(SendorNoQuoterError)
  })

  it('does not use same-chain mocks for cross-chain pairs', async () => {
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })

    await expect(
      sendor.quote(request({ tokenIn: usdc, tokenOut: solUsdc })),
    ).rejects.toBeInstanceOf(SendorNoQuoterError)
  })

  it('picks the quote with the highest expectedAmountOut', async () => {
    const sendor = new Sendor({
      quoters: [
        new MockQuoteTransport({ id: 'low', expectedAmountOut: 1n }),
        new MockQuoteTransport({ id: 'high', expectedAmountOut: 9n }),
        new MockQuoteTransport({ id: 'mid', expectedAmountOut: 3n }),
      ],
      chains: [mockChain()],
    })

    const quote = await sendor.quote(request())
    expect(quote.source).toBe('high')
    expect(quote.expectedAmountOut).toBe(9n)
  })

  it('ignores failed quoters when another succeeds', async () => {
    const failing: QuoteTransport = {
      id: 'fail',
      supports: () => true,
      quote: async () => {
        throw new Error('upstream down')
      },
    }
    const sendor = new Sendor({
      quoters: [failing, new MockQuoteTransport({ id: 'ok' })],
      chains: [mockChain()],
    })

    const quote = await sendor.quote(request())
    expect(quote.source).toBe('ok')
  })

  it('throws SendorQuoteError when every eligible quoter fails', async () => {
    const failing: QuoteTransport = {
      id: 'fail',
      supports: () => true,
      quote: async () => {
        throw new Error('boom')
      },
    }
    const sendor = new Sendor({
      quoters: [failing],
      chains: [mockChain()],
    })

    await expect(sendor.quote(request())).rejects.toBeInstanceOf(SendorQuoteError)
  })

  it('emits requested, quoted, and prepared before returning the quote', async () => {
    const events: SwapEvent[] = []
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport({ id: 'mock' })],
      chains: [mockChain()],
      hooks: {
        onSwapEvent: (event) => {
          events.push(event)
        },
      },
    })

    const quote = await sendor.quote(request())
    expect(events.map((event) => `${event.stage}:${event.status}`)).toEqual([
      'requested:ok',
      'quoted:ok',
      'prepared:ok',
    ])
    expect(quote.timings?.requestedAt).toEqual(expect.any(Number))
    expect(quote.timings?.quotePreparedAt).toBeGreaterThanOrEqual(quote.timings?.requestedAt ?? 0)
    expect(quote.timings?.transactionPreparedAt).toBeGreaterThanOrEqual(
      quote.timings?.quotePreparedAt ?? 0,
    )
    expect(events[1]?.quote).toBe(quote)
    expect(events[1]?.at).toBe(quote.timings?.quotePreparedAt)
    expect(events[2]?.at).toBe(quote.timings?.transactionPreparedAt)
  })

  it('does not let a slow quoted callback move prepared.at', async () => {
    let quotedHookFinished = 0
    const events: SwapEvent[] = []
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
      hooks: {
        onSwapEvent: async (event) => {
          events.push(event)
          if (event.stage === 'quoted' && event.status === 'ok') {
            await new Promise((resolve) => setTimeout(resolve, 30))
            quotedHookFinished = Date.now()
          }
        },
      },
    })

    await sendor.quote(request())
    const prepared = events.find((event) => event.stage === 'prepared')
    expect(prepared?.at).toEqual(expect.any(Number))
    expect(prepared?.at ?? 0).toBeLessThan(quotedHookFinished)
  })

  it('emits quoted failed when every eligible quoter fails', async () => {
    const events: SwapEvent[] = []
    const failing: QuoteTransport = {
      id: 'fail',
      supports: () => true,
      quote: async () => {
        throw new Error('boom')
      },
    }
    const sendor = new Sendor({
      quoters: [failing],
      chains: [mockChain()],
      hooks: {
        onSwapEvent: (event) => {
          events.push(event)
        },
      },
    })

    await expect(sendor.quote(request())).rejects.toBeInstanceOf(SendorQuoteError)
    expect(events.map((event) => `${event.stage}:${event.status}`)).toEqual([
      'requested:ok',
      'quoted:failed',
    ])
  })
})

describe('Sendor.send', () => {
  it('throws SwapPreparationFailed when the wallet is missing', async () => {
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })
    const quote = await sendor.quote(request())
    const error = await rejectionOf(sendor.send({ quote }))

    expect(SwapPreparationFailed.matchesError(error)).toBe(true)
    if (!SwapPreparationFailed.matchesError(error)) {
      throw new Error('expected SwapPreparationFailed')
    }
    expect(SendorNoWalletError.matchesError(error.cause)).toBe(true)
    if (!SendorNoWalletError.matchesError(error.cause)) {
      throw new Error('expected SendorNoWalletError cause')
    }
    expect(error.message).toContain(error.cause.message)
    expect(error.message).toContain('send requires a wallet transport')
  })

  it('uses defaultWallet when send() omits wallet', async () => {
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
      defaultWallet: mockWallet(),
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote })
    expect(swap.hash).toBe('0xhash')
  })

  it('rejects a wallet that does not match the origin chain', async () => {
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })
    const quote = await sendor.quote(request())
    const error = await rejectionOf(sendor.send({ quote, wallet: mockWallet(1) }))

    expect(SwapPreparationFailed.matchesError(error)).toBe(true)
    if (!SwapPreparationFailed.matchesError(error)) {
      throw new Error('expected SwapPreparationFailed')
    }
    expect(SendorWalletMismatchError.matchesError(error.cause)).toBe(true)
    if (!SendorWalletMismatchError.matchesError(error.cause)) {
      throw new Error('expected SendorWalletMismatchError cause')
    }
    expect(error.message).toContain(error.cause.message)
    expect(error.message).toContain('does not match origin')
  })

  it('rejects when the origin chain transport is missing', async () => {
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain(1)],
    })
    const quote = await sendor.quote(request())
    const error = await rejectionOf(sendor.send({ quote, wallet: mockWallet() }))

    expect(SwapPreparationFailed.matchesError(error)).toBe(true)
    if (!SwapPreparationFailed.matchesError(error)) {
      throw new Error('expected SwapPreparationFailed')
    }
    expect(SendorNoChainError.matchesError(error.cause)).toBe(true)
    if (!SendorNoChainError.matchesError(error.cause)) {
      throw new Error('expected SendorNoChainError cause')
    }
    expect(error.message).toContain(error.cause.message)
    expect(error.message).toContain('no chain transport registered')
  })

  it('emits the same stage order for a same-chain success', async () => {
    const events: SwapEvent[] = []
    const sources: string[] = []
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
      hooks: {
        onSwapEvent: (event) => {
          events.push(event)
          sources.push(`constructor:${event.stage}`)
        },
      },
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({
      quote,
      wallet: mockWallet(),
      hooks: {
        onSwapEvent: (event) => {
          sources.push(`call:${event.stage}`)
        },
      },
    })
    const result = await swap.waitForSwapResult()

    expect(events.map((event) => `${event.stage}:${event.status}`)).toEqual([
      'requested:ok',
      'quoted:ok',
      'prepared:ok',
      'signed:ok',
      'submitted:ok',
      'confirmed:ok',
      'filled:ok',
    ])
    for (let index = 1; index < events.length; index += 1) {
      const previous = events[index - 1]?.at ?? 0
      const current = events[index]?.at ?? 0
      expect(current).toBeGreaterThanOrEqual(previous)
    }
    expect(swap.sentAt).toBe(swap.timings.submittedAt)
    expect(swap.timings.signedAt).toEqual(expect.any(Number))
    expect(swap.timings.requestedAt).toBe(quote.timings?.requestedAt)
    expect(result.status).toBe('success')
    if (result.status !== 'success') throw new Error('expected a success')
    expect(result.filledAt).toBe(events[6]?.at)
    expect(sources.filter((source) => source.endsWith(':submitted'))).toEqual([
      'constructor:submitted',
      'call:submitted',
    ])
    expect(sources.filter((source) => source.endsWith(':filled'))).toEqual([
      'constructor:filled',
      'call:filled',
    ])
  })

  it('returns wait handles for confirmation and result', async () => {
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })

    const confirmation = await swap.waitForConfirmation()
    expect(swap.sentAt).toEqual(expect.any(Number))
    expect(confirmation.confirmedAt).toEqual(expect.any(Number))
    expect(confirmation.confirmedAt).toBeGreaterThanOrEqual(swap.sentAt)
    expect(confirmation.txReceipt).toEqual({
      chainType: 'evm',
      hash: '0xhash',
      chainId: 8453,
      status: 'success',
      blockNumber: 10n,
      gasUsed: 21_000n,
      logs: [],
    })

    const result = await swap.waitForSwapResult()
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'evm') {
      throw new Error('expected an EVM success')
    }
    expect(result.transactionId).toBe('0xhash')
    expect(result.hash).toBe('0xhash')
    expect(result.blockNumber).toBe(10n)
    expect(result.gasUsed).toBe(21_000n)
    expect(result.quote.source).toBe('mock')
  })

  it('forwards confirmation options to the chain wait', async () => {
    const waitForTransaction = vi.fn(async (hash: string) => ({
      chainType: 'evm' as const,
      hash,
      chainId: 8453,
      status: 'success' as const,
      blockNumber: 10n,
      gasUsed: 21_000n,
      logs: [],
    }))
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      waitForTransaction,
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const options = { timeout: 1_500, poll: { intervalMs: 100, maxIntervalMs: 800 } }

    await swap.waitForConfirmation(options)

    expect(swap.sentAt).toEqual(expect.any(Number))
    expect(waitForTransaction).toHaveBeenCalledTimes(1)
    expect(waitForTransaction).toHaveBeenCalledWith('0xhash', options)
  })

  it('executes a signature origin with the caller EVM wallet', async () => {
    const signTypedData = vi.fn(async () => '0xsig')
    const executeOrigin = vi.fn(async (sign: EvmWalletTransport['signTypedData']) => {
      await sign({
        domain: {
          name: 'HyperliquidSignTransaction',
          version: '1',
          chainId: 1337,
          verifyingContract: '0x0000000000000000000000000000000000000000',
        },
        types: { SendAsset: [{ name: 'type', type: 'string' }] },
        primaryType: 'SendAsset',
        message: { type: 'sendAsset' },
      })
      return { hash: 'req-hl' }
    })
    const quote: CrossChainQuote = {
      kind: 'cross-chain',
      source: 'relay',
      tokenIn: { chainId: 1337, address: '0x00000000000000000000000000000000', decimals: 8 },
      tokenOut: usdc,
      amountIn: 1_000_000n,
      expectedAmountOut: 999_000n,
      originChainId: 1337,
      originVm: 'evm',
      destinationChainId: 8453,
      destinationVm: 'evm',
      prepared: {
        vm: 'evm',
        kind: 'signature',
        chainId: 1337,
        id: 'deposit',
        signatureFormat: 'hyperliquid',
        post: { endpoint: '/exchange', method: 'POST', body: {} },
        typedData: {
          domain: {
            name: 'HyperliquidSignTransaction',
            version: '1',
            chainId: 1337,
            verifyingContract: '0x0000000000000000000000000000000000000000',
          },
          types: { SendAsset: [{ name: 'type', type: 'string' }] },
          primaryType: 'SendAsset',
          message: { type: 'sendAsset' },
        },
      },
      executeOrigin,
      waitForFill: async ({ originHash }) => ({
        chainType: 'evm',
        status: 'success',
        quote,
        amountIn: quote.amountIn,
        amountOut: quote.expectedAmountOut,
        chainId: 8453,
        transactionId: originHash,
        hash: '0xdest',
        blockNumber: 1n,
        gasUsed: 1n,
        filledAt: 1,
        txReceipt: {
          chainType: 'evm',
          hash: '0xdest',
          chainId: 8453,
          status: 'success',
          blockNumber: 1n,
          gasUsed: 1n,
          logs: [],
        },
      }),
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })
    const swap = await sendor.send({
      quote,
      wallet: { ...mockWallet(), signTypedData },
    })

    expect(swap.hash).toBe('req-hl')
    expect(signTypedData).toHaveBeenCalledOnce()
    expect(executeOrigin).toHaveBeenCalledOnce()
    await expect(swap.waitForSwapResult()).resolves.toMatchObject({
      status: 'success',
      hash: '0xdest',
    })
  })

  it('polls waitForFill on cross-chain quotes', async () => {
    const waitForFill = vi.fn(async (): Promise<SwapResult> => ({
      chainType: 'svm',
      status: 'success',
      quote,
      amountIn: quote.amountIn,
      amountOut: quote.expectedAmountOut,
      chainId: 792703809,
      transactionId: 'svm-sig',
      signature: 'svm-sig',
      slot: 99,
      confirmationStatus: 'confirmed',
      filledAt: 1,
      txReceipt: {
        chainType: 'svm',
        signature: 'svm-sig',
        chainId: 792703809,
        slot: 99,
        confirmationStatus: 'confirmed',
        transaction: null,
      },
    }))
    const quote: CrossChainQuote = {
      kind: 'cross-chain',
      source: 'bridge',
      tokenIn: usdc,
      tokenOut: solUsdc,
      amountIn: 1_000_000n,
      expectedAmountOut: 999_000n,
      originChainId: 8453,
      originVm: 'evm',
      destinationChainId: 792703809,
      destinationVm: 'svm',
      prepared: { vm: 'evm', chainId: 8453, to: '0xbridge', data: '0x' },
      waitForFill,
    }
    const quoter: QuoteTransport = {
      id: 'bridge',
      supports: (req) => req.tokenIn.chainId !== req.tokenOut.chainId,
      quote: async () => quote,
    }
    const sendor = new Sendor({
      quoters: [quoter],
      chains: [mockChain()],
    })
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(waitForFill).toHaveBeenCalledWith({ originHash: '0xhash' })
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'svm') {
      throw new Error('expected an SVM success')
    }
    expect(result.signature).toBe('svm-sig')
    expect(result.slot).toBe(99)
  })

  it('emits the same stages for a cross-chain success, with fill after confirmation', async () => {
    const events: SwapEvent[] = []
    const waitForFill = vi.fn(async (): Promise<SwapResult> => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return {
        chainType: 'svm',
        status: 'success',
        quote,
        amountIn: quote.amountIn,
        amountOut: quote.expectedAmountOut,
        chainId: 792703809,
        transactionId: 'svm-sig',
        signature: 'svm-sig',
        slot: 99,
        confirmationStatus: 'confirmed',
        filledAt: 1,
        txReceipt: {
          chainType: 'svm',
          signature: 'svm-sig',
          chainId: 792703809,
          slot: 99,
          confirmationStatus: 'confirmed',
          transaction: null,
        },
      }
    })
    const quote: CrossChainQuote = {
      kind: 'cross-chain',
      source: 'bridge',
      tokenIn: usdc,
      tokenOut: solUsdc,
      amountIn: 1_000_000n,
      expectedAmountOut: 999_000n,
      originChainId: 8453,
      originVm: 'evm',
      destinationChainId: 792703809,
      destinationVm: 'svm',
      prepared: { vm: 'evm', chainId: 8453, to: '0xbridge', data: '0x' },
      waitForFill,
    }
    const quoter: QuoteTransport = {
      id: 'bridge',
      supports: (req) => req.tokenIn.chainId !== req.tokenOut.chainId,
      quote: async () => quote,
    }
    const sendor = new Sendor({
      quoters: [quoter],
      chains: [mockChain()],
      hooks: {
        onSwapEvent: (event) => {
          events.push(event)
        },
      },
    })
    const priced = await sendor.quote({
      tokenIn: usdc,
      tokenOut: solUsdc,
      amountIn: 1_000_000n,
    })
    await sendor.send({ quote: priced, wallet: mockWallet() }).then((swap) => swap.waitForSwapResult())

    expect(events.map((event) => `${event.stage}:${event.status}`)).toEqual([
      'requested:ok',
      'quoted:ok',
      'prepared:ok',
      'signed:ok',
      'submitted:ok',
      'confirmed:ok',
      'filled:ok',
    ])
    const confirmed = events.find((event) => event.stage === 'confirmed')
    const filled = events.find((event) => event.stage === 'filled')
    expect(filled?.at ?? 0).toBeGreaterThan(confirmed?.at ?? 0)
  })

  it('emits confirmed failed once when confirmation fails', async () => {
    const events: SwapEvent[] = []
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      waitForTransaction: async () => {
        throw new Error('dropped')
      },
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
      hooks: {
        onSwapEvent: (event) => {
          events.push(event)
        },
      },
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })

    await expect(swap.waitForSwapResult()).resolves.toMatchObject({
      status: 'failed',
      transactionId: '0xhash',
    })
    const failed = await swap.waitForSwapResult()
    expect(failed.status).toBe('failed')
    if (failed.status !== 'failed') {
      throw new Error('expected a failed result')
    }
    expect(TransactionDropped.matchesError(failed.error)).toBe(true)
    if (!TransactionDropped.matchesError(failed.error)) {
      throw new Error('expected TransactionDropped')
    }
    expect(failed.error.txHash).toBe('0xhash')
    expect(failed.error.message).toContain('dropped')
    expect(failed.error.cause).toBeInstanceOf(Error)
    if (failed.error.cause instanceof Error) {
      expect(failed.error.message).toContain(failed.error.cause.message)
    }
    expect(events.map((event) => `${event.stage}:${event.status}`)).toEqual([
      'requested:ok',
      'quoted:ok',
      'prepared:ok',
      'signed:ok',
      'submitted:ok',
      'confirmed:failed',
    ])
    expect(events[5]?.quote).toBe(quote)
    expect(events.some((event) => event.stage === 'filled')).toBe(false)
  })

  it('returns FailedResult when the origin receipt reverted', async () => {
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      waitForTransaction: async (hash) => ({
        chainType: 'evm',
        hash,
        chainId: 8453,
        status: 'reverted',
        blockNumber: 11n,
        gasUsed: 21_000n,
        logs: [],
      }),
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(result.status).toBe('failed')
    if (result.status !== 'failed') {
      throw new Error('expected a failed result')
    }
    expect(TransactionReverted.matchesError(result.error)).toBe(true)
    if (!TransactionReverted.matchesError(result.error)) {
      throw new Error('expected TransactionReverted')
    }
    expect(result.error.txHash).toBe('0xhash')
    expect(result.error.message).toContain('transaction 0xhash reverted')
    expect(result.error.reason).toBeNull()
    expect(SendorTransportError.matchesError(result.error)).toBe(false)
    expect(result.transactionId).toBe('0xhash')
    expect(result.txReceipt).toMatchObject({ status: 'reverted', hash: '0xhash' })
  })

  it('returns FailedResult for a Solana program error without throwing', async () => {
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('svm-sig'),
      waitForTransaction: async () => ({
        chainType: 'svm' as const,
        signature: 'svm-sig',
        chainId: 8453,
        slot: 4,
        confirmationStatus: 'confirmed' as const,
        transaction: { meta: { err: { InstructionError: [0, 'Custom'] } } },
      }),
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(result.status).toBe('failed')
    if (result.status !== 'failed') throw new Error('expected a failed result')
    expect(TransactionReverted.matchesError(result.error)).toBe(true)
    if (!TransactionReverted.matchesError(result.error)) {
      throw new Error('expected TransactionReverted')
    }
    expect(result.error.txHash).toBe('svm-sig')
    expect(result.error.reason).toContain('InstructionError')
  })

  it('keeps the revert reason on FailedResult when the receipt reverts', async () => {
    const revertReason = 'execution reverted: transfer amount exceeds balance'
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      waitForTransaction: async (hash) => ({
        chainType: 'evm' as const,
        hash,
        chainId: 8453,
        status: 'reverted' as const,
        blockNumber: 11n,
        gasUsed: 21_000n,
        logs: [],
        revertReason,
      }),
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(result.status).toBe('failed')
    if (result.status !== 'failed') throw new Error('expected a failed result')
    expect(TransactionReverted.matchesError(result.error)).toBe(true)
    if (!TransactionReverted.matchesError(result.error)) {
      throw new Error('expected TransactionReverted')
    }
    expect(result.error.reason).toBe(revertReason)
    expect(result.error.message).toContain(revertReason)
    await expect(swap.waitForConfirmation()).resolves.toMatchObject({
      txReceipt: { status: 'reverted' },
    })
  })

  it('throws TransactionTimeout when confirmation times out', async () => {
    const cause = new Error('timed out waiting for signature 0xhash')
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      waitForTransaction: async () => {
        throw cause
      },
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const thrown = await rejectionOf(swap.waitForConfirmation())

    expect(TransactionTimeout.matchesError(thrown)).toBe(true)
    if (!TransactionTimeout.matchesError(thrown)) {
      throw new Error('expected TransactionTimeout')
    }
    expect(thrown.txHash).toBe('0xhash')
    expect(thrown.message).toContain(cause.message)
    expect(thrown.cause).toBe(cause)
    await expect(swap.waitForSwapResult()).rejects.toBe(thrown)
  })

  it('returns SlippageExceeded when a revert reason is slippage', async () => {
    const events: SwapEvent[] = []
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      waitForTransaction: async (hash) => ({
        chainType: 'evm' as const,
        hash,
        chainId: 8453,
        status: 'reverted' as const,
        blockNumber: 11n,
        gasUsed: 21_000n,
        logs: [],
        revertReason: 'TooMuchSlippage',
      }),
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
      hooks: {
        onSwapEvent: (event) => {
          events.push(event)
        },
      },
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(result.status).toBe('failed')
    if (result.status !== 'failed') throw new Error('expected a failed result')
    expect(SlippageExceeded.matchesError(result.error)).toBe(true)
    if (!SlippageExceeded.matchesError(result.error)) {
      throw new Error('expected SlippageExceeded')
    }
    expect(result.error.reason).toBe('TooMuchSlippage')
    const failedAt = events.findIndex(
      (event) => event.stage === 'filled' && event.status === 'failed',
    )
    expect(failedAt).toBeGreaterThanOrEqual(0)
    expect(events.slice(failedAt + 1).some((event) => event.status === 'ok')).toBe(false)
    expect(events.some((event) => event.stage === 'confirmed' && event.status === 'ok')).toBe(true)
  })

  it('returns OutOfGas from a reverted receipt that consumed at least 95% of gasLimit', async () => {
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      waitForTransaction: async (hash) => ({
        chainType: 'evm' as const,
        hash,
        chainId: 8453,
        status: 'reverted' as const,
        blockNumber: 11n,
        gasUsed: 95n,
        gasLimit: 100n,
        logs: [],
      }),
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(result.status).toBe('failed')
    if (result.status !== 'failed') throw new Error('expected a failed result')
    expect(OutOfGas.matchesError(result.error)).toBe(true)
    if (!OutOfGas.matchesError(result.error)) throw new Error('expected OutOfGas')
    expect(result.error.gasUsed).toBe(95n)
    expect(result.error.gasLimit).toBe(100n)
  })

  it('returns InsufficientBalance when the taker balance is below amountIn', async () => {
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      readTokenBalance: async () => 1n,
      waitForTransaction: async (hash) => ({
        chainType: 'evm' as const,
        hash,
        chainId: 8453,
        status: 'reverted' as const,
        blockNumber: 11n,
        gasUsed: 10n,
        gasLimit: 100n,
        logs: [],
      }),
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(result.status).toBe('failed')
    if (result.status !== 'failed') throw new Error('expected a failed result')
    expect(InsufficientBalance.matchesError(result.error)).toBe(true)
    if (!InsufficientBalance.matchesError(result.error)) {
      throw new Error('expected InsufficientBalance')
    }
    expect(result.error.balance).toBe(1n)
    expect(result.error.amountIn).toBe(1_000_000n)
  })

  it('returns SlippageExceeded when the filled amount is under the quote bound', async () => {
    const transferTopic =
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      waitForTransaction: async (hash) => ({
        chainType: 'evm' as const,
        hash,
        chainId: 8453,
        status: 'success' as const,
        blockNumber: 10n,
        gasUsed: 21_000n,
        logs: [
          {
            address: weth.address,
            topics: [
              transferTopic,
              '0x00000000000000000000000000000000000000000000000000000000000000aa',
              '0x000000000000000000000000wallet',
            ],
            data: '0x01',
          },
        ],
      }),
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport({ expectedAmountOut: 1_000n })],
      chains: [chain],
    })
    const quote = await sendor.quote(request({ slippageBps: 100 }))
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(result.status).toBe('failed')
    if (result.status !== 'failed') throw new Error('expected a failed result')
    expect(SlippageExceeded.matchesError(result.error)).toBe(true)
    if (!SlippageExceeded.matchesError(result.error)) {
      throw new Error('expected SlippageExceeded')
    }
    expect(result.error.amountOut).toBe(1n)
    expect(result.error.expectedMinAmountOut).toBe(990n)
    expect(result.error.quotedAmountOut).toBe(1_000n)
  })

  it('does not throw from send() when broadcast reports a dropped transaction', async () => {
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: async (prepared) => ({
        prepared,
        submit: async () => {
          throw new Error('transaction not found in mempool')
        },
      }),
      waitForTransaction: async () => {
        throw new Error('should not wait')
      },
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(result.status).toBe('failed')
    if (result.status !== 'failed') throw new Error('expected a failed result')
    expect(TransactionDropped.matchesError(result.error)).toBe(true)
    if (!TransactionDropped.matchesError(result.error)) {
      throw new Error('expected TransactionDropped')
    }
    expect(result.error.message).toContain('transaction not found in mempool')
    expect(swap.sentAt).toEqual(expect.any(Number))
  })

  it('parses amountOut from ERC20 transfer logs on the receipt', async () => {
    const transferTopic =
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      prepareSend: submitsHash('0xhash'),
      waitForTransaction: async (hash) => ({
        chainType: 'evm',
        hash,
        chainId: 8453,
        status: 'success',
        blockNumber: 10n,
        gasUsed: 21_000n,
        logs: [
          {
            address: weth.address,
            topics: [
              transferTopic,
              '0x00000000000000000000000000000000000000000000000000000000000000aa',
              '0x000000000000000000000000wallet',
            ],
            data: '0x64',
          },
        ],
      }),
    }
    const sendor = new Sendor({
      quoters: [new MockQuoteTransport({ expectedAmountOut: 1n })],
      chains: [chain],
    })
    const quote = await sendor.quote(request())
    const swap = await sendor.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForSwapResult()

    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'evm') {
      throw new Error('expected an EVM success')
    }
    expect(result.amountOut).toBe(100n)
    expect(result.txReceipt.logs).toHaveLength(1)
    expect(quote.expectedAmountOut).toBe(1n)
  })
})

describe('source files', () => {
  it('do not read process.env', () => {
    for (const file of collectTsFiles(srcDir)) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(/process\.env/)
    }
  })
})
