import { describe, expect, it, vi } from 'vitest'
import { isEvmAddress } from '../address.js'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import {
  isEvmPreparedSignature,
  type ChainTransport,
  type CrossChainQuote,
  type QuoteRequest,
  type TokenRef,
  type TxReceipt,
} from '../types.js'
import { extractRelayOriginDeposit } from './extractRelayOriginTx.js'
import {
  HYPERLIQUID_PERPS_CHAIN_ID,
  HYPERLIQUID_PERPS_USDC_ADDRESS,
} from './hyperliquidPerps.js'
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

const perpsUsdc: TokenRef = {
  chainId: HYPERLIQUID_PERPS_CHAIN_ID,
  address: HYPERLIQUID_PERPS_USDC_ADDRESS,
  decimals: 8,
}

const mainnetUsdc: TokenRef = {
  chainId: 1,
  address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  decimals: 6,
}

function chainTransport(
  chainId: number,
  vm: ChainTransport['vm'],
  waitForTransaction: ChainTransport['waitForTransaction'],
): ChainTransport {
  return {
    chainId,
    vm,
    prepareSend: async () => {
      throw new Error('unused')
    },
    waitForTransaction,
  }
}

const signedHex = `0x${'ab'.repeat(32)}${'11'.repeat(32)}1b`

const sendAssetSign = {
  signatureKind: 'eip712',
  domain: {
    name: 'HyperliquidSignTransaction',
    version: '1',
    chainId: HYPERLIQUID_PERPS_CHAIN_ID,
    verifyingContract: '0x0000000000000000000000000000000000000000',
  },
  types: {
    'HyperliquidTransaction:SendAsset': [
      { name: 'destination', type: 'string' },
      { name: 'amount', type: 'string' },
      { name: 'type', type: 'string' },
      { name: 'signatureChainId', type: 'string' },
    ],
  },
  primaryType: 'HyperliquidTransaction:SendAsset',
  value: {
    type: 'sendAsset',
    destination: '0x865eb9baa5492cef598adf7afb1038654fcb7081',
    amount: '1.000000',
    signatureChainId: '0x539',
  },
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
    ).toThrow(/self-drive does not support/)
  })

  it('returns a Hyperliquid sendAsset signature instead of rejecting it', () => {
    const prepared = extractRelayOriginDeposit(
      [
        {
          id: 'deposit',
          kind: 'signature',
          requestId: 'req-hl',
          items: [
            {
              status: 'incomplete',
              data: {
                sign: sendAssetSign,
                post: {
                  endpoint: '/exchange',
                  method: 'POST',
                  body: { nonce: 7 },
                },
              },
            },
          ],
        },
      ],
      HYPERLIQUID_PERPS_CHAIN_ID,
    )
    expect(isEvmPreparedSignature(prepared)).toBe(true)
    if (!isEvmPreparedSignature(prepared)) {
      throw new Error('expected a signature step')
    }
    expect(prepared.id).toBe('deposit')
    expect(prepared.typedData.primaryType).toBe('HyperliquidTransaction:SendAsset')
    expect(prepared.signatureFormat).toBe('hyperliquid')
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

  it('accepts Hyperliquid perps USDC without treating that id as an EVM address', () => {
    expect(isEvmAddress(HYPERLIQUID_PERPS_USDC_ADDRESS)).toBe(false)
    const transport = new RelayQuoteTransport()
    expect(transport.supports(request({ tokenIn: perpsUsdc, tokenOut: usdc }))).toBe(true)
    expect(
      transport.supports(
        request({
          tokenIn: { ...perpsUsdc, chainId: 8453 },
          tokenOut: solUsdc,
        }),
      ),
    ).toBe(false)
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

  it('resolves a Solana fill from the destination receipt when Relay omits the slot', async () => {
    const signature = 'DestSig1111111111111111111111111111111111111111111111111111111111'
    let statusCalls = 0
    const receipt: TxReceipt = {
      chainType: 'svm',
      signature,
      chainId: solUsdc.chainId,
      slot: 88,
      confirmationStatus: 'confirmed',
      transaction: null,
    }
    const waitForTransaction = vi.fn(async () => receipt)
    const transport = new RelayQuoteTransport({
      chains: [chainTransport(solUsdc.chainId, 'svm', waitForTransaction)],
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        statusCalls += 1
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
    expect(statusCalls).toBe(1)
    expect(waitForTransaction).toHaveBeenCalledTimes(1)
    expect(waitForTransaction).toHaveBeenCalledWith(signature)
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'svm') {
      throw new Error('expected an SVM success')
    }
    expect(result.signature).toBe(signature)
    expect(result.slot).toBe(88)
  })

  it('keeps polling Relay until a Solana slot arrives when no chain client is registered', async () => {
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
        return jsonResponse({ status: 'success', txHashes: [signature], slot: 11 })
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
    expect(result.slot).toBe(11)
  })

  it('includes protocolVersion v2 and executes a sendAsset signature when requested', async () => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = []
    const fetchImpl = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST' && url.includes('/quote/v2')) {
        const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
        expect(body.protocolVersion).toBe('v2')
        expect(body.originChainId).toBe(HYPERLIQUID_PERPS_CHAIN_ID)
        expect(body.originCurrency).toBe(HYPERLIQUID_PERPS_USDC_ADDRESS)
        expect(body.destinationCurrency).toBe(usdc.address)
        return jsonResponse({
          details: { currencyOut: { amount: '990000' } },
          steps: [
            {
              id: 'authorize',
              kind: 'signature',
              requestId: 'req-hl',
              items: [
                {
                  status: 'incomplete',
                  data: {
                    sign: {
                      domain: {
                        name: 'RelayNonceMapping',
                        version: '2',
                        chainId: HYPERLIQUID_PERPS_CHAIN_ID,
                        verifyingContract: '0x0000000000000000000000000000000000000000',
                      },
                      types: { NonceMapping: [{ name: 'nonce', type: 'uint256' }] },
                      primaryType: 'NonceMapping',
                      value: { nonce: 7 },
                    },
                    post: { endpoint: '/authorize', method: 'POST', body: { nonce: 7 } },
                  },
                },
              ],
            },
            {
              id: 'deposit',
              kind: 'signature',
              requestId: 'req-hl',
              items: [
                {
                  status: 'incomplete',
                  data: {
                    sign: sendAssetSign,
                    post: { endpoint: '/exchange', method: 'POST', body: { nonce: 7 } },
                  },
                },
              ],
            },
          ],
        })
      }
      if (init?.method === 'POST') {
        posts.push({
          url,
          body: JSON.parse(init.body ?? '{}') as Record<string, unknown>,
        })
        return jsonResponse({ status: 'ok' })
      }
      return jsonResponse({ status: 'success', txHashes: ['0xdest'] })
    })
    const transport = new RelayQuoteTransport({
      fetch: fetchImpl,
      sleep: async () => undefined,
    })
    const quote = await transport.quote(
      request({
        protocolVersion: 'v2',
        tokenIn: perpsUsdc,
        tokenOut: usdc,
      }),
    )
    expect(isEvmPreparedSignature(quote.prepared)).toBe(true)
    if (!isEvmPreparedSignature(quote.prepared) || !quote.executeOrigin) {
      throw new Error('expected a sendAsset signature step')
    }
    expect(quote.prepared.typedData.primaryType).toBe('HyperliquidTransaction:SendAsset')
    expect(quote.prepared.typedData.message.type).toBe('sendAsset')

    const submitted = await quote.executeOrigin(async () => signedHex)
    expect(submitted.hash).toBe('req-hl')
    expect(posts).toHaveLength(2)
    expect(posts[0]?.url).toContain('/authorize')
    expect(posts[0]?.url).toContain('signature=')
    expect(posts[0]?.body.signature).toBe(signedHex)
    expect(posts[1]?.url).toContain('/exchange')
    expect(posts[1]?.body.signature).toMatchObject({ v: 27 })
  })

  it('quotes a token sale into Hyperliquid perps as an EVM deposit', async () => {
    let quoteBody: Record<string, unknown> | undefined
    const transport = new RelayQuoteTransport({
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          quoteBody = JSON.parse(init.body ?? '{}') as Record<string, unknown>
          return jsonResponse(relayQuoteBody)
        }
        return jsonResponse({
          status: 'success',
          txHashes: ['0xdest'],
          blockNumber: '10',
          gasUsed: '21000',
        })
      },
      sleep: async () => undefined,
    })
    const quote = await transport.quote(
      request({
        tokenIn: usdc,
        tokenOut: perpsUsdc,
      }),
    )
    expect(quoteBody?.protocolVersion).toBeUndefined()
    expect(quoteBody?.originCurrency).toBe(usdc.address)
    expect(quoteBody?.destinationChainId).toBe(HYPERLIQUID_PERPS_CHAIN_ID)
    expect(quoteBody?.destinationCurrency).toBe(HYPERLIQUID_PERPS_USDC_ADDRESS)
    expect(quote.prepared).toMatchObject({ vm: 'evm', to: '0xdeposit', data: '0xddd' })
    if (quote.kind !== 'cross-chain') {
      throw new Error('expected a cross-chain quote')
    }
    expect(quote.destinationVm).toBe('evm')
    const result = await quote.waitForFill({ originHash: '0xorigin' })
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'evm') {
      throw new Error('expected an EVM success')
    }
    expect(result.chainId).toBe(HYPERLIQUID_PERPS_CHAIN_ID)
    expect(result.blockNumber).toBe(10n)
    expect(result.gasUsed).toBe(21000n)
  })

  it('polls again when Relay success has no destination hash yet', async () => {
    let statusCalls = 0
    const transport = new RelayQuoteTransport({
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        statusCalls += 1
        if (statusCalls === 1) {
          return jsonResponse({ status: 'success', inTxHashes: ['0xorigin'] })
        }
        return jsonResponse({
          status: 'success',
          txHashes: ['0xdest'],
          blockNumber: '4',
          gasUsed: '100',
        })
      },
      sleep: async () => undefined,
      pollMaxAttempts: 4,
    })
    const quote = (await transport.quote(
      request({ tokenOut: mainnetUsdc }),
    )) as CrossChainQuote
    const result = await quote.waitForFill({ originHash: '0xorigin' })
    expect(statusCalls).toBe(2)
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'evm') {
      throw new Error('expected an EVM success')
    }
    expect(result.hash).toBe('0xdest')
  })

  it('resolves an EVM fill from the destination receipt and stops polling Relay', async () => {
    let statusCalls = 0
    const receipt: TxReceipt = {
      chainType: 'evm',
      hash: '0xdest',
      chainId: mainnetUsdc.chainId,
      status: 'success',
      blockNumber: 99n,
      gasUsed: 21000n,
      logs: [{ address: mainnetUsdc.address, topics: [], data: '0x' }],
    }
    const waitForTransaction = vi.fn(async () => receipt)
    const transport = new RelayQuoteTransport({
      chains: [chainTransport(mainnetUsdc.chainId, 'evm', waitForTransaction)],
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        statusCalls += 1
        return jsonResponse({ status: 'success', txHashes: ['0xdest'] })
      },
      sleep: async () => undefined,
      pollMaxAttempts: 5,
    })
    const quote = (await transport.quote(
      request({ tokenOut: mainnetUsdc }),
    )) as CrossChainQuote
    const result = await quote.waitForFill({ originHash: '0xorigin' })
    expect(statusCalls).toBe(1)
    expect(waitForTransaction).toHaveBeenCalledTimes(1)
    expect(waitForTransaction).toHaveBeenCalledWith('0xdest')
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'evm') {
      throw new Error('expected an EVM success')
    }
    expect(result.blockNumber).toBe(99n)
    expect(result.gasUsed).toBe(21000n)
    expect(result.hash).toBe('0xdest')
    expect(result.txReceipt.logs).toEqual(receipt.chainType === 'evm' ? receipt.logs : [])
    expect(typeof result.filledAt).toBe('number')
  })

  it('returns a failed fill when the destination receipt reverted', async () => {
    const transport = new RelayQuoteTransport({
      chains: [
        chainTransport(mainnetUsdc.chainId, 'evm', async () => ({
          chainType: 'evm',
          hash: '0xdest',
          chainId: mainnetUsdc.chainId,
          status: 'reverted',
          blockNumber: 3n,
          gasUsed: 21000n,
          logs: [],
          revertReason: 'execution failed',
        })),
      ],
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        return jsonResponse({ status: 'success', txHashes: ['0xdest'] })
      },
      sleep: async () => undefined,
    })
    const quote = (await transport.quote(
      request({ tokenOut: mainnetUsdc }),
    )) as CrossChainQuote
    const result = await quote.waitForFill({ originHash: '0xorigin' })
    expect(result.status).toBe('failed')
    if (result.status !== 'failed') {
      throw new Error('expected a failed fill')
    }
    expect(result.transactionId).toBe('0xdest')
    expect(result.error.message).toMatch(/reverted/i)
  })

  it('keeps polling Relay for block and gas when no destination chain is registered', async () => {
    let statusCalls = 0
    const transport = new RelayQuoteTransport({
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        statusCalls += 1
        if (statusCalls === 1) {
          return jsonResponse({ status: 'pending', txHashes: ['0xdest'] })
        }
        return jsonResponse({
          status: 'success',
          txHashes: ['0xdest'],
          blockNumber: '15',
          gasUsed: '21000',
        })
      },
      sleep: async () => undefined,
      pollMaxAttempts: 5,
    })
    const quote = (await transport.quote(
      request({ tokenOut: mainnetUsdc }),
    )) as CrossChainQuote
    const result = await quote.waitForFill({ originHash: '0xorigin' })
    expect(statusCalls).toBe(2)
    expect(result.status).toBe('success')
    if (result.status !== 'success' || result.chainType !== 'evm') {
      throw new Error('expected an EVM success')
    }
    expect(result.blockNumber).toBe(15n)
    expect(result.gasUsed).toBe(21000n)
  })

  it('times out when Relay success never includes a destination hash', async () => {
    let statusCalls = 0
    const transport = new RelayQuoteTransport({
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        statusCalls += 1
        return jsonResponse({ status: 'success', inTxHashes: ['0xorigin'] })
      },
      sleep: async () => undefined,
      pollMaxAttempts: 3,
    })
    const quote = (await transport.quote(request())) as CrossChainQuote
    await expect(quote.waitForFill({ originHash: '0xorigin' })).rejects.toThrow(
      /fill was not observed before the poll cap/,
    )
    expect(statusCalls).toBe(3)
  })

  it('times out when a destination hash never gets a receipt', async () => {
    const transport = new RelayQuoteTransport({
      fetch: async (_url, init) => {
        if (init?.method === 'POST') {
          return jsonResponse(relayQuoteBody)
        }
        return jsonResponse({ status: 'success', txHashes: ['0xdest'] })
      },
      sleep: async () => undefined,
      pollMaxAttempts: 2,
    })
    const quote = (await transport.quote(
      request({ tokenOut: mainnetUsdc }),
    )) as CrossChainQuote
    await expect(quote.waitForFill({ originHash: '0xorigin' })).rejects.toThrow(
      /destination hash was seen but the receipt was not available/,
    )
  })
})
