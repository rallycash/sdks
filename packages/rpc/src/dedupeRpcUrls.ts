/**
 * Normalize a primary + optional fallback list into unique non-empty URLs
 * (order preserved). Apps inject env values - packages never read process.env.
 */
export function dedupeRpcUrls(
  ...urls: Array<string | null | undefined>
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of urls) {
    const trimmed = (raw ?? '').trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}
