import { describe, expect, it, vi } from 'vitest'
import { SendorConfigError, SendorQuoteError, SendorTransportError } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import { Sendor } from '../Sendor.js'
import { SOLANA_CHAIN_ID } from '../svm/solanaChainId.js'
import type { ChainTransport, QuoteRequest, TokenRef } from '../types.js'
import {
  OKX_DEX_API_BASE_URL,
  OKX_SOLANA_CHAIN_INDEX,
  OKX_SWAP_PATH,
  OkxQuoteTransport,
  okxAccessSign,
} from './OkxQuoteTransport.js'

const evmUsdc: TokenRef = {
  chainId: 8453,
  address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  decimals: 6,
}

const evmWeth: TokenRef = {
  chainId: 8453,
  address: '0x4200000000000000000000000000000000000006',
  decimals: 18,
}

const solUsdc: TokenRef = {
  chainId: SOLANA_CHAIN_ID,
  address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  decimals: 6,
}

const solWsol: TokenRef = {
  chainId: SOLANA_CHAIN_ID,
  address: 'So11111111111111111111111111111111111111112',
  decimals: 9,
}

const evmTaker = '0x1111111111111111111111111111111111111111'
const solTaker = '11111111111111111111111111111111'

const credentials = {
  apiKey: 'okx-key',
  secretKey: 'okx-secret',
  passphrase: 'okx-passphrase',
}

function jsonResponse(body: unknown, status = 200): Awaited<ReturnType<FetchLike>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

function evmRequest(overrides?: Partial<QuoteRequest>): QuoteRequest {
  return {
    tokenIn: evmUsdc,
    tokenOut: evmWeth,
    amountIn: 1_000_000n,
    taker: evmTaker,
    ...overrides,
  }
}

function solanaRequest(overrides?: Partial<QuoteRequest>): QuoteRequest {
  return {
    tokenIn: solUsdc,
    tokenOut: solWsol,
    amountIn: 1_000_000n,
    taker: solTaker,
    ...overrides,
  }
}

function swapBody(input: {
  toTokenAmount: string
  tx: Record<string, unknown>
  fromTokenAmount?: string
  signatureData?: unknown[]
}) {
  return {
    code: '0',
    msg: '',
    data: [
      {
        routerResult: {
          toTokenAmount: input.toTokenAmount,
          ...(input.fromTokenAmount ? { fromTokenAmount: input.fromTokenAmount } : {}),
        },
        tx: {
          ...input.tx,
          ...(input.signatureData ? { signatureData: input.signatureData } : {}),
        },
      },
    ],
  }
}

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

const OKX_SIGN_VECTOR = {
  secret: 'proxy',
  message: '2020-12-08T09:08:57.715ZGET/api/v6/dex/aggregator/swap?amount=1',
  signature: 'h7gm/8+Vhcw8iAVaKMy5aTQ5qPsSdTK8M4iP8lw2Ycw=',
}

describe('OkxQuoteTransport', () => {
  it('signs a known HMAC-SHA256 vector without crypto.subtle', async () => {
    const cryptoObj = globalThis.crypto
    const previous = Object.getOwnPropertyDescriptor(cryptoObj, 'subtle')
    Object.defineProperty(cryptoObj, 'subtle', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: undefined,
    })
    try {
      expect(cryptoObj.subtle).toBeUndefined()
      await expect(
        okxAccessSign(OKX_SIGN_VECTOR.secret, OKX_SIGN_VECTOR.message),
      ).resolves.toBe(OKX_SIGN_VECTOR.signature)
    } finally {
      if (previous) Object.defineProperty(cryptoObj, 'subtle', previous)
      else Reflect.deleteProperty(cryptoObj, 'subtle')
    }
  })

  it('requires credentials before any request', () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}))
    expect(
      () =>
        new OkxQuoteTransport({
          apiKey: '',
          secretKey: 'secret',
          passphrase: 'pass',
          fetch: fetchImpl,
        }),
    ).toThrow(SendorConfigError)
    expect(
      () =>
        new OkxQuoteTransport({
          apiKey: 'key',
          secretKey: '',
          passphrase: 'pass',
          fetch: fetchImpl,
        }),
    ).toThrow(SendorConfigError)
    expect(
      () =>
        new OkxQuoteTransport({
          apiKey: 'key',
          secretKey: 'secret',
          passphrase: '',
          fetch: fetchImpl,
        }),
    ).toThrow(SendorConfigError)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('maps an EVM swap to a prepared transaction', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url.startsWith(`${OKX_DEX_API_BASE_URL}${OKX_SWAP_PATH}?`)).toBe(true)
      expect(url).toContain('chainIndex=8453')
      expect(url).toContain(`fromTokenAddress=${evmUsdc.address}`)
      expect(url).toContain('amount=1000000')
      expect(url).toContain('slippagePercent=0.5')
      expect(url).toContain('approveTransaction=true')
      expect(url).toContain('approveAmount=1000000')
      return jsonResponse(
        swapBody({
          toTokenAmount: '900',
          tx: {
            to: '0x5E1f62Dac767b0491e3CE72469C217365D5B48cC',
            data: '0xabcdef',
            value: '0',
          },
        }),
      )
    })
    const transport = new OkxQuoteTransport({ ...credentials, fetch: fetchImpl })
    const quote = await transport.quote(evmRequest())
    expect(quote.source).toBe('okx')
    expect(quote.originVm).toBe('evm')
    expect(quote.expectedAmountOut).toBe(900n)
    expect(quote.prepared).toEqual({
      vm: 'evm',
      chainId: 8453,
      to: '0x5E1f62Dac767b0491e3CE72469C217365D5B48cC',
      data: '0xabcdef',
    })
    expect(quote.allowance).toBeNull()
  })

  it('puts the OKX approve contract and amount on the quote', async () => {
    const approveContract = '0x40aA958dd87FC8305b97f2BA922CDdCa374bcD7f'
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        swapBody({
          toTokenAmount: '900',
          tx: {
            to: '0x5E1f62Dac767b0491e3CE72469C217365D5B48cC',
            data: '0xabcdef',
            value: '0',
          },
          fromTokenAmount: '2000000',
          signatureData: [
            JSON.stringify({
              approveContract,
              approveTxCalldata:
                '0x095ea7b300000000000000000000000040aa958dd87fc8305b97f2ba922cddca374bcd7f0000000000000000000000000000000000000000000000000000000000989680',
            }),
          ],
        }),
      ),
    )
    const transport = new OkxQuoteTransport({ ...credentials, fetch: fetchImpl })
    const quote = await transport.quote(evmRequest())
    expect(quote.allowance).toEqual({
      spender: approveContract,
      amount: 10_000_000n,
    })
    expect(quote.prepared.vm === 'evm' && quote.prepared.to).not.toBe(approveContract)
  })

  it('maps a Solana swap to a base64 serialized transaction', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
      expect(url).toContain(`chainIndex=${OKX_SOLANA_CHAIN_INDEX}`)
      expect(url).not.toContain(`chainIndex=${SOLANA_CHAIN_ID}`)
      expect(url).not.toContain('approveTransaction=')
      expect(url).not.toContain('approveAmount=')
      expect(init?.headers?.['OK-ACCESS-KEY']).toBe('okx-key')
      expect(init?.headers?.['OK-ACCESS-PASSPHRASE']).toBe('okx-passphrase')
      expect(init?.headers?.['OK-ACCESS-SIGN']).toBeTruthy()
      expect(init?.headers?.['OK-ACCESS-SIGN']).not.toBe('okx-secret')
      const timestamp = init?.headers?.['OK-ACCESS-TIMESTAMP'] ?? ''
      const parsed = new URL(url)
      const expected = await sign(`${timestamp}GET${parsed.pathname}${parsed.search}`)
      expect(init?.headers?.['OK-ACCESS-SIGN']).toBe(expected)
      return jsonResponse(
        swapBody({
          toTokenAmount: '99',
          tx: { data: '2' },
        }),
      )
    })
    const transport = new OkxQuoteTransport({ ...credentials, fetch: fetchImpl })
    const quote = await transport.quote(solanaRequest())
    expect(quote.source).toBe('okx')
    expect(quote.originVm).toBe('svm')
    expect(quote.expectedAmountOut).toBe(99n)
    expect(quote.prepared).toEqual({
      vm: 'svm',
      chainId: SOLANA_CHAIN_ID,
      serialized: 'AQ==',
    })
    expect(quote.allowance).toBeNull()
  })

  it('turns an OKX error into a Sendor quote error named okx', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('chainIndex=1')) {
        return jsonResponse({ code: '51000', msg: 'Chain not supported' }, 200)
      }
      return jsonResponse({ code: '50011', msg: 'Parameter error' }, 400)
    })
    const transport = new OkxQuoteTransport({ ...credentials, fetch: fetchImpl })
    const sendor = new Sendor({ quoters: [transport], chains: [chain] })

    await expect(sendor.quote(evmRequest())).rejects.toBeInstanceOf(SendorQuoteError)
    try {
      await sendor.quote(evmRequest())
    } catch (error) {
      expect(SendorQuoteError.matchesError(error)).toBe(true)
      if (!SendorQuoteError.matchesError(error)) return
      const cause = error.errors[0]
      expect(SendorTransportError.matchesError(cause)).toBe(true)
      if (!SendorTransportError.matchesError(cause)) return
      expect(cause.source).toBe('okx')
      expect(cause.name).toBe('SendorTransportError')
      expect(cause.message).toBe('Parameter error')
    }

    await expect(
      transport.quote(evmRequest({ tokenIn: { ...evmUsdc, chainId: 1 }, tokenOut: { ...evmWeth, chainId: 1 } })),
    ).rejects.toMatchObject({
      source: 'okx',
      message: 'Chain not supported',
    })
  })

  it('rejects a chain OKX cannot quote without calling the network', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}))
    const transport = new OkxQuoteTransport({ ...credentials, fetch: fetchImpl })
    await expect(
      transport.quote(
        evmRequest({
          tokenOut: { ...evmWeth, chainId: 1 },
        }),
      ),
    ).rejects.toMatchObject({
      source: 'okx',
      message: 'OKX quotes same-chain EVM and Solana swaps only',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

async function sign(message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('okx-secret'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  let binary = ''
  for (const byte of new Uint8Array(signature)) binary += String.fromCharCode(byte)
  return btoa(binary)
}
