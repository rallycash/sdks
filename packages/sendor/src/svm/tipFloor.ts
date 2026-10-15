import { SendorTransportError } from '../errors.js'
import { jsonFetch, type FetchLike } from '../http/jsonFetch.js'
import type { Lamports, TipFloor, TipPercentile } from './landing.js'

const DEFAULT_TTL_MS = 60_000
const DEFAULT_WAIT_MS = 300
const LAMPORTS_PER_SOL = 1_000_000_000

const TIP_FLOOR_FIELDS: Record<TipPercentile, string> = {
  p25: 'landed_tips_25th_percentile',
  p50: 'landed_tips_50th_percentile',
  p75: 'landed_tips_75th_percentile',
  p95: 'landed_tips_95th_percentile',
  p99: 'landed_tips_99th_percentile',
}

export type TipFloorCache = {
  /**
   * Fresh value when cached under ttlMs. Otherwise starts one refresh and waits up to waitMs
   * for it, then falls back to the last good value, then the configured fallback. Never throws.
   */
  read(): Promise<TipFloor>
}

export function createTipFloorCache(input: {
  fetch: FetchLike
  url: string
  percentiles: readonly TipPercentile[]
  fallback: TipFloor
  ttlMs?: number
  waitMs?: number
  now?: () => number
}): TipFloorCache {
  const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS
  const waitMs = input.waitMs ?? DEFAULT_WAIT_MS
  const now = input.now ?? Date.now
  let cached: { floor: TipFloor; at: number } | null = null
  let refreshing: Promise<void> | null = null

  const refresh = (): Promise<void> => {
    refreshing ??= jsonFetch(input.fetch, 'nozomi', input.url)
      .then((body) => parseTipFloor(body, input.percentiles))
      .then(
        (floor) => {
          cached = { floor, at: now() }
        },
        () => undefined,
      )
      .finally(() => {
        refreshing = null
      })
    return refreshing
  }

  return {
    async read() {
      if (cached && now() - cached.at < ttlMs) return cached.floor
      await withinMs(refresh(), waitMs)
      return cached?.floor ?? input.fallback
    },
  }
}

function parseTipFloor(body: unknown, percentiles: readonly TipPercentile[]): TipFloor {
  const first: unknown = Array.isArray(body) ? body[0] : undefined
  if (!first || typeof first !== 'object') {
    throw new SendorTransportError('nozomi', 'tip_floor response is not a non-empty array')
  }
  const row = new Map(Object.entries(first))
  const floor: TipFloor = {}
  for (const percentile of percentiles) {
    const sol = row.get(TIP_FLOOR_FIELDS[percentile])
    if (typeof sol !== 'number' || !Number.isFinite(sol) || sol < 0) {
      throw new SendorTransportError('nozomi', `tip_floor ${percentile} is not a SOL amount`)
    }
    floor[percentile] = BigInt(Math.round(sol * LAMPORTS_PER_SOL)) as Lamports
  }
  return floor
}

async function withinMs(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))])
  } finally {
    clearTimeout(timer)
  }
}
