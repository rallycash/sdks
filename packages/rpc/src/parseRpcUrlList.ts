import { dedupeRpcUrls } from './dedupeRpcUrls.js'

/**
 * Dedupe and drop empties. Order is the caller's order.
 * Do not rank hosts - the caller decides priority.
 */
export function normalizeRpcUrlRing(
  ...urls: Array<string | null | undefined>
): string[] {
  return dedupeRpcUrls(...urls)
}

/**
 * Parse a comma-separated RPC URL list.
 * Whitespace around commas is ignored; empties are dropped. Order is preserved.
 * The host passes the string. This function does not read the environment.
 */
export function parseRpcUrlList(raw: string | null | undefined): string[] {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return []
  return normalizeRpcUrlRing(...trimmed.split(',').map((part) => part.trim()))
}

/**
 * Combine a comma-separated URL list with an optional single URL.
 *
 * Hosts pass the strings. This function does not read the environment.
 *
 * - Prefer `listRaw` order when it is non-empty.
 * - Append `legacySingleRaw` after the list. Dedupe keeps the earlier copy,
 *   so the single URL cannot move ahead of the list.
 * - When the list is empty, the single URL is the ring.
 * - `extras` are appended after that.
 */
export function resolveRpcUrlList(opts: {
  listRaw?: string | null
  legacySingleRaw?: string | null
  /** Extra URLs appended after the list and single URL. */
  extras?: Array<string | null | undefined>
}): string[] {
  const fromList = parseRpcUrlList(opts.listRaw)
  const legacy = (opts.legacySingleRaw ?? '').trim()
  const extras = opts.extras ?? []

  if (fromList.length > 0) {
    return normalizeRpcUrlRing(...fromList, legacy, ...extras)
  }

  if (legacy) {
    return normalizeRpcUrlRing(legacy, ...extras)
  }

  return normalizeRpcUrlRing(...extras)
}
