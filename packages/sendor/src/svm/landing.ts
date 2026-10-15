import { SendorTransportError } from '../errors.js'
import type { LandingTargetId, MevMode, Quote, SendOrder, UsdCents } from '../types.js'
import { SOLANA_CHAIN_ID } from './solanaChainId.js'

export type Lamports = bigint & { readonly __brand: 'Lamports' }
export type MicroLamportsPerCu = bigint & { readonly __brand: 'MicroLamportsPerCu' }
export type TemporalKey = string & { readonly __brand: 'TemporalKey' }

export type TipPercentile = 'p25' | 'p50' | 'p75' | 'p95' | 'p99'

export type TipBracket =
  | { maxCents: bigint; tip: 'none' }
  | {
      maxCents: bigint | null
      tip: { percentile: TipPercentile; capLamports: bigint }
    }

export type LandingRegion = { id: string; url: string }

export type PublicRpcMode = 'fast' | 'always' | 'never'

export const DEFAULT_MIN_TIP_LAMPORTS = 1_000_000n
export const DEFAULT_TIP_FLOOR_URL = 'https://api.nozomi.temporal.xyz/tip_floor'
export const DEFAULT_AUTO_REDUCED_ABOVE_CENTS_AT_RISK = 300n

export const DEFAULT_TEMPORAL_REGIONS: readonly LandingRegion[] = [
  { id: 'ewr1', url: 'https://ewr1.secure.nozomi.temporal.xyz/' },
  { id: 'pit1', url: 'https://pit1.secure.nozomi.temporal.xyz/' },
]

export const DEFAULT_TIP_ACCOUNTS: readonly string[] = [
  'TEMPaMeCRFAS9EKF53Jd6KpHxgL47uWLcpFArU1Fanq',
  'noz3jAjPiHuBPqiSPkkugaJDkJscPuRhYnSpbi8UvC4',
  'noz3str9KXfpKknefHji8L1mPgimezaiUyCHYMDv1GE',
  'noz6uoYCDijhu1V7cutCpwxNiSovEwLdRHPwmgCGDNo',
  'noz9EPNcT7WH6Sou3sr3GGjHQYVkN3DNirpbvDkv9YJ',
  'nozc5yT15LazbLTFVZzoNZCwjh3yUtW86LoUyqsBu4L',
  'nozFrhfnNGoyqwVuwPAW4aaGqempx4PU6g6D9CJMv7Z',
  'nozievPk7HyK1Rqy1MPJwVQ7qQg2QoJGyP71oeDwbsu',
  'noznbgwYnBLDHu8wcQVCEw6kDrXkPdKkydGJGNXGvL7',
  'nozNVWs5N8mgzuD3qigrCG2UoKxZttxzZ85pvAQVrbP',
  'nozpEGbwx4BcGp6pvEdAh1JoC2CQGZdU6HbNP1v2p6P',
  'nozrhjhkCr3zXT3BiT4WCodYCUFeQvcdUkM7MqhKqge',
  'nozrwQtWhEdrA6W8dkbt9gnUaMs52PdAv5byipnadq3',
  'nozUacTVWub3cL4mJmGCYjKZTnE9RbdY5AP46iQgbPJ',
  'nozWCyTPppJjRuw2fpzDhhWbW355fzosWSzrrMYB1Qk',
  'nozWNju6dY353eMkMqURqwQEoM3SFgEKC6psLCSfUne',
  'nozxNBgWohjR75vdspfxR5H9ceC7XXH99xpxhVGt3Bb',
]

export const DEFAULT_TIP_BRACKETS: readonly TipBracket[] = [
  { maxCents: 200n, tip: 'none' },
  { maxCents: 1_000n, tip: { percentile: 'p75', capLamports: 5_000_000n } },
  { maxCents: 10_000n, tip: { percentile: 'p75', capLamports: 40_000_000n } },
  { maxCents: 100_000n, tip: { percentile: 'p75', capLamports: 80_000_000n } },
  { maxCents: 1_000_000n, tip: { percentile: 'p75', capLamports: 120_000_000n } },
  { maxCents: null, tip: { percentile: 'p95', capLamports: 200_000_000n } },
]

export const DEFAULT_TIP_FLOOR_FALLBACK: Partial<Record<TipPercentile, bigint>> = {
  p75: 10_000_000n,
  p95: 30_000_000n,
}

export const DEFAULT_STABLECOIN_MINTS: readonly string[] = [
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYb',
]

export type TipFloor = Partial<Record<TipPercentile, Lamports>>

export type LandingPolicy = {
  minTipLamports: Lamports
  unknownValueTipLamports: Lamports
  autoReducedAboveCentsAtRisk: bigint
  brackets: readonly TipBracket[]
  stablecoinMints: ReadonlySet<string>
  regions: readonly LandingRegion[]
  lowLatencyKey: TemporalKey | null
  antiMevKey: TemporalKey | null
  publicRpc: PublicRpcMode
}

/** Decided before signing. A null tip means the policy chose not to tip. */
export type LandingIntent = { mev: MevMode; tip: Lamports } | { mev: 'fast'; tip: null }

/** Which providers hear the signature. Protected without a tip cannot be built. */
export type LandingPlan =
  | { lane: 'rpc'; mev: 'fast'; tip: null }
  | { lane: 'temporal-fast'; mev: 'fast'; tip: Lamports }
  | { lane: 'temporal-protected'; mev: 'reduced' | 'secure'; tip: Lamports }

export type LandingTarget = { id: LandingTargetId; url: string }

export function decideLanding(input: {
  order: SendOrder
  floor: TipFloor
  policy: LandingPolicy
}): LandingIntent {
  const { policy } = input
  const requested = input.order.landing.mev
  const cents =
    input.order.landing.orderValueUsdCents ??
    stablecoinLegCents(input.order.quote, policy.stablecoinMints)
  if (cents === null) return { mev: requested ?? 'fast', tip: policy.unknownValueTipLamports }

  const bracket = policy.brackets.find(
    (row) => row.maxCents === null || cents <= row.maxCents,
  )?.tip
  if (!bracket) {
    throw new SendorTransportError('svm', 'landing tip brackets do not cover the order value')
  }
  if (bracket === 'none') {
    if (requested === 'reduced' || requested === 'secure') {
      return { mev: requested, tip: policy.minTipLamports }
    }
    return { mev: 'fast', tip: null }
  }
  const quoted = input.floor[bracket.percentile]
  if (quoted === undefined) {
    throw new SendorTransportError('svm', `tip floor is missing ${bracket.percentile}`)
  }
  const capped = quoted < bracket.capLamports ? quoted : (bracket.capLamports as Lamports)
  const tip = (capped > policy.minTipLamports ? capped : policy.minTipLamports) as Lamports
  return {
    mev: requested ?? autoMev(cents, slippageBps(input.order.quote), policy),
    tip,
  }
}

/** Re-derived from the signed tip so a signer that rewrote the message cannot desync the route. */
export function planLanding(input: { mev: MevMode; signedTip: Lamports | null }): LandingPlan {
  const { mev, signedTip } = input
  if (mev === 'fast') {
    return signedTip === null
      ? { lane: 'rpc', mev, tip: null }
      : { lane: 'temporal-fast', mev, tip: signedTip }
  }
  if (signedTip === null) {
    throw new SendorTransportError('svm', `${mev} send has no landing tip`)
  }
  return { lane: 'temporal-protected', mev, tip: signedTip }
}

export function rpcTargets(rpcUrls: readonly string[]): LandingTarget[] {
  return rpcUrls.map((url, index) => ({ id: `rpc:${index}`, url }))
}

export function targetsFor(
  plan: LandingPlan,
  policy: LandingPolicy,
  rpcUrls: readonly string[],
): LandingTarget[] {
  const key =
    plan.lane === 'temporal-fast'
      ? policy.lowLatencyKey
      : plan.lane === 'temporal-protected'
        ? policy.antiMevKey
        : null
  const regionTargets: LandingTarget[] = key
    ? policy.regions.map((region) => ({
        id: `temporal:${region.id}`,
        url: withApiKey(region.url, key),
      }))
    : []
  const includeRpc =
    plan.lane === 'rpc' ||
    policy.publicRpc === 'always' ||
    (policy.publicRpc === 'fast' && plan.lane === 'temporal-fast')
  const targets = includeRpc ? [...regionTargets, ...rpcTargets(rpcUrls)] : regionTargets
  if (targets.length === 0) {
    throw new SendorTransportError('svm', 'landing has no send targets for this route')
  }
  return targets
}

function withApiKey(url: string, key: string): string {
  const joiner = url.includes('?') ? '&' : '?'
  return `${url}${joiner}c=${encodeURIComponent(key)}`
}

function stablecoinLegCents(quote: Quote, mints: ReadonlySet<string>): UsdCents | null {
  const leg = [
    { token: quote.tokenIn, amount: quote.amountIn },
    { token: quote.tokenOut, amount: quote.expectedAmountOut },
  ].find(({ token }) => token.chainId === SOLANA_CHAIN_ID && mints.has(token.address))
  if (!leg) return null
  return ((leg.amount * 100n) / 10n ** BigInt(leg.token.decimals)) as UsdCents
}

function slippageBps(quote: Quote): bigint {
  const { expectedAmountOut, minAmountOut } = quote
  if (minAmountOut == null || expectedAmountOut <= 0n || minAmountOut >= expectedAmountOut) {
    return 0n
  }
  return ((expectedAmountOut - minAmountOut) * 10_000n) / expectedAmountOut
}

function autoMev(cents: UsdCents, bps: bigint, policy: LandingPolicy): MevMode {
  return (cents * bps) / 10_000n > policy.autoReducedAboveCentsAtRisk ? 'reduced' : 'fast'
}
