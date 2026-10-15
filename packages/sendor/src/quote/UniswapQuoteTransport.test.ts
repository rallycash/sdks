import { describe, expect, it, vi } from 'vitest'
import { SendorConfigError, SendorQuoteError, SendorTransportError } from '../errors.js'
import { Sendor } from '../Sendor.js'
import type { ChainTransport, QuoteRequest, TokenRef } from '../types.js'
import type { UniswapSimulationClient, UniswapSimulationLog } from './UniswapQuoteTransport.js'
import { UniswapQuoteTransport } from './UniswapQuoteTransport.js'
import type { UniswapSwapPath } from './encodeUniswapSwap.js'
import { UNISWAP_CHAIN_CONTRACTS } from './uniswapContracts.js'

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const WETH = '0x4200000000000000000000000000000000000006'
const OTHER = '0x2222222222222222222222222222222222222222'
const TAKER = '0x1111111111111111111111111111111111111111'
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

const usdc: TokenRef = { chainId: 8453, address: USDC, decimals: 6 }
const weth: TokenRef = { chainId: 8453, address: WETH, decimals: 18 }

const chain: ChainTransport = {
  chainId: 8453,
  vm: 'evm',
  prepareSend: async () => {
    throw new Error('unused')
  },
  waitForTransaction: async () => {
    throw new Error('unused')
  },
}

function addressTopic(address: string): string {
  return `0x${address.slice(2).toLowerCase().padStart(64, '0')}`
}

function outputLog(amount: bigint, token = WETH): UniswapSimulationLog {
  return {
    address: token,
    topics: [
      TRANSFER_TOPIC,
      addressTopic('0x0000000000000000000000000000000000000002'),
      addressTopic(TAKER),
    ],
    data: `0x${amount.toString(16)}`,
  }
}

function success(amount: bigint, token = WETH) {
  return [{ calls: [{ status: 'success' as const, logs: [outputLog(amount, token)] }] }]
}

function v3Path(chainId: number, tokenIn: string, tokenOut: string, fee: number): UniswapSwapPath {
  return {
    chainId,
    tokenIn,
    tokenOut,
    hops: [
      {
        protocol: 'UNIV3',
        tokenIn,
        tokenOut,
        fee,
        poolAddress: '0x00000000000000000000000000000000000000aa',
      },
    ],
  }
}

function request(overrides?: Partial<QuoteRequest>): QuoteRequest {
  return {
    tokenIn: usdc,
    tokenOut: weth,
    amountIn: 1_000_000n,
    taker: TAKER,
    slippageBps: 100,
    ...overrides,
  }
}

function client(
  simulateBlocks: UniswapSimulationClient['simulateBlocks'],
): UniswapSimulationClient {
  return { simulateBlocks }
}

describe('UniswapQuoteTransport', () => {
  it('requires at least one path', () => {
    expect(
      () =>
        new UniswapQuoteTransport({
          paths: [],
          publicClient: client(async () => success(1n)),
        }),
    ).toThrow(SendorConfigError)
  })

  it('does not quote a pair with no matching path', async () => {
    const simulateBlocks = vi.fn(async () => success(1n))
    const transport = new UniswapQuoteTransport({
      paths: [v3Path(8453, USDC, WETH, 500)],
      publicClient: client(simulateBlocks),
    })
    const unmatched = request({
      tokenOut: { chainId: 8453, address: OTHER, decimals: 18 },
    })
    expect(transport.supports(unmatched)).toBe(false)
    await expect(transport.quote(unmatched)).rejects.toMatchObject({
      source: 'uniswap',
      message: 'Uniswap has no path for this pair',
    })
    expect(simulateBlocks).not.toHaveBeenCalled()
  })

  it('simulates one path and returns a universal router transaction', async () => {
    const simulateBlocks = vi.fn(async () => success(1_000n))
    const transport = new UniswapQuoteTransport({
      paths: [v3Path(8453, USDC, WETH, 500)],
      publicClient: client(simulateBlocks),
    })
    expect(transport.supports(request())).toBe(true)
    const quote = await transport.quote(request())
    expect(quote.source).toBe('uniswap')
    expect(quote.kind).toBe('same-chain')
    expect(quote.expectedAmountOut).toBe(1_000n)
    expect(quote.minAmountOut).toBe(990n)
    expect(quote.timings).toBeUndefined()
    expect(quote.prepared).toMatchObject({
      vm: 'evm',
      chainId: 8453,
      to: UNISWAP_CHAIN_CONTRACTS[8453]?.universalRouter,
    })
    if (quote.prepared.vm !== 'evm') throw new Error('expected an evm quote')
    expect(quote.prepared.data.startsWith('0x')).toBe(true)
    expect(quote.prepared.value).toBeUndefined()
    expect(simulateBlocks).toHaveBeenCalledOnce()
  })

  it('picks the matching path with the higher amount out', async () => {
    const amounts = [100n, 500n]
    let call = 0
    const simulateBlocks = vi.fn(async () => {
      const amount = amounts[call] ?? 0n
      call += 1
      return success(amount)
    })
    const transport = new UniswapQuoteTransport({
      paths: [v3Path(8453, USDC, WETH, 500), v3Path(8453, USDC, WETH, 3000)],
      publicClient: client(simulateBlocks),
    })
    const quote = await transport.quote(request())
    expect(quote.expectedAmountOut).toBe(500n)
    expect(quote.prepared).toMatchObject({
      vm: 'evm',
      to: UNISWAP_CHAIN_CONTRACTS[8453]?.universalRouter,
    })
    expect(simulateBlocks).toHaveBeenCalledTimes(2)
  })

  it('simulates only paths for the requested pair', async () => {
    const simulateBlocks = vi.fn(async (args: Parameters<UniswapSimulationClient['simulateBlocks']>[0]) => {
      const data = (args.blocks[0]?.calls[0]?.data ?? '').toLowerCase()
      if (data.includes(OTHER.slice(2).toLowerCase())) return success(40n, OTHER)
      if (data.includes('000bb8')) return success(500n)
      return success(100n)
    })
    const transport = new UniswapQuoteTransport({
      paths: [
        v3Path(8453, USDC, WETH, 500),
        v3Path(8453, USDC, OTHER, 100),
        v3Path(8453, USDC, WETH, 3000),
      ],
      publicClient: client(simulateBlocks),
    })
    const other = request({
      tokenOut: { chainId: 8453, address: OTHER, decimals: 18 },
    })
    const reversed = request({ tokenIn: weth, tokenOut: usdc })
    expect(transport.supports(request())).toBe(true)
    expect(transport.supports(other)).toBe(true)
    expect(transport.supports(reversed)).toBe(false)

    const quote = await transport.quote(request())
    expect(quote.expectedAmountOut).toBe(500n)
    expect(quote.tokenOut.address).toBe(WETH)
    expect(simulateBlocks).toHaveBeenCalledTimes(2)
    for (const [args] of simulateBlocks.mock.calls) {
      const data = (args.blocks[0]?.calls[0]?.data ?? '').toLowerCase()
      expect(data.includes(OTHER.slice(2).toLowerCase())).toBe(false)
    }

    const otherQuote = await transport.quote(other)
    expect(otherQuote.expectedAmountOut).toBe(40n)
    expect(otherQuote.tokenOut.address).toBe(OTHER)
    expect(simulateBlocks).toHaveBeenCalledTimes(3)
  })

  it('skips a failed simulation when another matching path succeeds', async () => {
    let call = 0
    const simulateBlocks = vi.fn(async () => {
      call += 1
      if (call === 1) throw new Error('pool dry')
      return success(80n)
    })
    const transport = new UniswapQuoteTransport({
      paths: [v3Path(8453, USDC, WETH, 500), v3Path(8453, USDC, WETH, 3000)],
      publicClient: client(simulateBlocks),
    })
    const quote = await transport.quote(request())
    expect(quote.expectedAmountOut).toBe(80n)
    expect(simulateBlocks).toHaveBeenCalledTimes(2)
  })

  it('wraps a total simulation failure as a uniswap transport error', async () => {
    const simulateBlocks = vi.fn(async () => {
      throw new Error('pool dry')
    })
    const transport = new UniswapQuoteTransport({
      paths: [v3Path(8453, USDC, WETH, 500), v3Path(8453, USDC, WETH, 3000)],
      publicClient: client(simulateBlocks),
    })
    await expect(transport.quote(request())).rejects.toMatchObject({
      source: 'uniswap',
      message: 'pool dry',
    })

    const sendor = new Sendor({ quoters: [transport], chains: [chain] })
    await expect(sendor.quote(request())).rejects.toBeInstanceOf(SendorQuoteError)
    try {
      await sendor.quote(request())
    } catch (error) {
      expect(SendorQuoteError.matchesError(error)).toBe(true)
      if (!SendorQuoteError.matchesError(error)) return
      const cause = error.errors[0]
      expect(SendorTransportError.matchesError(cause)).toBe(true)
      if (!SendorTransportError.matchesError(cause)) return
      expect(cause.source).toBe('uniswap')
    }
  })

  it('does not quote a chain with no router address', async () => {
    const simulateBlocks = vi.fn(async () => success(1n))
    const transport = new UniswapQuoteTransport({
      paths: [v3Path(1, USDC, WETH, 500)],
      publicClient: client(simulateBlocks),
    })
    const mainnet = request({
      tokenIn: { ...usdc, chainId: 1 },
      tokenOut: { ...weth, chainId: 1 },
    })
    expect(transport.supports(mainnet)).toBe(false)
    expect(UNISWAP_CHAIN_CONTRACTS[1]).toBeUndefined()
    await expect(transport.quote(mainnet)).rejects.toMatchObject({
      source: 'uniswap',
      message: 'Uniswap has no router for chain 1',
    })
    expect(simulateBlocks).not.toHaveBeenCalled()
  })
})
