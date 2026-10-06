import { beforeEach, describe, expect, it, vi } from 'vitest'

import { withRpcFallback, type RpcProvider } from './withRpcFallback.js'

type StubClient = { call: () => Promise<string> }

function makeCreateClient(handlers: Record<string, () => Promise<string>>) {
  const callCounts: Record<string, number> = {}
  const createClient = (rpcUrl: string, _provider: RpcProvider): StubClient => ({
    call: async () => {
      callCounts[rpcUrl] = (callCounts[rpcUrl] ?? 0) + 1
      const handler = handlers[rpcUrl]
      if (!handler) throw new Error(`Unexpected rpcUrl: ${rpcUrl}`)
      return handler()
    },
  })
  return { createClient, callCounts }
}

const PRIMARY = 'https://primary.example/rpc'
const FALLBACK = 'https://fallback.example/rpc'

describe('withRpcFallback', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('returns primary without touching fallback', async () => {
    const { createClient, callCounts } = makeCreateClient({
      [PRIMARY]: async () => 'ok',
      [FALLBACK]: async () => 'fallback-ok',
    })

    const result = await withRpcFallback((client) => client.call(), {
      rpcUrls: [PRIMARY, FALLBACK],
      createClient,
      operation: 'test.happy',
    })

    expect(result).toBe('ok')
    expect(callCounts[PRIMARY]).toBe(1)
    expect(callCounts[FALLBACK]).toBeUndefined()
  })

  it('falls over to secondary on primary failure', async () => {
    const { createClient, callCounts } = makeCreateClient({
      [PRIMARY]: async () => {
        throw new Error('429 rate limited')
      },
      [FALLBACK]: async () => 'fallback-ok',
    })
    const onSuccess = vi.fn()

    const result = await withRpcFallback((client) => client.call(), {
      rpcUrls: [PRIMARY, FALLBACK],
      createClient,
      operation: 'test.failover',
      onSuccess,
    })

    expect(result).toBe('fallback-ok')
    expect(callCounts[PRIMARY]).toBe(1)
    expect(callCounts[FALLBACK]).toBe(1)
    expect(onSuccess).toHaveBeenCalledWith({
      label: 'rpc1',
      rpcUrl: FALLBACK,
      index: 1,
    })
  })

  it('short-circuits when shouldRetry returns false', async () => {
    const primaryErr = new Error('revert')
    const { createClient, callCounts } = makeCreateClient({
      [PRIMARY]: async () => {
        throw primaryErr
      },
      [FALLBACK]: async () => 'fallback-ok',
    })

    await expect(
      withRpcFallback((client) => client.call(), {
        rpcUrls: [PRIMARY, FALLBACK],
        createClient,
        operation: 'test.short',
        shouldRetry: () => false,
      }),
    ).rejects.toBe(primaryErr)
    expect(callCounts[FALLBACK]).toBeUndefined()
  })

  it('rethrows first error when the ring exhausts', async () => {
    const primaryErr = new Error('primary down')
    const { createClient } = makeCreateClient({
      [PRIMARY]: async () => {
        throw primaryErr
      },
      [FALLBACK]: async () => {
        throw new Error('fallback down')
      },
    })

    await expect(
      withRpcFallback((client) => client.call(), {
        rpcUrls: [PRIMARY, FALLBACK],
        createClient,
        operation: 'test.exhaust',
      }),
    ).rejects.toBe(primaryErr)
  })

  it('dedupes empty and duplicate URLs', async () => {
    const { createClient, callCounts } = makeCreateClient({
      [PRIMARY]: async () => 'ok',
    })

    const result = await withRpcFallback((client) => client.call(), {
      rpcUrls: [PRIMARY, '', PRIMARY, '  '],
      createClient,
      operation: 'test.dedupe',
    })

    expect(result).toBe('ok')
    expect(callCounts[PRIMARY]).toBe(1)
  })

  it('tries URLs in injected list order including QuickNode first', async () => {
    const quiknode = 'https://chaotic-late-leaf.robinhood-testnet.quiknode.pro/abc/'
    const { createClient, callCounts } = makeCreateClient({
      [PRIMARY]: async () => 'ok',
      [quiknode]: async () => 'qn-ok',
    })

    const result = await withRpcFallback((client) => client.call(), {
      rpcUrls: [quiknode, PRIMARY],
      createClient,
      operation: 'test.env-order',
    })

    expect(result).toBe('qn-ok')
    expect(callCounts[quiknode]).toBe(1)
    expect(callCounts[PRIMARY]).toBeUndefined()
  })
})
