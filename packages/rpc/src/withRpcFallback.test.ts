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

  it('logs the provider label and index without the rpc url', async () => {
    const secretUrl = 'https://rpc.example/secret-token'
    const warn = vi.fn()
    const { createClient } = makeCreateClient({
      [secretUrl]: async () => {
        throw new Error('429 rate limited')
      },
      [FALLBACK]: async () => 'ok',
    })

    await withRpcFallback((client) => client.call(), {
      rpcUrls: [secretUrl, FALLBACK],
      createClient,
      operation: 'test.redact',
      logger: { warn },
    })

    expect(warn.mock.calls[0]?.[1]).toMatchObject({
      rpc_label: 'primary',
      rpc_index: 0,
      attempt: 1,
    })
    for (const call of warn.mock.calls) {
      expect(JSON.stringify(call)).not.toContain('secret-token')
      expect(JSON.stringify(call)).not.toContain(secretUrl)
    }
  })

  it('race reports onSuccess only for the winner and aborts losers', async () => {
    let releaseFallback: () => void = () => {}
    const fallbackHold = new Promise<void>((resolve) => {
      releaseFallback = resolve
    })
    let primarySignal: AbortSignal | undefined
    let fallbackSignal: AbortSignal | undefined
    const onSuccess = vi.fn()

    const result = await withRpcFallback(
      (client) => client.call(),
      {
        rpcUrls: [PRIMARY, FALLBACK],
        mode: 'race',
        operation: 'test.race',
        onSuccess,
        createClient: (rpcUrl, provider) => {
          if (rpcUrl === PRIMARY) primarySignal = provider.signal
          if (rpcUrl === FALLBACK) fallbackSignal = provider.signal
          return {
            call: async () => {
              if (rpcUrl === FALLBACK) {
                await fallbackHold
                if (provider.signal?.aborted) throw new Error('aborted')
                return 'fallback-ok'
              }
              return 'primary-ok'
            },
          }
        },
      },
    )

    expect(result).toBe('primary-ok')
    expect(primarySignal?.aborted).toBe(false)
    expect(fallbackSignal?.aborted).toBe(true)
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'primary', rpcUrl: PRIMARY, index: 0 }),
    )

    releaseFallback()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onSuccess).toHaveBeenCalledTimes(1)
  })
})
