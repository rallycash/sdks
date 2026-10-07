import { withRpcFallback, type RpcProvider } from '@rallycash/rpc'
import { describe, expect, it, vi } from 'vitest'
import { SendorConfigError, SendorNoChainError, SendorTransportError } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import { Sendor } from '../Sendor.js'
import { createSvmChainTransport } from '../svm/createSvmChainTransport.js'
import { SOLANA_CHAIN_ID } from '../svm/solanaChainId.js'
import type { SvmRpcLike } from '../svm/svmRpc.js'
import type { QuoteRequest, TokenRef } from '../types.js'
import { ZeroExQuoteTransport } from './ZeroExQuoteTransport.js'

vi.mock('@rallycash/rpc', () => ({
  withRpcFallback: vi.fn(),
}))

const rpcUrls = ['https://rpc-a.example']
const provider: RpcProvider = { label: 'primary', rpcUrl: rpcUrls[0] ?? '', index: 0 }

function solanaRpcStub(blockhash: string, lastValidBlockHeight: bigint): SvmRpcLike {
  return {
    getLatestBlockhash: () => ({
      send: async () => ({
        value: { blockhash, lastValidBlockHeight },
      }),
    }),
    getSignatureStatuses: () => ({ send: async () => ({ value: [null] }) }),
    sendTransaction: () => ({ send: async () => 'sig' }),
    getTransaction: () => ({ send: async () => null }),
  }
}

const usdc: TokenRef = {
  chainId: 8453,
  address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  decimals: 6,
}

const weth: TokenRef = {
  chainId: 8453,
  address: '0x4200000000000000000000000000000000000006',
  decimals: 18,
}

const solUsdc: TokenRef = {
  chainId: 792703809,
  address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  decimals: 6,
}

function request(overrides?: Partial<QuoteRequest>): QuoteRequest {
  return {
    tokenIn: usdc,
    tokenOut: weth,
    amountIn: 1_000_000n,
    taker: '0x1111111111111111111111111111111111111111',
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Awaited<ReturnType<FetchLike>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

describe('ZeroExQuoteTransport', () => {
  it('requires apiKey', () => {
    expect(() => new ZeroExQuoteTransport({ apiKey: '' })).toThrow(SendorConfigError)
  })

  it('supports same-chain EVM pairs only', () => {
    const transport = new ZeroExQuoteTransport({ apiKey: 'key' })
    expect(transport.supports(request())).toBe(true)
    expect(transport.supports(request({ tokenOut: solUsdc }))).toBe(false)
    expect(
      transport.supports(request({ tokenIn: { ...usdc, chainId: 1 } })),
    ).toBe(false)
  })

  it('supports same-chain Solana mints and rejects EVM hex on Solana', () => {
    const transport = new ZeroExQuoteTransport({ apiKey: 'key' })
    const solMint = {
      chainId: 792703809,
      address: 'So11111111111111111111111111111111111111112',
      decimals: 9,
    }
    expect(
      transport.supports(request({ tokenIn: solUsdc, tokenOut: solMint })),
    ).toBe(true)
    expect(
      transport.supports(
        request({
          tokenIn: { ...usdc, chainId: 792703809 },
          tokenOut: solMint,
        }),
      ),
    ).toBe(false)
  })

  it('honors chainIds filter', () => {
    const transport = new ZeroExQuoteTransport({ apiKey: 'key', chainIds: [1] })
    expect(transport.supports(request())).toBe(false)
  })

  it('requires taker', async () => {
    const transport = new ZeroExQuoteTransport({
      apiKey: 'key',
      fetch: async () => jsonResponse({}),
    })
    const { taker: _taker, ...withoutTaker } = request()
    await expect(transport.quote(withoutTaker)).rejects.toBeInstanceOf(
      SendorConfigError,
    )
  })

  it('maps a firm quote to a same-chain prepared tx', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain('/swap/allowance-holder/quote')
      expect(url).toContain('chainId=8453')
      expect(url).toContain('sellAmount=1000000')
      return jsonResponse({
        buyAmount: '500000000000000000',
        transaction: {
          to: '0xdef1c0ded9bec7f1a1670819833240f027b25eff',
          data: '0xswap',
          value: '0',
        },
      })
    })
    const transport = new ZeroExQuoteTransport({
      apiKey: 'key',
      fetch: fetchImpl,
    })

    const quote = await transport.quote(request())
    expect(quote.kind).toBe('same-chain')
    expect(quote.source).toBe('0x')
    expect(quote.expectedAmountOut).toBe(500000000000000000n)
    expect(quote.prepared).toEqual({
      vm: 'evm',
      chainId: 8453,
      to: '0xdef1c0ded9bec7f1a1670819833240f027b25eff',
      data: '0xswap',
    })
    expect(quote.allowance).toBeNull()
    expect(fetchImpl.mock.calls[0]?.[1]?.headers?.['0x-api-key']).toBe('key')
    expect(fetchImpl.mock.calls[0]?.[1]?.headers?.['0x-version']).toBe('v2')
  })

  it('puts the 0x allowance spender and sell amount on the quote', async () => {
    const spender = '0x0000000000001ff3684f28c67538d4d072c22734'
    const transport = new ZeroExQuoteTransport({
      apiKey: 'key',
      fetch: async () =>
        jsonResponse({
          buyAmount: '1',
          sellAmount: '2500000',
          issues: { allowance: { spender } },
          transaction: {
            to: '0xdef1c0ded9bec7f1a1670819833240f027b25eff',
            data: '0xswap',
            value: '0',
          },
        }),
    })
    const quote = await transport.quote(request())
    expect(quote.allowance).toEqual({ spender, amount: 2_500_000n })
  })

  it('includes native value when 0x returns one', async () => {
    const transport = new ZeroExQuoteTransport({
      apiKey: 'key',
      fetch: async () =>
        jsonResponse({
          buyAmount: '1',
          transaction: {
            to: '0xdef1c0ded9bec7f1a1670819833240f027b25eff',
            data: '0xswap',
            value: '100',
          },
        }),
    })
    const quote = await transport.quote(request())
    expect(quote.prepared.vm === 'evm' && quote.prepared.value).toBe(100n)
  })

  it('throws when liquidity is unavailable', async () => {
    const transport = new ZeroExQuoteTransport({
      apiKey: 'key',
      fetch: async () => jsonResponse({ liquidityAvailable: false }),
    })
    await expect(transport.quote(request())).rejects.toBeInstanceOf(
      SendorTransportError,
    )
  })

  it('builds a Solana swap from 0x instructions', async () => {
    const taker = 'So11111111111111111111111111111111111111112'
    const fetchImpl = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      expect(url).toContain('/solana/swap-instructions')
      expect(init?.method).toBe('POST')
      const payload = JSON.parse(init?.body ?? '{}') as { taker?: string; token_in?: string }
      expect(payload.taker).toBe(taker)
      expect(payload.token_in).toBe(solUsdc.address)
      return jsonResponse({
        amount_out: '250000',
        address_lookup_tables: [],
        instructions: [
          {
            program_id: Array.from({ length: 32 }, () => 0),
            data: [2, 0, 0, 0],
            accounts: [
              {
                is_signer: true,
                is_writable: true,
                pubkey: Array.from({ length: 32 }, () => 1),
              },
            ],
          },
        ],
      })
    })
    const transport = new ZeroExQuoteTransport({
      apiKey: 'key',
      fetch: fetchImpl,
    })
    const solanaRequest = request({
      tokenIn: solUsdc,
      tokenOut: {
        chainId: 792703809,
        address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        decimals: 6,
      },
      taker,
    })
    vi.mocked(withRpcFallback).mockImplementation(async (fn) =>
      fn(solanaRpcStub(taker, 100n), provider),
    )
    const missingChain = new Sendor({
      quoters: [transport],
      chains: [
        createSvmChainTransport({
          chainId: 1,
          rpcUrls,
        }),
      ],
    })
    await expect(missingChain.quote(solanaRequest)).rejects.toBeInstanceOf(SendorNoChainError)

    const sendor = new Sendor({
      quoters: [transport],
      chains: [
        createSvmChainTransport({
          chainId: SOLANA_CHAIN_ID,
          rpcUrls,
        }),
      ],
    })

    const quote = await sendor.quote(solanaRequest)
    expect(quote.originVm).toBe('svm')
    expect(quote.expectedAmountOut).toBe(250000n)
    expect(quote.prepared.vm).toBe('svm')
    if (quote.prepared.vm !== 'svm') {
      throw new Error('expected an svm transaction')
    }
    expect(quote.prepared.serialized.length).toBeGreaterThan(0)
  })

  it('rejects an EVM taker on the Solana path', async () => {
    const transport = new ZeroExQuoteTransport({
      apiKey: 'key',
      fetch: async () => jsonResponse({}),
    })
    await expect(
      transport.quote(
        request({
          tokenIn: { ...usdc, chainId: 792703809 },
          tokenOut: solUsdc,
          taker: '0x1111111111111111111111111111111111111111',
        }),
      ),
    ).rejects.toBeInstanceOf(SendorTransportError)
  })
})
