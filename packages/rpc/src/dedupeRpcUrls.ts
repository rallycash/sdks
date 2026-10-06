/**
 * Dedupe and drop empty URLs. Order is the caller's order.
 * Hosts pass the strings; this function does not read the environment.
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
