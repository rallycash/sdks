import { LEVEL_TO_NUMBER, LEVEL_TO_OTLP_SEVERITY } from './levels.js'
import type { LogLevel } from './logger.types.js'
import { sanitizeLoggerContext } from './reservedContext.js'

/**
 * Configuration for shipping logs to Grafana Cloud via OTLP HTTP.
 *
 * Host apps inject these from environment variables. When no `grafana` config
 * is passed to a {@link Logger}, Grafana delivery is skipped.
 */
export interface GrafanaTransportOptions {
  /**
   * Grafana Cloud OTLP base URL, e.g.
   * `https://otlp-gateway-prod-us-east-0.grafana.net/otlp`.
   * A trailing `/v1/logs` is stripped if present.
   */
  otlpUrl: string
  /** Grafana Cloud instance / user ID (basic-auth username). */
  instanceId: string
  /** Access Policy token with `logs:write` (basic-auth password). */
  token: string
  /** OTLP `service.name`. */
  service: string
  /** `deployment.environment` (e.g. `prod`, `staging`, `dev`). */
  env: string
  /** Low-cardinality product label (`chance` / `rally` / `wallet` / `gacha`). */
  product?: string | undefined
  /** Minimum level to forward. Defaults to `info`. */
  minLevel?: LogLevel | undefined
  /** Flush when the pending batch reaches this size. Defaults to 100. */
  batchSize?: number | undefined
  /** Max time (ms) a log waits before being flushed. Defaults to 1000. */
  flushIntervalMs?: number | undefined
}

const DEFAULT_MIN_LEVEL: LogLevel = 'info'
const DEFAULT_BATCH_SIZE = 100
const DEFAULT_FLUSH_INTERVAL_MS = 1000
const DEFAULT_PRODUCT = 'rally'

type TimerHandle = ReturnType<typeof setTimeout>

type OtlpAnyValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean }

type OtlpKeyValue = { key: string; value: OtlpAnyValue }

type PendingLog = {
  timeUnixNano: string
  severityNumber: number
  severityText: string
  body: { stringValue: string }
  attributes: OtlpKeyValue[]
}

/**
 * Strip a trailing `/v1/logs` so apps can paste either the OTLP base or the
 * full logs path. Does not invent `/otlp` if the caller omitted it.
 */
export function normalizeGrafanaOtlpUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) {
    throw new Error('GRAFANA_OTLP_URL is required when Grafana logs are enabled')
  }
  return trimmed.replace(/\/v1\/logs$/i, '')
}

function toOtlpValue(value: unknown): OtlpAnyValue {
  if (typeof value === 'boolean') return { boolValue: value }
  if (typeof value === 'bigint') return { intValue: value.toString() }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value }
  }
  if (typeof value === 'string') return { stringValue: value }
  if (value == null) return { stringValue: '' }
  try {
    return { stringValue: JSON.stringify(value) }
  } catch {
    return { stringValue: String(value) }
  }
}

function attributesFromContext(context: Record<string, unknown>): OtlpKeyValue[] {
  return Object.entries(sanitizeLoggerContext(context)).map(([key, value]) => ({
    key,
    value: toOtlpValue(value),
  }))
}

/**
 * Batching transport that POSTs OTLP JSON logs to Grafana Cloud.
 * Failures are swallowed so logging never throws into application code.
 */
export class GrafanaLogTransport {
  private readonly url: string
  private readonly authorization: string
  private readonly service: string
  private readonly env: string
  private readonly product: string
  private readonly minLevelvalue: number
  private readonly batchSize: number
  private readonly flushIntervalMs: number

  private batch: PendingLog[] = []
  private flushTimer: TimerHandle | undefined

  constructor(options: GrafanaTransportOptions) {
    this.url = `${normalizeGrafanaOtlpUrl(options.otlpUrl)}/v1/logs`
    this.authorization = `Basic ${Buffer.from(`${options.instanceId}:${options.token}`).toString('base64')}`
    this.service = options.service
    this.env = options.env
    this.product = options.product ?? DEFAULT_PRODUCT
    this.minLevelvalue = LEVEL_TO_NUMBER[options.minLevel ?? DEFAULT_MIN_LEVEL]
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS
  }

  send(level: LogLevel, message: string, context: Record<string, unknown>): void {
    if (LEVEL_TO_NUMBER[level] < this.minLevelvalue) return

    const severity = LEVEL_TO_OTLP_SEVERITY[level]
    this.batch.push({
      timeUnixNano: `${BigInt(Date.now()) * 1_000_000n}`,
      severityNumber: severity.number,
      severityText: severity.text,
      body: { stringValue: message },
      attributes: [
        { key: 'level', value: { stringValue: level } },
        ...attributesFromContext(context),
      ],
    })

    if (this.batch.length >= this.batchSize) {
      void this.flush()
      return
    }
    this.scheduleFlush()
  }

  async flush(): Promise<void> {
    this.clearTimer()
    if (this.batch.length === 0) return

    const logsToSend = this.batch
    this.batch = []

    const body = {
      resourceLogs: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: this.service } },
              { key: 'deployment.environment', value: { stringValue: this.env } },
              { key: 'product', value: { stringValue: this.product } },
            ],
          },
          scopeLogs: [
            {
              scope: { name: '@rallycash/logger' },
              logRecords: logsToSend,
            },
          ],
        },
      ],
    }

    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: this.authorization,
        },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        console.error(
          `[GrafanaLogTransport] Failed to send logs: ${response.status} ${response.statusText}`,
        )
      }
    } catch (error) {
      console.error('[GrafanaLogTransport] Error sending logs:', error)
    }
  }

  async close(): Promise<void> {
    await this.flush()
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      void this.flush()
    }, this.flushIntervalMs)
    this.flushTimer.unref?.()
  }

  private clearTimer(): void {
    if (!this.flushTimer) return
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
  }
}

const transports = new Map<string, GrafanaLogTransport>()

export function getOrCreateGrafanaTransport(options: GrafanaTransportOptions): GrafanaLogTransport {
  const key = [
    options.otlpUrl,
    options.instanceId,
    options.token,
    options.service,
    options.env,
    options.product ?? DEFAULT_PRODUCT,
    options.minLevel ?? DEFAULT_MIN_LEVEL,
    options.batchSize ?? DEFAULT_BATCH_SIZE,
  ].join('|')
  let transport = transports.get(key)
  if (!transport) {
    transport = new GrafanaLogTransport(options)
    transports.set(key, transport)
  }
  return transport
}

/** Flushes every active Grafana transport - call on graceful shutdown. */
export async function flushAllGrafanaTransports(): Promise<void> {
  await Promise.all([...transports.values()].map((transport) => transport.close()))
}
