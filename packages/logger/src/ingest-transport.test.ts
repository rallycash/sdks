import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Logger } from './logger.js'
import {
  IngestLogTransport,
  parseIngestLogBatch,
} from './ingest-transport.js'

type FetchInit = { body?: string; headers?: Record<string, string> }

const NOW = 1_720_000_000_000

function record(overrides: Record<string, unknown> = {}) {
  return {
    level: 'info',
    message: 'hello',
    timeUnixMs: NOW,
    context: { screen: 'feed' },
    ...overrides,
  }
}

describe('parseIngestLogBatch', () => {
  it('accepts a batch and drops secret context keys', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const parsed = parseIngestLogBatch({
      logs: [
        record({
          context: {
            screen: 'feed',
            authorization: 'Bearer secret',
            access_token: 'abc',
            password: 'nope',
          },
        }),
      ],
    })
    vi.useRealTimers()
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.logs[0]?.context).toEqual({ screen: 'feed' })
  })

  it('rejects an empty batch and an unknown level', () => {
    expect(parseIngestLogBatch({ logs: [] }).ok).toBe(false)
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const parsed = parseIngestLogBatch({
      logs: [record({ level: 'verbose' })],
    })
    vi.useRealTimers()
    expect(parsed).toEqual({ ok: false, error: 'invalid_level' })
  })
})

describe('IngestLogTransport', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK' })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('POSTs a JSON batch with the injected session header', async () => {
    const transport = new IngestLogTransport({
      url: 'https://api.example.test/logs',
      headers: () => ({ authorization: 'Bearer session' }),
      service: 'cozy-mobile',
      env: 'development',
      product: 'rally',
      minLevel: 'info',
    })
    transport.send('info', 'hello', { screen: 'feed' })
    await transport.flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, FetchInit]
    expect(url).toBe('https://api.example.test/logs')
    expect(init.headers?.authorization).toBe('Bearer session')
    expect(init.headers?.['Content-Type']).toBe('application/json')
    const body = JSON.parse(init.body ?? '{}') as {
      service?: string
      logs: Array<{ message: string; level: string; context: { screen?: string } }>
    }
    expect(body.service).toBe('cozy-mobile')
    expect(body.logs[0]?.message).toBe('hello')
    expect(body.logs[0]?.level).toBe('info')
    expect(body.logs[0]?.context.screen).toBe('feed')
  })

  it('POSTs a JSON batch when the caller has no session', async () => {
    const transport = new IngestLogTransport({
      url: 'https://api.example.test/logs',
      headers: () => ({}),
    })
    transport.send('warn', 'signed out', {})
    await transport.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = fetchMock.mock.calls[0]?.[1] as FetchInit | undefined
    expect(init?.headers?.authorization).toBeUndefined()
    expect(init?.headers?.['Content-Type']).toBe('application/json')
    const body = JSON.parse(init?.body ?? '{}') as {
      logs: Array<{ message: string }>
    }
    expect(body.logs[0]?.message).toBe('signed out')
  })

  it('drops logs below the configured minimum level', async () => {
    const transport = new IngestLogTransport({
      url: 'https://api.example.test/logs',
      headers: { authorization: 'Bearer session' },
      minLevel: 'warn',
    })
    transport.send('info', 'ignored', {})
    await transport.flush()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Logger ingest', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK' }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('forwards emitted logs through the ingest transport', async () => {
    const logger = new Logger({
      ingest: {
        url: 'https://api.example.test/logger-ingest',
        headers: { authorization: 'Bearer session' },
        batchSize: 1,
      },
    })
    logger.warn('from logger', { account_id: 'user-1' })
    await logger.flush()
    const fetchMock = vi.mocked(fetch)
    expect(fetchMock).toHaveBeenCalled()
    const init = fetchMock.mock.calls[0]?.[1] as FetchInit | undefined
    const body = JSON.parse(init?.body ?? '{}') as {
      logs: Array<{ message: string; context: { account_id?: string } }>
    }
    expect(body.logs[0]?.message).toBe('from logger')
    expect(body.logs[0]?.context.account_id).toBe('user-1')
  })
})
