import { describe, expect, it, vi } from 'vitest'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import { SOLANA_CHAIN_ID } from '../svm/solanaChainId.js'
import type { QuoteRequest, TokenRef } from '../types.js'
import { JupiterQuoteTransport } from './JupiterQuoteTransport.js'

const usdc: TokenRef = {
  chainId: SOLANA_CHAIN_ID,
  address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  decimals: 6,
}

const wsol: TokenRef = {
  chainId: SOLANA_CHAIN_ID,
  address: 'So11111111111111111111111111111111111111112',
  decimals: 9,
}

const evmUsdc: TokenRef = {
  chainId: 8453,
  address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  decimals: 6,
}

const taker = '11111111111111111111111111111111'

function request(overrides?: Partial<QuoteRequest>): QuoteRequest {
  return {
    tokenIn: usdc,
    tokenOut: wsol,
    amountIn: 1_000_000n,
    taker,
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

describe('JupiterQuoteTransport', () => {
  it('requires apiKey', () => {
    expect(() => new JupiterQuoteTransport({ apiKey: '' })).toThrow(SendorConfigError)
  })

  it('supports Solana mints only', () => {
    const transport = new JupiterQuoteTransport({ apiKey: 'jup-key' })
    expect(transport.supports(request())).toBe(true)
    expect(transport.supports(request({ tokenIn: evmUsdc, tokenOut: evmUsdc }))).toBe(false)
    expect(
      transport.supports(
        request({
          tokenIn: { ...evmUsdc, chainId: SOLANA_CHAIN_ID },
          tokenOut: wsol,
        }),
      ),
    ).toBe(false)
  })

  it('maps an order to a serialized transaction', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
      expect(url).toContain('/order')
      expect(url).toContain(`inputMint=${usdc.address}`)
      expect(url).toContain('amount=1000000')
      expect(init?.headers?.['x-api-key']).toBe('jup-key')
      return jsonResponse({
        outAmount: '900',
        transaction: 'AQID',
      })
    })
    const transport = new JupiterQuoteTransport({
      apiKey: 'jup-key',
      fetch: fetchImpl,
    })
    const quote = await transport.quote(request())
    expect(quote.originVm).toBe('svm')
    expect(quote.expectedAmountOut).toBe(900n)
    expect(quote.prepared).toEqual({
      vm: 'svm',
      chainId: SOLANA_CHAIN_ID,
      serialized: 'AQID',
    })
  })

  it('rejects an EVM address passed to quote', async () => {
    const transport = new JupiterQuoteTransport({
      apiKey: 'jup-key',
      fetch: async () => jsonResponse({}),
    })
    await expect(transport.quote(request({ tokenOut: evmUsdc }))).rejects.toBeInstanceOf(
      SendorTransportError,
    )
  })
})
