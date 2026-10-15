/**
 * Reserved log attribute names. A context key with the same name would
 * overwrite severity (`status`) or the service/host fields.
 */
export const RESERVED_LOG_KEYS = [
  'date',
  'ddsource',
  'ddtags',
  'host',
  'hostname',
  'message',
  'service',
  'source',
  'status',
  'timestamp',
] as const

export type ReservedLogKey = (typeof RESERVED_LOG_KEYS)[number]

const RESERVED = new Set<string>(RESERVED_LOG_KEYS)

/**
 * Move reserved keys onto `ctx_*` so the transport can set its own
 * `status` / `service` / `message` after this object is spread.
 */
export function sanitizeLoggerContext(
  context: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(context)) {
    if (RESERVED.has(key)) {
      out[`ctx_${key}`] = value
      continue
    }
    out[key] = value
  }
  return out
}
