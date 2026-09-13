import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  SendyConfigError,
  SendyNoChainError,
  SendyNoQuoterError,
  SendyNoWalletError,
  SendyQuoteError,
  SendyWalletMismatchError,
} from './errors.js'
import { MockQuoteTransport } from './mock/MockQuoteTransport.js'
import { Sendy } from './Sendy.js'
import type {
  ChainTransport,
  CrossChainQuote,
  QuoteRequest,
  QuoteTransport,
  SwapResult,
  TokenRef,
  TxReceipt,
  WalletTransport,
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

function request(
  overrides?: Partial<QuoteRequest> & {
    tokenIn?: TokenRef
    tokenOut?: TokenRef
  },
): QuoteRequest {
  return {
    tokenIn: overrides?.tokenIn ?? usdc,
    tokenOut: overrides?.tokenOut ?? weth,
    amountIn: overrides?.amountIn ?? 1_000_000n,
  }
}

function mockChain(chainId = 8453): ChainTransport {
  return {
    chainId,
    vm: 'evm',
    async waitForTransaction(hash) {
      return { hash, chainId, status: 'success' }
    },
  }
}

function mockWallet(chainId = 8453): WalletTransport {
  return {
    address: '0xwallet',
    chainId,
    vm: 'evm',
    async send() {
      return { hash: '0xhash' }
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

describe('Sendy constructor', () => {
  it('requires at least one quoter and one chain', () => {
    expect(
      () => new Sendy({ quoters: [], chains: [mockChain()] }),
    ).toThrow(SendyConfigError)
    expect(
      () => new Sendy({ quoters: [new MockQuoteTransport()], chains: [] }),
    ).toThrow(SendyConfigError)
  })

  it('rejects duplicate chain transports', () => {
    expect(
      () =>
        new Sendy({
          quoters: [new MockQuoteTransport()],
          chains: [mockChain(), mockChain()],
        }),
    ).toThrow(/duplicate chain transport/)
  })
})

describe('Sendy.quote', () => {
  it('rejects non-positive amountIn', async () => {
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })
    await expect(sendy.quote(request({ amountIn: 0n }))).rejects.toBeInstanceOf(
      SendyConfigError,
    )
  })

  it('filters quoters with supports()', async () => {
    const sendy = new Sendy({
      quoters: [
        new MockQuoteTransport({ id: 'base-only', chainId: 8453 }),
        new MockQuoteTransport({ id: 'eth-only', chainId: 1 }),
      ],
      chains: [mockChain()],
    })

    const quote = await sendy.quote(request())
    expect(quote.source).toBe('base-only')

    await expect(
      sendy.quote(
        request({
          tokenIn: { ...usdc, chainId: 10 },
          tokenOut: { ...weth, chainId: 10 },
        }),
      ),
    ).rejects.toBeInstanceOf(SendyNoQuoterError)
  })

  it('does not use same-chain mocks for cross-chain pairs', async () => {
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })

    await expect(
      sendy.quote(request({ tokenIn: usdc, tokenOut: solUsdc })),
    ).rejects.toBeInstanceOf(SendyNoQuoterError)
  })

  it('picks the quote with the highest expectedAmountOut', async () => {
    const sendy = new Sendy({
      quoters: [
        new MockQuoteTransport({ id: 'low', expectedAmountOut: 1n }),
        new MockQuoteTransport({ id: 'high', expectedAmountOut: 9n }),
        new MockQuoteTransport({ id: 'mid', expectedAmountOut: 3n }),
      ],
      chains: [mockChain()],
    })

    const quote = await sendy.quote(request())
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
    const sendy = new Sendy({
      quoters: [failing, new MockQuoteTransport({ id: 'ok' })],
      chains: [mockChain()],
    })

    const quote = await sendy.quote(request())
    expect(quote.source).toBe('ok')
  })

  it('throws SendyQuoteError when every eligible quoter fails', async () => {
    const failing: QuoteTransport = {
      id: 'fail',
      supports: () => true,
      quote: async () => {
        throw new Error('boom')
      },
    }
    const sendy = new Sendy({
      quoters: [failing],
      chains: [mockChain()],
    })

    await expect(sendy.quote(request())).rejects.toBeInstanceOf(SendyQuoteError)
  })

  it('runs constructor onQuote with the winning quote', async () => {
    const onQuote = vi.fn()
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport({ id: 'mock' })],
      chains: [mockChain()],
      hooks: { onQuote },
    })

    const quote = await sendy.quote(request())
    expect(onQuote).toHaveBeenCalledWith({ quote })
  })
})

describe('Sendy.send', () => {
  it('requires a wallet', async () => {
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })
    const quote = await sendy.quote(request())
    await expect(sendy.send({ quote })).rejects.toBeInstanceOf(SendyNoWalletError)
  })

  it('uses defaultWallet when send() omits wallet', async () => {
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
      defaultWallet: mockWallet(),
    })
    const quote = await sendy.quote(request())
    const swap = await sendy.send({ quote })
    expect(swap.hash).toBe('0xhash')
  })

  it('rejects a wallet that does not match the origin chain', async () => {
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })
    const quote = await sendy.quote(request())
    await expect(
      sendy.send({ quote, wallet: mockWallet(1) }),
    ).rejects.toBeInstanceOf(SendyWalletMismatchError)
  })

  it('rejects when the origin chain transport is missing', async () => {
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain(1)],
    })
    const quote = await sendy.quote(request())
    await expect(
      sendy.send({ quote, wallet: mockWallet() }),
    ).rejects.toBeInstanceOf(SendyNoChainError)
  })

  it('runs hooks in submit then confirm then filled order', async () => {
    const stages: string[] = []
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
      hooks: {
        onSubmitted: () => {
          stages.push('constructor-submitted')
        },
        onFilled: () => {
          stages.push('constructor-filled')
        },
      },
    })
    const quote = await sendy.quote(request())
    const swap = await sendy.send({
      quote,
      wallet: mockWallet(),
      hooks: {
        onSubmitted: () => {
          stages.push('call-submitted')
        },
        onOriginConfirmed: () => {
          stages.push('origin')
        },
        onFilled: () => {
          stages.push('call-filled')
        },
      },
    })

    expect(stages.slice(0, 2)).toEqual([
      'constructor-submitted',
      'call-submitted',
    ])
    await swap.waitForResult()
    expect(stages).toEqual([
      'constructor-submitted',
      'call-submitted',
      'origin',
      'constructor-filled',
      'call-filled',
    ])
  })

  it('returns wait handles for confirmation and result', async () => {
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport()],
      chains: [mockChain()],
    })
    const quote = await sendy.quote(request())
    const swap = await sendy.send({ quote, wallet: mockWallet() })

    const receipt = await swap.waitForConfirmation()
    expect(receipt).toEqual({
      hash: '0xhash',
      chainId: 8453,
      status: 'success',
    })

    const result = await swap.waitForResult()
    expect(result.originHash).toBe('0xhash')
    expect(result.quote.source).toBe('mock')
  })

  it('polls waitForFill on cross-chain quotes', async () => {
    const destinationReceipt: TxReceipt = {
      hash: '0xdest',
      chainId: 792703809,
      status: 'success',
    }
    const waitForFill = vi.fn(
      async (input: { originHash: string }): Promise<SwapResult> => ({
        quote,
        originHash: input.originHash,
        destinationHash: '0xdest',
        receipt: destinationReceipt,
      }),
    )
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
    const sendy = new Sendy({
      quoters: [quoter],
      chains: [mockChain()],
    })
    const swap = await sendy.send({ quote, wallet: mockWallet() })
    const result = await swap.waitForResult()

    expect(waitForFill).toHaveBeenCalledWith({ originHash: '0xhash' })
    expect(result.destinationHash).toBe('0xdest')
  })

  it('calls onFailed once when confirmation fails', async () => {
    const onFailed = vi.fn()
    const chain: ChainTransport = {
      chainId: 8453,
      vm: 'evm',
      waitForTransaction: async () => {
        throw new Error('dropped')
      },
    }
    const sendy = new Sendy({
      quoters: [new MockQuoteTransport()],
      chains: [chain],
      hooks: { onFailed },
    })
    const quote = await sendy.quote(request())
    const swap = await sendy.send({ quote, wallet: mockWallet() })

    await expect(swap.waitForResult()).rejects.toThrow('dropped')
    expect(onFailed).toHaveBeenCalledTimes(1)
    expect(onFailed.mock.calls[0]?.[0]?.quote).toBe(quote)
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
