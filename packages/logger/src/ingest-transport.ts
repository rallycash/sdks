import { LEVEL_TO_NUMBER } from './levels.js'
import type { LogLevel } from './logger.types.js'

/**
 * POSTs batched log records to a host-supplied URL.
 *
 * Mobile apps use this to reach Grafana through an API they already trust.
 * The host injects session headers at flush time. Grafana credentials stay
 * on that API, not in this transport.
 */
export interface IngestTransportOptions {
  /** Absolute URL of the ingest route, e.g. `https://api.example.com/logs`. */
  url: string
  /**
   * Headers for each flush. Return no `authorization` to skip the send
   * (console logging still happens). Called on flush so a fresh session
   * token is used.
   */
  headers?: IngestHeadersProvider | undefined
  /** Included on the batch for collectors that read it. The Rally API ignores it. */
  service?: string | undefined
  env?: string | undefined
  product?: string | undefined
  /** Minimum level to forward. Defaults to `info`. */
  minLevel?: LogLevel | undefined
  /** Flush when the pending batch reaches this size. Defaults to 20. */
  batchSize?: number | undefined
  /** Max time (ms) a log waits before being flushed. Defaults to 5000. */
  flushIntervalMs?: number | undefined
}

export type IngestLogHeaders = Record<string, string>

export type IngestHeadersProvider =
  | IngestLogHeaders
  | (() => IngestLogHeaders | Promise<IngestLogHeaders>)

export type IngestLogRecord = {
  level: LogLevel
  message: string
  timeUnixMs: number
  context: Record<string, unknown>
}

export type IngestLogBatch = {
  service?: string | undefined
  env?: string | undefined
  product?: string | undefined
  logs: IngestLogRecord[]
}

const DEFAULT_MIN_LEVEL: LogLevel = 'info'
const DEFAULT_BATCH_SIZE = 20
const DEFAULT_FLUSH_INTERVAL_MS = 5_000
const MAX_LOGS = 40
const MAX_MESSAGE_LENGTH = 2_000
const MAX_CONTEXT_KEYS = 30
const MAX_CONTEXT_STRING = 1_000
const MAX_KEY_LENGTH = 64
const MIN_TIME_MS = Date.UTC(2020, 0, 1)
const MAX_FUTURE_MS = 24 * 60 * 60 * 1000

const LEVELS: readonly LogLevel[] = [
  'debug',
  'ok',
  'info',
  'warn',
  'highlight',
  'error',
  'critical',
]

const SECRET_KEYS = new Set([
  'accesstoken',
  'apikey',
  'authorization',
  'cookie',
  'password',
  'privyaccesstoken',
  'refreshtoken',
  'secret',
  'token',
])

type TimerHandle = ReturnType<typeof setTimeout>

type ParseFailure = { error: string }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === 'string' && LEVELS.some((level) => level === value)
}

function isSecretKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[_-]/g, '')
  if (SECRET_KEYS.has(normalized)) return true
  return normalized.includes('password') || normalized.includes('secret')
}

function cleanValue(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'string') return value.slice(0, MAX_CONTEXT_STRING)
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (value == null) return undefined
  let encoded: string
  try {
    encoded = JSON.stringify(value)
  } catch {
    return undefined
  }
  if (!encoded) return undefined
  return encoded.length > MAX_CONTEXT_STRING ? encoded.slice(0, MAX_CONTEXT_STRING) : encoded
}

function cleanContext(input: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(input)) return undefined
  const out: Record<string, unknown> = {}
  let count = 0
  for (const [key, value] of Object.entries(input)) {
    if (count >= MAX_CONTEXT_KEYS) break
    if (!key || key.length > MAX_KEY_LENGTH) continue
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (isSecretKey(key)) continue
    const cleaned = cleanValue(value)
    if (cleaned === undefined) continue
    out[key] = cleaned
    count += 1
  }
  return out
}

function parseRecord(value: unknown): IngestLogRecord | ParseFailure {
  if (!isPlainObject(value)) return { error: 'invalid_log' }
  if (!isLogLevel(value.level)) return { error: 'invalid_level' }
  if (typeof value.message !== 'string') return { error: 'invalid_message' }
  const message = value.message.trim()
  if (!message) return { error: 'invalid_message' }
  if (typeof value.timeUnixMs !== 'number' || !Number.isFinite(value.timeUnixMs)) {
    return { error: 'invalid_time' }
  }
  const timeUnixMs = Math.trunc(value.timeUnixMs)
  if (timeUnixMs < MIN_TIME_MS || timeUnixMs > Date.now() + MAX_FUTURE_MS) {
    return { error: 'invalid_time' }
  }
  if (value.context !== undefined && !isPlainObject(value.context)) {
    return { error: 'invalid_context' }
  }
  const context = cleanContext(value.context ?? {})
  if (!context) return { error: 'invalid_context' }
  return {
    level: value.level,
    message: message.slice(0, MAX_MESSAGE_LENGTH),
    timeUnixMs,
    context,
  }
}

/**
 * Validate a JSON body before it is forwarded to Grafana.
 * Drops secret-looking context keys and caps batch size.
 */
export function parseIngestLogBatch(
  body: unknown,
): { ok: true; logs: IngestLogRecord[] } | { ok: false; error: string } {
  if (!isPlainObject(body) || !Array.isArray(body.logs)) {
    return { ok: false, error: 'invalid_body' }
  }
  if (body.logs.length === 0 || body.logs.length > MAX_LOGS) {
    return { ok: false, error: 'invalid_body' }
  }
  const logs: IngestLogRecord[] = []
  for (const entry of body.logs) {
    const parsed = parseRecord(entry)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    logs.push(parsed)
  }
  return { ok: true, logs }
}

function normalizeIngestUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('Ingest URL is required when ingest logs are enabled')
  }
  return trimmed
}

async function resolveHeaders(
  provider: IngestHeadersProvider | undefined,
): Promise<IngestLogHeaders> {
  if (!provider) return {}
  if (typeof provider === 'function') return provider()
  return provider
}

function hasAuthorization(headers: IngestLogHeaders): boolean {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'authorization' && value.trim()) return true
  }
  return false
}

function unrefTimer(timer: TimerHandle): void {
  if (typeof timer !== 'object' || timer === null) return
  if (!('unref' in timer)) return
  const unref = timer.unref
  if (typeof unref !== 'function') return
  unref.call(timer)
}

/**
 * Batching transport that POSTs JSON logs to an injected URL.
 * Failures are swallowed so logging never throws into application code.
 * Records are dropped when the host has no session yet, instead of being
 * held until a later user signs in.
 */
export class IngestLogTransport {
  private readonly url: string
  private readonly headers: IngestHeadersProvider | undefined
  private readonly service: string | undefined
  private readonly env: string | undefined
  private readonly product: string | undefined
  private readonly minLevelValue: number
  private readonly batchSize: number
  private readonly flushIntervalMs: number

  private batch: IngestLogRecord[] = []
  private flushTimer: TimerHandle | undefined
  private lastErrorStatus: number | undefined

  constructor(options: IngestTransportOptions) {
    this.url = normalizeIngestUrl(options.url)
    this.headers = options.headers
    this.service = options.service
    this.env = options.env
    this.product = options.product
    this.minLevelValue = LEVEL_TO_NUMBER[options.minLevel ?? DEFAULT_MIN_LEVEL]
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS
  }

  send(level: LogLevel, message: string, context: Record<string, unknown>): void {
    if (LEVEL_TO_NUMBER[level] < this.minLevelValue) return
    const parsed = parseRecord({
      level,
      message,
      timeUnixMs: Date.now(),
      context,
    })
    if ('error' in parsed) return
    this.batch.push(parsed)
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

    let headers: IngestLogHeaders
    try {
      headers = await resolveHeaders(this.headers)
    } catch (error) {
      console.error('[IngestLogTransport] Failed to resolve headers:', error)
      return
    }
    if (!hasAuthorization(headers)) return

    const body: IngestLogBatch = { logs: logsToSend }
    if (this.service) body.service = this.service
    if (this.env) body.env = this.env
    if (this.product) body.product = this.product

    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        if (this.lastErrorStatus !== response.status) {
          this.lastErrorStatus = response.status
          console.error(
            `[IngestLogTransport] Failed to send logs: ${response.status} ${response.statusText}`,
          )
        }
        return
      }
      this.lastErrorStatus = undefined
    } catch (error) {
      console.error('[IngestLogTransport] Error sending logs:', error)
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      void this.flush()
    }, this.flushIntervalMs)
    unrefTimer(this.flushTimer)
  }

  private clearTimer(): void {
    if (!this.flushTimer) return
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
  }
}

const transports = new Map<string, IngestLogTransport>()

export function getOrCreateIngestTransport(options: IngestTransportOptions): IngestLogTransport {
  const key = [
    options.url,
    options.service ?? '',
    options.env ?? '',
    options.product ?? '',
    options.minLevel ?? DEFAULT_MIN_LEVEL,
    options.batchSize ?? DEFAULT_BATCH_SIZE,
    options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS,
  ].join('|')
  let transport = transports.get(key)
  if (!transport) {
    transport = new IngestLogTransport(options)
    transports.set(key, transport)
  }
  return transport
}
