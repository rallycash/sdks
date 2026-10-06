import { describe, expect, it, vi } from 'vitest'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import type { CrossChainQuote, QuoteRequest, TokenRef } from '../types.js'
import { extractRelayOriginDeposit } from './extractRelayOriginTx.js'
import { RelayQuoteTransport } from './RelayQuoteTransport.js'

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
    tokenOut: solUsdc,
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

const relayQuoteBody = {
  details: { currencyOut: { amount: '990000' } },
  steps: [
    {
      requestId: 'req-1',
      kind: 'transaction',
      items: [
        {
          data: {
            to: '0xapprove',
            data: '0xaaa',
            value: '0',
            chainId: 8453,
          },
        },
        {
          data: {
            to: '0xdeposit',
            data: '0xddd',
            value: '0',
            chainId: 8453,
          },
        },
      ],
    },
  ],
}

describe('extractRelayOriginDeposit', () => {
  it('uses the last origin-chain transaction as the deposit', () => {
    const deposit = extractRelayOriginDeposit(relayQuoteBody.steps, 8453)
    expect(deposit).toEqual({
      vm: 'evm',
      chainId: 8453,
      to: '0xdeposit',
      data: '0xddd',
    })
  })

  it('rejects pending signature routes', () => {
    expect(() =>
      extractRelayOriginDeposit(
        [
          {
            id: 'permit',
            kind: 'signature',
            items: [{ status: 'incomplete', data: { sign: { typedData: {} } } }],
          },
        ],
        8453,
      ),
    ).toThrow(SendorTransportError)
  })
})

describe('RelayQuoteTransport', () => {
  it('supports cross-chain by default', () => {
    const transport = new RelayQuoteTransport()
    expect(transport.supports(request())).toBe(true)
    expect(transport.supports(request({ tokenOut: weth }))).toBe(false)
  })

  it('can opt into same-chain quotes', () => {
    const transport = new RelayQuoteTransport({ sameChain: true })
    expect(transport.supports(request({ tokenOut: weth }))).toBe(true)
  })

  it('does not support SVM origin', () => {
    const transport = new RelayQuoteTransport()
    expect(transport.supports(request({ tokenIn: solUsdc, tokenOut: usdc }))).toBe(
      false,
    )
  })

  it('requires taker', async () => {
    const transport = new RelayQuoteTransport({
      fetch: async () => jsonResponse({}),
    })
    const { taker: _taker, ...withoutTaker } = request()
    await expect(transport.quote(withoutTaker)).rejects.toBeInstanceOf(
      SendorConfigError,
    )
  })

  it('maps a cross-chain quote and polls waitForFill', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        expect(url).toContain('/quote/v2')
        return jsonResponse(relayQuoteBody)
      }
      expect(url).toContain('/intents/status/v3')
      expect(url).toContain('requestId=req-1')
      return jsonResponse({ status: 'success', txHashes: ['0xdest'], slot: 42 })
    })
    const transport = new RelayQuoteTransport({
      apiKey: 'relay-key',
      fetch: fetchImpl,
      sleep: async () => undefined,
    })

    const quote = await transport.quote(request())
    expect(quote.kind).toBe('cross-chain')
    expect(quote.source).toBe('relay')
    expect(quote.expectedAmountOut).toBe(990000n)
    expect(quote.prepared).toMatchObject({
      vm: 'evm',
      to: '0xdeposit',
      data: '0xddd',
    })

    const result = await (quote as CrossChainQuote).waitForFill({
      originHash: '0xorigin',
    })
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'svm') {
      throw new Error('expected an SVM success')
    }
    expect(result.signature).toBe('0xdest')
    expect(result.transactionId).toBe('0xdest')
    expect(result.slot).toBe(42)
    expect(fetchImpl.mock.calls[0]?.[1]?.headers?.['x-api-key']).toBe('relay-key')
  })

  it('keeps polling until a destination hash appears', async () => {
    let statusCalls = 0
    const transport = new RelayQuoteTransport({
      fetch: async (_url: string, init?: { method?: string }) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        statusCalls += 1
        if (statusCalls < 3) {
          return jsonResponse({ status: 'pending' })
        }
        return jsonResponse({ txHashes: ['0xfill'], slot: 7 })
      },
      sleep: async () => undefined,
      pollMaxAttempts: 5,
    })

    const quote = (await transport.quote(request())) as CrossChainQuote
    const result = await quote.waitForFill({ originHash: '0xorigin' })
    expect(statusCalls).toBe(3)
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'svm') {
      throw new Error('expected an SVM success')
    }
    expect(result.signature).toBe('0xfill')
    expect(result.slot).toBe(7)
  })

  it('fails waitForFill on refund/failure', async () => {
    const transport = new RelayQuoteTransport({
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        return jsonResponse({ status: 'refund', details: 'user refunded' })
      },
      sleep: async () => undefined,
    })
    const quote = (await transport.quote(request())) as CrossChainQuote
    await expect(quote.waitForFill({ originHash: '0xorigin' })).rejects.toThrow(
      /user refunded/,
    )
  })

  it('resolves a successful Solana fill when Relay omits the slot', async () => {
    const signature = 'DestSig1111111111111111111111111111111111111111111111111111111111'
    const transport = new RelayQuoteTransport({
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        return jsonResponse({
          status: 'success',
          inTxHashes: ['0xorigin'],
          txHashes: [signature],
          originChainId: 4663,
          destinationChainId: 792703809,
          failReason: 'N/A',
        })
      },
      sleep: async () => undefined,
    })
    const quote = (await transport.quote(request())) as CrossChainQuote
    const result = await quote.waitForFill({ originHash: '0xorigin' })
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'svm') {
      throw new Error('expected an SVM success')
    }
    expect(result.signature).toBe(signature)
    expect(result.slot).toBeNull()
  })

  it('keeps polling when a destination hash arrives before the slot', async () => {
    let statusCalls = 0
    const signature = 'DestSig2222222222222222222222222222222222222222222222222222222222'
    const transport = new RelayQuoteTransport({
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        statusCalls += 1
        if (statusCalls === 1) {
          return jsonResponse({ status: 'pending', txHashes: [signature] })
        }
        return jsonResponse({ status: 'success', txHashes: [signature] })
      },
      sleep: async () => undefined,
      pollMaxAttempts: 5,
    })
    const quote = (await transport.quote(request())) as CrossChainQuote
    const result = await quote.waitForFill({ originHash: '0xorigin' })
    expect(statusCalls).toBe(2)
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'svm') {
      throw new Error('expected an SVM success')
    }
    expect(result.signature).toBe(signature)
    expect(result.slot).toBeNull()
  })

  it('throws missing destination slot only after success with no destination tx', async () => {
    const transport = new RelayQuoteTransport({
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        return jsonResponse({ status: 'success', inTxHashes: ['0xorigin'] })
      },
      sleep: async () => undefined,
    })
    const quote = (await transport.quote(request())) as CrossChainQuote
    await expect(quote.waitForFill({ originHash: '0xorigin' })).rejects.toThrow(
      /missing a destination slot/,
    )
  })
})
