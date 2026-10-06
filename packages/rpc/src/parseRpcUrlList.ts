import { dedupeRpcUrls } from './dedupeRpcUrls.js'

/**
 * Dedupe and drop empties. Order is exactly the caller / comma-list order.
 * Do not rank hosts or park providers - `*_RPC_URLS` order is the priority.
 */
export function normalizeRpcUrlRing(
  ...urls: Array<string | null | undefined>
): string[] {
  return dedupeRpcUrls(...urls)
}

/**
 * Parse a comma-separated RPC URL list (Infisical-friendly).
 * Whitespace around commas is ignored; empties dropped. Order is preserved.
 */
export function parseRpcUrlList(raw: string | null | undefined): string[] {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return []
  return normalizeRpcUrlRing(...trimmed.split(',').map((part) => part.trim()))
}

/**
 * Resolve ordered RPC URLs from the list env + optional legacy single URL.
 *
 * - Prefer `listRaw` (`*_RPC_URLS`) order when non-empty.
 * - If `legacySingleRaw` (`*_RPC_URL`) is set and not already in the list,
 *   append it (never prepend) so a stale singular public URL cannot steal
 *   priority from an intentional `*_RPC_URLS` list.
 * - If the list is empty, use the legacy single alone.
 */
export function resolveRpcUrlList(opts: {
  listRaw?: string | null
  legacySingleRaw?: string | null
  /** Extra URLs appended (e.g. hardcoded public Robinhood). */
  extras?: Array<string | null | undefined>
}): string[] {
  const fromList = parseRpcUrlList(opts.listRaw)
  const legacy = (opts.legacySingleRaw ?? '').trim()
  const extras = opts.extras ?? []

  if (fromList.length > 0) {
    if (legacy && !fromList.includes(legacy)) {
      return normalizeRpcUrlRing(...fromList, legacy, ...extras)
    }
    return normalizeRpcUrlRing(...fromList, ...extras)
  }

  if (legacy) {
    return normalizeRpcUrlRing(legacy, ...extras)
  }

  return normalizeRpcUrlRing(...extras)
}
