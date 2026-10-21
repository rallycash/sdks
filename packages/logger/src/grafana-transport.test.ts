import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GrafanaLogTransport,
  normalizeGrafanaOtlpUrl,
} from './grafana-transport.js'

type FetchInit = { body?: string; headers?: Record<string, string> }

function createTransport(overrides: Record<string, unknown> = {}) {
  return new GrafanaLogTransport({
    otlpUrl: 'https://otlp-gateway-prod-us-east-0.grafana.net/otlp',
    instanceId: '12345',
    token: 'glc_test',
    service: 'rally-api',
    env: 'prod',
    product: 'rally',
    minLevel: 'info',
    ...overrides,
  })
}

describe('normalizeGrafanaOtlpUrl', () => {
  it('strips trailing slashes and /v1/logs', () => {
    expect(
      normalizeGrafanaOtlpUrl(
        'https://otlp-gateway-prod-us-east-0.grafana.net/otlp/v1/logs/',
      ),
    ).toBe('https://otlp-gateway-prod-us-east-0.grafana.net/otlp')
  })

  it('rejects an empty URL', () => {
    expect(() => normalizeGrafanaOtlpUrl('   ')).toThrow(/GRAFANA_OTLP_URL/)
  })
})

describe('GrafanaLogTransport', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK' })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('POSTs OTLP JSON logs with basic auth', async () => {
    const transport = createTransport()
    transport.send('info', 'hello', { user_id: '1' })
    await transport.flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, FetchInit]
    expect(url).toBe(
      'https://otlp-gateway-prod-us-east-0.grafana.net/otlp/v1/logs',
    )
    expect(init.headers?.Authorization).toBe(
      `Basic ${Buffer.from('12345:glc_test').toString('base64')}`,
    )
    expect(init.headers?.['Content-Type']).toBe('application/json')

    const body = JSON.parse(init.body ?? '{}') as {
      resourceLogs: Array<{
        resource: { attributes: Array<{ key: string; value: { stringValue?: string } }> }
        scopeLogs: Array<{ logRecords: Array<Record<string, unknown>> }>
      }>
    }
    const resource = body.resourceLogs[0]?.resource.attributes ?? []
    expect(resource).toEqual(
      expect.arrayContaining([
        { key: 'service.name', value: { stringValue: 'rally-api' } },
        { key: 'deployment.environment', value: { stringValue: 'prod' } },
        { key: 'product', value: { stringValue: 'rally' } },
      ]),
    )
    const record = body.resourceLogs[0]?.scopeLogs[0]?.logRecords[0]
    if (!record) throw new Error('expected a log record')
    expect(record.body).toEqual({ stringValue: 'hello' })
    expect(record.severityNumber).toBe(9)
    expect(record.severityText).toBe('INFO')
    const attrs = record.attributes as Array<{
      key: string
      value: { stringValue?: string }
    }>
    expect(attrs).toEqual(
      expect.arrayContaining([
        { key: 'level', value: { stringValue: 'info' } },
        { key: 'user_id', value: { stringValue: '1' } },
      ]),
    )
  })

  it('remaps reserved context keys onto ctx_*', async () => {
    const transport = createTransport()
    transport.send('info', 'real message', {
      status: 'claimed',
      service: 'other',
    })
    await transport.flush()

    const [, init] = fetchMock.mock.calls[0] as [string, FetchInit]
    const body = JSON.parse(init.body ?? '{}') as {
      resourceLogs: Array<{
        scopeLogs: Array<{
          logRecords: Array<{
            attributes: Array<{ key: string; value: { stringValue?: string } }>
          }>
        }>
      }>
    }
    const attrs = body.resourceLogs[0]?.scopeLogs[0]?.logRecords[0]?.attributes ?? []
    const keys = attrs.map((attr) => attr.key)
    expect(keys).toContain('ctx_status')
    expect(keys).toContain('ctx_service')
    expect(keys).not.toContain('status')
    expect(keys).not.toContain('service')
  })

  it('drops logs below the configured minimum level', async () => {
    const transport = createTransport({ minLevel: 'warn' })
    transport.send('info', 'ignored', {})
    await transport.flush()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps critical to OTLP FATAL', async () => {
    const transport = createTransport({ minLevel: 'debug' })
    transport.send('critical', 'boom', {})
    await transport.flush()
    const [, init] = fetchMock.mock.calls[0] as [string, FetchInit]
    const body = JSON.parse(init.body ?? '{}') as {
      resourceLogs: Array<{
        scopeLogs: Array<{
          logRecords: Array<{ severityNumber: number; severityText: string }>
        }>
      }>
    }
    const record = body.resourceLogs[0]?.scopeLogs[0]?.logRecords[0]
    expect(record?.severityNumber).toBe(21)
    expect(record?.severityText).toBe('FATAL')
  })

  it('flushes automatically once the batch size is reached', async () => {
    const transport = createTransport({ batchSize: 2 })
    transport.send('info', 'one', {})
    expect(fetchMock).not.toHaveBeenCalled()
    transport.send('info', 'two', {})
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps a caller-supplied timestamp', async () => {
    const transport = createTransport()
    const timeUnixMs = 1_700_000_000_000
    transport.send('info', 'hello', {}, timeUnixMs)
    await transport.flush()
    const [, init] = fetchMock.mock.calls[0] as [string, FetchInit]
    const body = JSON.parse(init.body ?? '{}') as {
      resourceLogs: Array<{
        scopeLogs: Array<{
          logRecords: Array<{ timeUnixNano: string }>
        }>
      }>
    }
    expect(body.resourceLogs[0]?.scopeLogs[0]?.logRecords[0]?.timeUnixNano).toBe(
      `${BigInt(timeUnixMs) * 1_000_000n}`,
    )
  })

  it('does not POST when the batch is empty', async () => {
    const transport = createTransport()
    await transport.flush()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
