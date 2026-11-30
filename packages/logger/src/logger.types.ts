export type LoggerContext = Record<string, unknown> & { startTime?: string }

export type LogLevel = 'debug' | 'ok' | 'info' | 'warn' | 'error' | 'highlight' | 'critical'

export interface LoggerOptions {
  context?: LoggerContext | undefined
  level?: LogLevel | undefined
  namespace?: string | undefined
}

/**
 * Structured logger contract. Implementations may ship logs to console (see the
 * default {@link Logger}), Grafana Cloud, or a host ingest URL. Callers only
 * depend on this interface so any package can accept the logger the host provides.
 */
export interface LoggerType {
  level: LogLevel
  namespace: string | undefined
  context: LoggerContext
  config: (opts: { service: string }) => void
  setContext: (context: LoggerContext) => void
  setLevel: (level: LogLevel) => void
  appendContext: (context: LoggerContext) => void
  spawn: (options?: LoggerOptions) => LoggerType
  error: (message: string, context?: LoggerContext) => void
  critical: (message: string, context?: LoggerContext) => void
  logCritical: (error: unknown, message?: string, context?: LoggerContext) => void
  logError: (error: unknown, message?: string, context?: LoggerContext) => void
  ok: (message: string, context?: LoggerContext) => void
  info: (message: string, context?: LoggerContext) => void
  warn: (message: string, context?: LoggerContext) => void
  warnError: (error: unknown, message?: string, context?: LoggerContext) => void
  debug: (message: string, context?: LoggerContext) => void
  highlight: (message: string, context?: LoggerContext) => void
  increment: (stat: string, value?: number, tags?: Record<string, string>) => void
  gauge: (stat: string, value: number, tags?: Record<string, string>) => void
  histogram: (stat: string, value: number, tags?: Record<string, string>) => void
  timing: (stat: string, duration: number, tags?: Record<string, string>) => void
  /** Flushes any buffered transport output (e.g. Grafana OTLP). Optional no-op. */
  flush?: () => Promise<void>
}
