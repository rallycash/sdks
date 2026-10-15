export interface ExtractedErrorDetails {
  message: string
  stack?: string | undefined
  name?: string | undefined
  code?: string | number | undefined
  details?: Record<string, unknown> | undefined
}

/**
 * Normalize any thrown value (Error, string, or arbitrary object) into a flat
 * set of fields safe to spread into a log context. Mirrors the shape the
 * `logError`/`warnError`/`logCritical` helpers rely on.
 */
export function extractErrorDetails(error: unknown): ExtractedErrorDetails {
  if (typeof error === 'string') {
    return { message: error }
  }

  if (error instanceof Error) {
    const maybeWithExtras = error as Error & {
      code?: string | number
      details?: Record<string, unknown>
    }
    return {
      message: error.message,
      stack: error.stack,
      name: error.name,
      code: maybeWithExtras.code,
      details: maybeWithExtras.details,
    }
  }

  if (error && typeof error === 'object') {
    const obj = error as Record<string, unknown>
    return {
      message: typeof obj.message === 'string' ? obj.message : JSON.stringify(error),
      name: typeof obj.name === 'string' ? obj.name : undefined,
      code: typeof obj.code === 'string' || typeof obj.code === 'number' ? obj.code : undefined,
    }
  }

  return { message: String(error) }
}
