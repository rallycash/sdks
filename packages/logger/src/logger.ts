import { extractErrorDetails } from './errorDetails.js'
import {
  type GrafanaLogTransport,
  type GrafanaTransportOptions,
  getOrCreateGrafanaTransport,
} from './grafana-transport.js'
import {
  type IngestLogTransport,
  type IngestTransportOptions,
  getOrCreateIngestTransport,
} from './ingest-transport.js'
import { LEVEL_TO_NUMBER } from './levels.js'
import type { LoggerContext, LoggerOptions, LoggerType, LogLevel } from './logger.types.js'

type ConsoleMethod = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_TO_CONSOLE: Record<LogLevel, ConsoleMethod> = {
  debug: 'debug',
  ok: 'info',
  info: 'info',
  warn: 'warn',
  highlight: 'info',
  error: 'error',
  critical: 'error',
}

/**
 * Options for constructing a {@link Logger}. With no args the logger writes
 * to the console only. `grafana` ships logs to Grafana Cloud OTLP and needs
 * an access-policy token, so it belongs on a server. `ingest` ships the same
 * records to a host-supplied URL (for example an authenticated API proxy)
 * when the caller must not embed that token. Console output stays on either way.
 */
export interface LoggerConfig extends LoggerOptions {
  service?: string
  grafana?: GrafanaTransportOptions | undefined
  ingest?: IngestTransportOptions | undefined
}

/**
 * Default console-backed logger. Implements {@link LoggerType} so it can be
 * used directly or passed anywhere a `LoggerType` is expected. Consumers that
 * need Datadog/StatsD delivery can provide their own `LoggerType`; packages
 * fall back to a no-arg instance of this class.
 */
export class Logger implements LoggerType {
  level: LogLevel = 'info'
  context: LoggerContext = {}
  private _namespace: string | undefined
  private service = 'rallycash'
  private grafanaTransport: GrafanaLogTransport | undefined
  private grafanaOptions: GrafanaTransportOptions | undefined
  private ingestTransport: IngestLogTransport | undefined
  private ingestOptions: IngestTransportOptions | undefined

  constructor(config: LoggerConfig = {}) {
    if (config.level) this.level = config.level
    if (config.namespace) this._namespace = config.namespace
    if (config.context) this.context = { ...config.context }
    if (config.service) this.service = config.service
    if (config.grafana) {
      this.grafanaOptions = config.grafana
      this.grafanaTransport = getOrCreateGrafanaTransport(config.grafana)
    }
    if (config.ingest) {
      this.ingestOptions = config.ingest
      this.ingestTransport = getOrCreateIngestTransport(config.ingest)
    }
  }

  static create(options?: LoggerConfig): LoggerType {
    return new Logger(options)
  }

  get namespace(): string | undefined {
    return this._namespace
  }

  set namespace(value: string | undefined) {
    this._namespace = value
  }

  config = ({ service }: { service: string }) => {
    this.service = service
  }

  setContext = (context: LoggerContext) => {
    this.context = { ...context }
  }

  setLevel = (level: LogLevel) => {
    this.level = level
  }

  appendContext = (context: LoggerContext) => {
    this.context = { ...this.context, ...context }
  }

  spawn = (options?: LoggerOptions): LoggerType => {
    return new Logger({
      service: this.service,
      level: options?.level ?? this.level,
      namespace: options?.namespace ?? this._namespace,
      context: { ...this.context, ...options?.context },
      grafana: this.grafanaOptions,
      ingest: this.ingestOptions,
    })
  }

  flush = (): Promise<void> =>
    Promise.all([
      this.grafanaTransport?.flush() ?? Promise.resolve(),
      this.ingestTransport?.flush() ?? Promise.resolve(),
    ]).then(() => undefined)

  private shouldLog = (targetLevel: LogLevel): boolean => {
    return LEVEL_TO_NUMBER[this.level] <= LEVEL_TO_NUMBER[targetLevel]
  }

  private formatMessage = (message: string, messageContext?: LoggerContext): string => {
    const startTime = messageContext?.startTime ?? this.context.startTime
    const elapsed = startTime ? Date.now() - new Date(startTime).getTime() : undefined
    const elapsedSuffix = elapsed != null && Number.isFinite(elapsed) ? ` (${elapsed}ms)` : ''
    if (this._namespace) {
      return `[${this._namespace}${elapsedSuffix}] ${message}`
    }
    return elapsedSuffix ? `${elapsedSuffix.trim()} ${message}` : message
  }

  private buildContext = (messageContext?: LoggerContext): LoggerContext => {
    const merged: LoggerContext = { ...this.context, ...messageContext }
    if (this._namespace) merged.namespace = this._namespace
    return merged
  }

  private emit = (level: LogLevel, message: string, messageContext?: LoggerContext) => {
    if (!this.shouldLog(level)) return
    const context = this.buildContext(messageContext)
    const line = this.formatMessage(message, messageContext)
    const method = LEVEL_TO_CONSOLE[level]
    if (Object.keys(context).length > 0) {
      console[method](line, context)
    } else {
      console[method](line)
    }
    this.grafanaTransport?.send(level, line, context)
    this.ingestTransport?.send(level, line, context)
  }

  private emitError = (
    level: 'error' | 'warn' | 'critical',
    error: unknown,
    message?: string,
    messageContext?: LoggerContext
  ) => {
    const { message: errorMessage, stack, name, code, details } = extractErrorDetails(error)
    const targetLevel: LogLevel = level
    this.emit(targetLevel, message || errorMessage, {
      error: errorMessage,
      stack,
      name,
      code,
      ...details,
      ...messageContext,
    })
  }

  debug = (message: string, context?: LoggerContext) => this.emit('debug', message, context)
  ok = (message: string, context?: LoggerContext) => this.emit('ok', message, context)
  info = (message: string, context?: LoggerContext) => this.emit('info', message, context)
  warn = (message: string, context?: LoggerContext) => this.emit('warn', message, context)
  highlight = (message: string, context?: LoggerContext) => this.emit('highlight', message, context)
  error = (message: string, context?: LoggerContext) => this.emit('error', message, context)
  critical = (message: string, context?: LoggerContext) => this.emit('critical', message, context)

  logError = (error: unknown, message?: string, context?: LoggerContext) =>
    this.emitError('error', error, message, context)
  warnError = (error: unknown, message?: string, context?: LoggerContext) =>
    this.emitError('warn', error, message, context)
  logCritical = (error: unknown, message?: string, context?: LoggerContext) =>
    this.emitError('critical', error, message, context)

  // Metric methods are no-ops in the console logger. Host apps that need
  // StatsD/Datadog delivery provide their own LoggerType implementation.
  increment = (_stat: string, _value?: number, _tags?: Record<string, string>) => {}
  gauge = (_stat: string, _value: number, _tags?: Record<string, string>) => {}
  histogram = (_stat: string, _value: number, _tags?: Record<string, string>) => {}
  timing = (_stat: string, _duration: number, _tags?: Record<string, string>) => {}
}

/**
 * Default shared logger instance. Packages that accept an optional `LoggerType`
 * fall back to this when none is provided, so logging always works out of the
 * box (console) without any configuration.
 */
export const logger: LoggerType = new Logger()
