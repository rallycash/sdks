import { describe, expect, it, vi } from 'vitest'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import type { QuoteRequest, TokenRef } from '../types.js'
import { ZeroExQuoteTransport } from './ZeroExQuoteTransport.js'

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
    expect(fetchImpl.mock.calls[0]?.[1]?.headers?.['0x-api-key']).toBe('key')
    expect(fetchImpl.mock.calls[0]?.[1]?.headers?.['0x-version']).toBe('v2')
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
})
