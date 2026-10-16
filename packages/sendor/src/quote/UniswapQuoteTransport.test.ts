import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEvmChainTransport } from '../evm/createEvmChainTransport.js'
import { SendorConfigError, SendorNoChainError, SendorQuoteError, SendorTransportError } from '../errors.js'
import { Sendor } from '../Sendor.js'
import type { ChainTransport, EvmWalletTransport, QuoteRequest, TokenRef } from '../types.js'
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
const RPC_URL = 'https://base.example/rpc'
const WALLET_RPC_URL = 'https://wallet.example/rpc'

const bareChain: ChainTransport = {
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

type RpcBody = { method?: string; params?: unknown; id?: number }

function simulatedBlock(amount: bigint, token = WETH) {
  return {
    calls: [
      {
        status: '0x1',
        gasUsed: '0x1',
        returnData: '0x',
        logs: [
          {
            address: token,
            topics: [
              TRANSFER_TOPIC,
              addressTopic('0x0000000000000000000000000000000000000002'),
              addressTopic(TAKER),
            ],
            data: `0x${amount.toString(16)}`,
          },
        ],
      },
    ],
  }
}

function stubRpc(
  handler: (body: RpcBody) => { result?: unknown; error?: { code: number; message: string } },
) {
  const calls: { url: string; body: RpcBody }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as RpcBody
      calls.push({ url, body })
      const payload = handler(body)
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, ...payload }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return calls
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

function sendorFor(
  paths: UniswapSwapPath[],
  options?: { chain?: ChainTransport; walletRpcUrl?: string },
) {
  const chainId = paths[0]?.chainId ?? 8453
  const wallet: EvmWalletTransport | undefined = options?.walletRpcUrl
    ? {
        address: TAKER,
        chainId,
        vm: 'evm',
        rpcUrl: options.walletRpcUrl,
        signTransaction: async () => {
          throw new Error('unused')
        },
        signTypedData: async () => {
          throw new Error('unused')
        },
      }
    : undefined
  return new Sendor({
    quoters: [new UniswapQuoteTransport({ paths })],
    chains: [options?.chain ?? createEvmChainTransport({ chainId, rpcUrls: [RPC_URL] })],
    ...(wallet ? { defaultWallet: wallet } : {}),
  })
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

describe('UniswapQuoteTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('requires at least one path', () => {
    expect(() => new UniswapQuoteTransport({ paths: [] })).toThrow(SendorConfigError)
  })

  it('does not quote a pair with no matching path', async () => {
    const transport = new UniswapQuoteTransport({
      paths: [v3Path(8453, USDC, WETH, 500)],
    })
    const unmatched = request({
      tokenOut: { chainId: 8453, address: OTHER, decimals: 18 },
    })
    expect(transport.supports(unmatched)).toBe(false)
    await expect(transport.quote(unmatched)).rejects.toMatchObject({
      source: 'uniswap',
      message: 'Uniswap has no path for this pair',
    })
  })

  it('simulates one path through the EVM chain rpcUrls', async () => {
    const calls = stubRpc(() => ({ result: [simulatedBlock(1_000n)] }))
    const transport = new UniswapQuoteTransport({
      paths: [v3Path(8453, USDC, WETH, 500)],
    })
    expect(transport.supports(request())).toBe(true)
    const quote = await sendorFor([v3Path(8453, USDC, WETH, 500)]).quote(request())
    expect(quote.source).toBe('uniswap')
    expect(quote.kind).toBe('same-chain')
    expect(quote.expectedAmountOut).toBe(1_000n)
    expect(quote.minAmountOut).toBe(990n)
    expect(quote.prepared).toMatchObject({
      vm: 'evm',
      chainId: 8453,
      to: UNISWAP_CHAIN_CONTRACTS[8453]?.universalRouter,
    })
    if (quote.prepared.vm !== 'evm') throw new Error('expected an evm quote')
    expect(quote.prepared.data.startsWith('0x')).toBe(true)
    expect(quote.prepared.value).toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(RPC_URL)
    expect(calls[0]?.body.method).toBe('eth_simulateV1')
  })

  it('prefers the default wallet rpcUrl over the chain rpcUrls', async () => {
    const calls = stubRpc(() => ({ result: [simulatedBlock(1_000n)] }))
    const quote = await sendorFor([v3Path(8453, USDC, WETH, 500)], {
      walletRpcUrl: WALLET_RPC_URL,
    }).quote(request())
    expect(quote.expectedAmountOut).toBe(1_000n)
    expect(calls[0]?.url).toBe(WALLET_RPC_URL)
  })

  it('requires a registered EVM chain when the wallet has no rpcUrl', async () => {
    const sendor = sendorFor([v3Path(8453, USDC, WETH, 500)], { chain: bareChain })
    await expect(sendor.quote(request())).rejects.toBeInstanceOf(SendorNoChainError)
  })

  it('picks the matching path with the higher amount out', async () => {
    const amounts = [100n, 500n]
    let call = 0
    stubRpc(() => {
      const amount = amounts[call] ?? 0n
      call += 1
      return { result: [simulatedBlock(amount)] }
    })
    const paths = [v3Path(8453, USDC, WETH, 500), v3Path(8453, USDC, WETH, 3000)]
    const quote = await sendorFor(paths).quote(request())
    expect(quote.expectedAmountOut).toBe(500n)
    expect(quote.prepared).toMatchObject({
      vm: 'evm',
      to: UNISWAP_CHAIN_CONTRACTS[8453]?.universalRouter,
    })
    expect(call).toBe(2)
  })

  it('simulates only paths for the requested pair', async () => {
    const calls = stubRpc((body) => {
      const data = JSON.stringify(body.params ?? []).toLowerCase()
      if (data.includes(OTHER.slice(2).toLowerCase())) return { result: [simulatedBlock(40n, OTHER)] }
      if (data.includes('000bb8')) return { result: [simulatedBlock(500n)] }
      return { result: [simulatedBlock(100n)] }
    })
    const paths = [
      v3Path(8453, USDC, WETH, 500),
      v3Path(8453, USDC, OTHER, 100),
      v3Path(8453, USDC, WETH, 3000),
    ]
    const transport = new UniswapQuoteTransport({ paths })
    const other = request({
      tokenOut: { chainId: 8453, address: OTHER, decimals: 18 },
    })
    const reversed = request({ tokenIn: weth, tokenOut: usdc })
    expect(transport.supports(request())).toBe(true)
    expect(transport.supports(other)).toBe(true)
    expect(transport.supports(reversed)).toBe(false)

    const sendor = sendorFor(paths)
    const quote = await sendor.quote(request())
    expect(quote.expectedAmountOut).toBe(500n)
    expect(quote.tokenOut.address).toBe(WETH)
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      const data = JSON.stringify(call.body.params ?? []).toLowerCase()
      expect(data.includes(OTHER.slice(2).toLowerCase())).toBe(false)
    }

    const otherQuote = await sendor.quote(other)
    expect(otherQuote.expectedAmountOut).toBe(40n)
    expect(otherQuote.tokenOut.address).toBe(OTHER)
    expect(calls).toHaveLength(3)
  })

  it('skips a failed simulation when another matching path succeeds', async () => {
    let call = 0
    stubRpc(() => {
      call += 1
      if (call === 1) return { error: { code: 3, message: 'pool dry' } }
      return { result: [simulatedBlock(80n)] }
    })
    const paths = [v3Path(8453, USDC, WETH, 500), v3Path(8453, USDC, WETH, 3000)]
    const quote = await sendorFor(paths).quote(request())
    expect(quote.expectedAmountOut).toBe(80n)
    expect(call).toBe(2)
  })

  it('wraps a total simulation failure as a uniswap transport error', async () => {
    stubRpc(() => ({ error: { code: 3, message: 'pool dry' } }))
    const paths = [v3Path(8453, USDC, WETH, 500), v3Path(8453, USDC, WETH, 3000)]
    const transport = new UniswapQuoteTransport({ paths })
    const sendor = new Sendor({
      quoters: [transport],
      chains: [createEvmChainTransport({ chainId: 8453, rpcUrls: [RPC_URL] })],
    })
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
    const transport = new UniswapQuoteTransport({
      paths: [v3Path(1, USDC, WETH, 500)],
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
  })
})
