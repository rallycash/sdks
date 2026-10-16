import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type EvmSponsoredTransaction,
  type Hex,
  type SolanaSponsoredTransaction,
  TransactionDispatchError,
  TransactionDispatcher,
} from './TransactionDispatcher.js'

const HASH = '0xabc' as Hex
const RAW = '0xdead' as Hex
const URLS = ['https://rpc-a.example', 'https://rpc-b.example']
const TX = {
  chainId: 4663,
  from: '0xAb3aFe15Be490Ff01C577aC79E4c9A501cA9819d' as Hex,
  to: '0x90b503f9688e5b34e90b15f4797c0822dc5e7a80' as Hex,
  data: '0xa9059cbb' as Hex,
}

const evmSigner = {
  signTransaction: vi.fn(async () => ({
    vm: 'evm' as const,
    chainId: 4663,
    serialized: '0x1111',
  })),
}

const solanaBytes = new Uint8Array([1, 2, 3])
const solanaSigner = {
  chainId: 792703809,
  signTransaction: vi.fn(async () => ({
    vm: 'svm' as const,
    chainId: 792703809,
    serialized: globalThis.btoa(String.fromCharCode(4, 5, 6)),
  })),
}

function rpcResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function installFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => handler(url, init ?? {})),
  )
}

function requestBody(init: RequestInit): { method: string; params: unknown[] } {
  return JSON.parse(String(init.body)) as { method: string; params: unknown[] }
}

describe('TransactionDispatcher', () => {
  beforeEach(() => {
    evmSigner.signTransaction.mockClear()
    solanaSigner.signTransaction.mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('calls sponsor once and broadcasts the same payload to every EVM URL', async () => {
    const seen: Array<{ url: string; method: string; params: unknown[] }> = []
    installFetch(async (url, init) => {
      const body = requestBody(init)
      seen.push({ url, method: body.method, params: body.params })
      if (url.endsWith('rpc-a.example')) {
        return rpcResponse({ error: { message: '429' } })
      }
      return rpcResponse({ result: HASH })
    })
    const sponsored: EvmSponsoredTransaction = {
      serializedTransaction: RAW,
      txHash: HASH,
      relayerAddress: '0xrelayer',
    }
    const sponsor = vi.fn(async () => sponsored)
    const dispatcher = new TransactionDispatcher({
      evm: { rpcUrls: URLS, sponsor },
    })

    const result = await dispatcher.send({
      chain: 'evm',
      sponsor: true,
      transaction: TX,
      signer: evmSigner,
    })

    expect(result).toEqual({ chain: 'evm', hash: HASH })
    expect(sponsor).toHaveBeenCalledOnce()
    expect(sponsor).toHaveBeenCalledWith({ transaction: TX, signer: evmSigner })
    expect(seen.map((call) => call.url).sort()).toEqual([...URLS].sort())
    expect(seen.every((call) => call.method === 'eth_sendRawTransaction')).toBe(
      true,
    )
    expect(seen.every((call) => call.params[0] === RAW)).toBe(true)
    expect(evmSigner.signTransaction).not.toHaveBeenCalled()
  })

  it('signs once and broadcasts a user-paid EVM transaction to every URL', async () => {
    const urls: string[] = []
    installFetch(async (url) => {
      urls.push(url)
      return rpcResponse({ result: HASH })
    })
    const sponsor = vi.fn()
    const dispatcher = new TransactionDispatcher({
      evm: { rpcUrls: URLS, sponsor },
    })

    const result = await dispatcher.send({
      chain: 'evm',
      transaction: TX,
      signer: evmSigner,
    })

    expect(result).toEqual({ chain: 'evm', hash: HASH })
    expect(evmSigner.signTransaction).toHaveBeenCalledOnce()
    expect(evmSigner.signTransaction).toHaveBeenCalledWith({
      vm: 'evm',
      chainId: TX.chainId,
      to: TX.to,
      data: TX.data,
    })
    expect(urls.sort()).toEqual([...URLS].sort())
    expect(sponsor).not.toHaveBeenCalled()
  })

  it('broadcasts one sponsored Solana payload to every URL', async () => {
    const seen: Array<{ url: string; method: string; payload: unknown }> = []
    installFetch(async (url, init) => {
      const body = requestBody(init)
      seen.push({ url, method: body.method, payload: body.params[0] })
      if (url.endsWith('rpc-a.example')) {
        return rpcResponse({ error: { message: 'down' } })
      }
      return rpcResponse({ result: 'sig' })
    })
    const wire = new Uint8Array([9])
    const sponsored: SolanaSponsoredTransaction = {
      serializedTransaction: wire,
      signature: 'relay-sig',
      feePayer: 'fee',
    }
    const sponsor = vi.fn(async () => sponsored)
    const dispatcher = new TransactionDispatcher({
      solana: { rpcUrls: URLS, sponsor },
    })

    const result = await dispatcher.send({
      chain: 'solana',
      sponsor: true,
      transaction: { serialized: solanaBytes },
      signer: solanaSigner,
    })

    expect(result).toEqual({ chain: 'solana', signature: 'sig' })
    expect(sponsor).toHaveBeenCalledOnce()
    expect(seen.map((call) => call.url).sort()).toEqual([...URLS].sort())
    expect(seen.every((call) => call.method === 'sendTransaction')).toBe(true)
    expect(new Set(seen.map((call) => call.payload)).size).toBe(1)
    expect(solanaSigner.signTransaction).not.toHaveBeenCalled()
  })

  it('signs and broadcasts a user-paid Solana transaction', async () => {
    installFetch(async () => rpcResponse({ result: 'sig' }))
    const sponsor = vi.fn()
    const dispatcher = new TransactionDispatcher({
      solana: { rpcUrls: URLS, sponsor },
    })

    const result = await dispatcher.send({
      chain: 'solana',
      transaction: { serialized: solanaBytes },
      signer: solanaSigner,
    })

    expect(result).toEqual({ chain: 'solana', signature: 'sig' })
    expect(solanaSigner.signTransaction).toHaveBeenCalledWith({
      vm: 'svm',
      chainId: solanaSigner.chainId,
      serialized: globalThis.btoa(String.fromCharCode(...solanaBytes)),
    })
    expect(sponsor).not.toHaveBeenCalled()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
  })

  it('uses the relayer hash when an HTTP error body says already known', async () => {
    installFetch(
      async () =>
        new Response(JSON.stringify({ error: { message: 'already known' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
    )
    const dispatcher = new TransactionDispatcher({
      evm: {
        rpcUrls: URLS,
        sponsor: async () => ({
          serializedTransaction: RAW,
          txHash: '0xaaa1' as Hex,
        }),
      },
    })

    const result = await dispatcher.send({
      chain: 'evm',
      sponsor: true,
      transaction: TX,
      signer: evmSigner,
    })

    expect(result.hash).toBe('0xaaa1')
  })

  it('uses the relayer hash when every rebroadcast is already known', async () => {
    installFetch(async () =>
      rpcResponse({ error: { message: 'already known' } }),
    )
    const dispatcher = new TransactionDispatcher({
      evm: {
        rpcUrls: URLS,
        sponsor: async () => ({
          serializedTransaction: RAW,
          txHash: '0xaaa1' as Hex,
        }),
      },
    })

    const result = await dispatcher.send({
      chain: 'evm',
      sponsor: true,
      transaction: TX,
      signer: evmSigner,
    })

    expect(result.hash).toBe('0xaaa1')
  })

  it('uses the relayer signature when the Solana rebroadcast is already processed', async () => {
    installFetch(async () =>
      rpcResponse({ error: { message: 'Transaction already processed' } }),
    )
    const dispatcher = new TransactionDispatcher({
      solana: {
        rpcUrls: URLS,
        sponsor: async () => ({
          serializedTransaction: new Uint8Array([9]),
          signature: 'landed-sig',
        }),
      },
    })

    const result = await dispatcher.send({
      chain: 'solana',
      sponsor: true,
      transaction: { serialized: solanaBytes },
      signer: solanaSigner,
    })

    expect(result.signature).toBe('landed-sig')
  })

  it('throws when sponsorship is requested and missing', async () => {
    const dispatcher = new TransactionDispatcher({
      evm: { rpcUrls: URLS },
    })

    await expect(
      dispatcher.send({
        chain: 'evm',
        sponsor: true,
        transaction: TX,
        signer: evmSigner,
      }),
    ).rejects.toMatchObject({ code: 'sponsor_required' })
  })

  it('throws when a user-paid send has no signer', async () => {
    const dispatcher = new TransactionDispatcher({
      evm: { rpcUrls: URLS },
    })

    await expect(
      dispatcher.send({
        chain: 'evm',
        transaction: TX,
        signer: null as unknown as typeof evmSigner,
      }),
    ).rejects.toMatchObject({ code: 'signer_required' })
  })

  it('wraps a sponsor failure and does not broadcast', async () => {
    installFetch(async () => rpcResponse({ result: HASH }))
    const cause = new Error('relayer down')
    const dispatcher = new TransactionDispatcher({
      evm: {
        rpcUrls: URLS,
        sponsor: async () => {
          throw cause
        },
      },
    })

    await expect(
      dispatcher.send({
        chain: 'evm',
        sponsor: true,
        transaction: TX,
        signer: evmSigner,
      }),
    ).rejects.toMatchObject({
      code: 'submit_failed',
      message: 'relayer down',
      cause,
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(evmSigner.signTransaction).not.toHaveBeenCalled()
  })

  it('still throws already known on a user-paid send', async () => {
    installFetch(async () =>
      rpcResponse({ error: { message: 'nonce too low' } }),
    )
    const dispatcher = new TransactionDispatcher({ evm: { rpcUrls: URLS } })

    await expect(
      dispatcher.send({ chain: 'evm', transaction: TX, signer: evmSigner }),
    ).rejects.toBeInstanceOf(TransactionDispatchError)
  })
})
