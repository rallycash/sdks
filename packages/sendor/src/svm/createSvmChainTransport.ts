import { withRpcFallback, type RpcFallbackMode } from '@rallycash/rpc'
import { address, createSolanaRpc, signature, type Address } from '@solana/kit'
import { SendorConfigError, SendorTransportError, TransactionTimeout } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import type {
  ChainTransport,
  LandingTargetId,
  SignedTx,
  SvmTxReceipt,
  WaitForTransactionOptions,
} from '../types.js'
import {
  decideLanding,
  DEFAULT_AUTO_REDUCED_ABOVE_CENTS_AT_RISK,
  DEFAULT_MIN_TIP_LAMPORTS,
  DEFAULT_STABLECOIN_MINTS,
  DEFAULT_TEMPORAL_REGIONS,
  DEFAULT_TIP_ACCOUNTS,
  DEFAULT_TIP_BRACKETS,
  DEFAULT_TIP_FLOOR_FALLBACK,
  DEFAULT_TIP_FLOOR_URL,
  planLanding,
  rpcTargets,
  targetsFor,
  type LandingPolicy,
  type LandingRegion,
  type LandingTarget,
  type MicroLamportsPerCu,
  type PublicRpcMode,
  type TemporalKey,
  type TipBracket,
  type Lamports,
  type TipFloor,
  type TipPercentile,
} from './landing.js'
import { SOLANA_CHAIN_ID } from './solanaChainId.js'
import { createTipFloorCache } from './tipFloor.js'
import {
  addTip,
  encodeWire,
  firstSignature,
  parseWire,
  readTip,
  type CompiledWire,
  type ComputeUnitPriceClamp,
} from './tipTransaction.js'
import type { SvmRpcLike } from './svmRpc.js'
import type { SvmParsedTransaction } from './svmTransaction.js'

const DEFAULT_POLL_INTERVAL_MS = 2_000
const DEFAULT_POLL_MAX_ATTEMPTS = 30

export type { SvmRpcLike } from './svmRpc.js'

function rpcFromUrl(clusterUrl: string, signal?: AbortSignal): SvmRpcLike {
  const rpc = createSolanaRpc(clusterUrl)
  const sendOptions = signal ? { abortSignal: signal } : undefined
  return {
    getLatestBlockhash(config) {
      return {
        send: () => rpc.getLatestBlockhash(config).send(sendOptions),
      }
    },
    getSignatureStatuses(signatures, config) {
      return {
        send: () =>
          rpc
            .getSignatureStatuses(
              signatures.map((value) => signature(value)),
              config,
            )
            .send(sendOptions),
      }
    },
    getMultipleAccounts(addresses, config) {
      return {
        send: async () => {
          const response = await rpc
            .getMultipleAccounts(
              addresses.map((value) => address(value)),
              { encoding: 'base64' },
            )
            .send(sendOptions)
          return {
            value: response.value.map((account) => {
              if (!account) return null
              const data = account.data
              if (!Array.isArray(data) || typeof data[0] !== 'string') {
                throw new SendorTransportError(
                  'svm',
                  'getMultipleAccounts did not return base64 account data',
                )
              }
              return { data: [data[0], 'base64'] as const }
            }),
          }
        },
      }
    },
    getTransaction(txSignature) {
      return {
        send: () => fetchParsedTransaction(clusterUrl, txSignature, signal),
      }
    },
  }
}

function rpcRing(rpcUrls: readonly string[]): SvmRpcLike {
  const call = <T>(
    mode: RpcFallbackMode,
    operation: string,
    run: (client: SvmRpcLike) => Promise<T>,
  ): Promise<T> =>
    withRpcFallback(run, {
      rpcUrls,
      mode,
      operation,
      createClient: (rpcUrl, provider) => rpcFromUrl(rpcUrl, provider.signal),
    })

  return {
    getLatestBlockhash(config) {
      return {
        send: () =>
          call('sequential', 'svm.getLatestBlockhash', (client) =>
            client.getLatestBlockhash(config).send(),
          ),
      }
    },
    getSignatureStatuses(signatures, config) {
      return {
        send: () =>
          call('race', 'svm.getSignatureStatuses', (client) =>
            client.getSignatureStatuses(signatures, config).send(),
          ),
      }
    },
    getMultipleAccounts(addresses, config) {
      return {
        send: () =>
          call('sequential', 'svm.getMultipleAccounts', (client) => {
            if (!client.getMultipleAccounts) {
              throw new SendorTransportError('svm', 'getMultipleAccounts is unavailable')
            }
            return client.getMultipleAccounts(addresses, config).send()
          }),
      }
    },
    getTransaction(txSignature) {
      return {
        send: () =>
          call('sequential', 'svm.getTransaction', (client) =>
            client.getTransaction(txSignature).send(),
          ),
      }
    },
  }
}

async function fetchParsedTransaction(
  clusterUrl: string,
  txSignature: string,
  signal?: AbortSignal,
): Promise<SvmParsedTransaction | null> {
  const response = await fetch(clusterUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTransaction',
      params: [
        txSignature,
        {
          encoding: 'jsonParsed',
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        },
      ],
    }),
  })
  const body = (await response.json()) as { result?: unknown }
  if (!body.result || typeof body.result !== 'object') return null
  return body.result as SvmParsedTransaction
}

export type SvmLandingConfig = {
  /**
   * Relays that receive a tipped transaction. Omit the keys to send only to `rpcUrls`.
   * `regions` defaults to Newark and Pittsburgh on Temporal's secure hosts.
   */
  temporal?: {
    lowLatencyKey: string
    antiMevKey: string
    regions?: readonly LandingRegion[]
  }
  /**
   * When `rpcUrls` are included.
   * `fast` (default) includes them on fast sends and on untipped sends, not on protected sends.
   * `always` includes them on every send. `never` keeps them off tipped sends.
   */
  publicRpc?: PublicRpcMode
  /** Omitted fields use the Arena tip schedule, Nozomi tip accounts, and the Nozomi tip floor. */
  tip?: {
    accounts?: readonly string[]
    minLamports?: bigint
    unknownValueLamports?: bigint
    autoReducedAboveCentsAtRisk?: bigint
    brackets?: readonly TipBracket[]
    floorUrl?: string
    floorFallback?: Partial<Record<TipPercentile, bigint>>
    stablecoinMints?: readonly string[]
  }
  /** Micro-lamports per compute unit. Omit to keep the quote provider's price. */
  computeUnitPrice?: { min: bigint; max: bigint }
}

export function createSvmChainTransport(input: {
  chainId?: number
  rpcUrls: readonly string[]
  /** Omit to send the quote bytes untipped to `rpcUrls` only. Only valid on SOLANA_CHAIN_ID. */
  landing?: SvmLandingConfig
  fetch?: FetchLike
  pollIntervalMs?: number
  pollMaxAttempts?: number
  sleep?: (ms: number) => Promise<void>
}): ChainTransport & { rpc: SvmRpcLike } {
  const chainId = input.chainId ?? SOLANA_CHAIN_ID
  if (chainId <= 0) {
    throw new SendorConfigError('createSvmChainTransport requires a positive chainId')
  }
  const rpcUrls = input.rpcUrls.filter((url) => url.trim())
  if (rpcUrls.length === 0) {
    throw new SendorConfigError('createSvmChainTransport requires rpcUrls')
  }
  const landing = input.landing ? parseLandingConfig(input.landing, chainId) : null
  const fetchImpl = input.fetch ?? fetch
  const tipFloor = landing
    ? createTipFloorCache({
        fetch: fetchImpl,
        url: landing.floorUrl,
        percentiles: landing.percentiles,
        fallback: landing.floorFallback,
      })
    : null

  const rpc = rpcRing(rpcUrls)
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const pollMaxAttempts = input.pollMaxAttempts ?? DEFAULT_POLL_MAX_ATTEMPTS
  const sleep =
    input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))

  const signedWire = (signed: SignedTx): CompiledWire => {
    if (signed.vm !== 'svm') {
      throw new SendorTransportError('svm', `svm chain cannot send ${signed.vm} transaction`)
    }
    if (signed.chainId !== chainId) {
      throw new SendorTransportError(
        'svm',
        `signed chain ${signed.chainId} does not match chain ${chainId}`,
      )
    }
    return parseWire(signed.serialized)
  }

  return {
    chainId,
    vm: 'svm',
    rpc,
    async prepareSend(prepared, order) {
      if (prepared.vm !== 'svm') {
        throw new SendorTransportError('svm', `svm chain cannot send ${prepared.vm} transaction`)
      }
      if (order.applyLanding === false || !landing?.policy.lowLatencyKey || !tipFloor) {
        return {
          prepared,
          async submit(signed) {
            const wire = signedWire(signed)
            const { hash } = await fanOut(fetchImpl, rpcTargets(rpcUrls), signed.serialized, wire)
            return { hash, landing: null }
          },
        }
      }

      const intent = decideLanding({
        order,
        floor: await tipFloor.read(),
        policy: landing.policy,
      })
      const edited =
        intent.tip === null
          ? { wire: null, skipped: 'below-tip-threshold' as const }
          : addTip(
              parseWire(prepared.serialized),
              intent.tip,
              landing.computeUnitPrice,
              landing.tipAccounts,
            )
      const tipped = edited.skipped === null ? edited.wire : null
      planLanding({ mev: intent.mev, signedTip: tipped ? readTip(tipped, landing.tipAccountSet) : null })

      return {
        prepared: tipped ? { ...prepared, serialized: encodeWire(tipped) } : prepared,
        async submit(signed) {
          const wire = signedWire(signed)
          const plan = planLanding({
            mev: intent.mev,
            signedTip: readTip(wire, landing.tipAccountSet),
          })
          const targets = targetsFor(plan, landing.policy, rpcUrls)
          const { hash, acceptedBy } = await fanOut(fetchImpl, targets, signed.serialized, wire)
          return {
            hash,
            landing: {
              tipLamports: plan.tip,
              mev: plan.mev,
              tipSkipped: edited.skipped ?? (plan.tip === null ? 'removed-by-signer' : null),
              targets: targets.map((target) => target.id),
              acceptedBy,
            },
          }
        },
      }
    },
    async waitForTransaction(
      hash: string,
      options?: WaitForTransactionOptions,
    ): Promise<SvmTxReceipt> {
      const startedAt = Date.now()
      let sleptMs = 0
      const timeoutMs = finiteTimeout(options?.timeout)
      const elapsedMs = () => Math.max(Date.now() - startedAt, sleptMs)
      const deadlineExceeded = () => timeoutMs != null && elapsedMs() >= timeoutMs

      for (let attempt = 0; attempt < pollMaxAttempts; attempt++) {
        if (deadlineExceeded()) throw new TransactionTimeout(hash)
        const response = await rpc
          .getSignatureStatuses([hash], { searchTransactionHistory: true })
          .send()
        const status = response.value?.[0]
        if (status?.err) {
          let transaction: SvmParsedTransaction | null = null
          try {
            transaction = await rpc.getTransaction(hash).send()
          } catch {
            transaction = null
          }
          const confirmationStatus =
            status.confirmationStatus === 'confirmed' ||
            status.confirmationStatus === 'finalized'
              ? status.confirmationStatus
              : 'processed'
          return {
            chainType: 'svm',
            signature: hash,
            chainId,
            slot: Number(status.slot),
            confirmationStatus,
            transaction: transaction
              ? {
                  ...transaction,
                  meta: {
                    ...transaction.meta,
                    err: transaction.meta?.err ?? status.err,
                  },
                }
              : { meta: { err: status.err } },
          }
        }
        if (
          status &&
          (status.confirmationStatus === 'confirmed' ||
            status.confirmationStatus === 'finalized')
        ) {
          const transaction = await rpc.getTransaction(hash).send()
          return {
            chainType: 'svm',
            signature: hash,
            chainId,
            slot: Number(status.slot),
            confirmationStatus: status.confirmationStatus,
            transaction,
          }
        }
        if (deadlineExceeded()) throw new TransactionTimeout(hash)
        const delay =
          timeoutMs == null
            ? pollIntervalMs
            : Math.min(pollIntervalMs, Math.max(0, timeoutMs - elapsedMs()))
        if (timeoutMs != null && delay <= 0) throw new TransactionTimeout(hash)
        await sleep(delay)
        sleptMs += delay
      }
      if (deadlineExceeded()) throw new TransactionTimeout(hash)
      throw new SendorTransportError('svm', `timed out waiting for signature ${hash}`)
    },
  }
}

function finiteTimeout(timeout: number | undefined): number | undefined {
  if (timeout == null || !Number.isFinite(timeout) || timeout < 0) return undefined
  return timeout
}

type ResolvedLanding = {
  policy: LandingPolicy
  tipAccounts: readonly Address[]
  tipAccountSet: ReadonlySet<Address>
  computeUnitPrice: ComputeUnitPriceClamp | undefined
  floorUrl: string
  percentiles: readonly TipPercentile[]
  floorFallback: TipFloor
}

function parseLandingConfig(config: SvmLandingConfig, chainId: number): ResolvedLanding {
  if (chainId !== SOLANA_CHAIN_ID) {
    throw new SendorConfigError('createSvmChainTransport landing requires SOLANA_CHAIN_ID')
  }
  const temporal = config.temporal
  if (temporal && (!temporal.lowLatencyKey.trim() || !temporal.antiMevKey.trim())) {
    throw new SendorConfigError('createSvmChainTransport landing requires both Temporal keys')
  }
  const regions = temporal ? (temporal.regions ?? [...DEFAULT_TEMPORAL_REGIONS]) : []
  if (temporal && regions.length === 0) {
    throw new SendorConfigError('createSvmChainTransport landing regions must not be empty')
  }
  if (regions.some((region) => !region.id.trim() || !region.url.trim())) {
    throw new SendorConfigError('createSvmChainTransport landing regions need an id and a url')
  }
  if (new Set(regions.map((region) => region.id)).size !== regions.length) {
    throw new SendorConfigError('createSvmChainTransport landing region ids must be unique')
  }

  const tip = config.tip
  const brackets = tip?.brackets ?? DEFAULT_TIP_BRACKETS
  const openBrackets = brackets.filter((row) => row.maxCents === null)
  if (brackets.length === 0 || openBrackets.length !== 1 || brackets.at(-1)?.maxCents !== null) {
    throw new SendorConfigError(
      'createSvmChainTransport tip brackets must end with one open bracket',
    )
  }
  const percentiles = [
    ...new Set(
      brackets.flatMap((row) => (row.tip === 'none' ? [] : [row.tip.percentile])),
    ),
  ]
  const fallbackInput = { ...DEFAULT_TIP_FLOOR_FALLBACK, ...tip?.floorFallback }
  const floorFallback: TipFloor = {}
  for (const percentile of percentiles) {
    const lamports = fallbackInput[percentile]
    if (lamports === undefined || lamports < 0n) {
      throw new SendorConfigError(
        `createSvmChainTransport tip floor fallback is missing ${percentile}`,
      )
    }
    floorFallback[percentile] = lamports as Lamports
  }

  const minLamports = tip?.minLamports ?? DEFAULT_MIN_TIP_LAMPORTS
  const unknownValueLamports = tip?.unknownValueLamports ?? minLamports
  if (minLamports < 0n || unknownValueLamports < minLamports) {
    throw new SendorConfigError(
      'createSvmChainTransport tip lamports require 0 <= min <= unknown value',
    )
  }
  const autoReducedAboveCentsAtRisk =
    tip?.autoReducedAboveCentsAtRisk ?? DEFAULT_AUTO_REDUCED_ABOVE_CENTS_AT_RISK
  if (autoReducedAboveCentsAtRisk < 0n) {
    throw new SendorConfigError(
      'createSvmChainTransport autoReducedAboveCentsAtRisk must be >= 0',
    )
  }
  for (const row of brackets) {
    if (row.tip !== 'none' && row.tip.capLamports < 0n) {
      throw new SendorConfigError('createSvmChainTransport tip caps must be >= 0')
    }
  }

  const accountStrings = tip?.accounts ?? DEFAULT_TIP_ACCOUNTS
  if (accountStrings.length === 0) {
    throw new SendorConfigError('createSvmChainTransport tip accounts must not be empty')
  }
  const tipAccounts = accountStrings.map((value) => address(value))

  const price = config.computeUnitPrice
  if (price && (price.min < 0n || price.min > price.max)) {
    throw new SendorConfigError('createSvmChainTransport computeUnitPrice requires 0 <= min <= max')
  }

  return {
    policy: {
      minTipLamports: minLamports as Lamports,
      unknownValueTipLamports: unknownValueLamports as Lamports,
      autoReducedAboveCentsAtRisk,
      brackets,
      stablecoinMints: new Set(tip?.stablecoinMints ?? DEFAULT_STABLECOIN_MINTS),
      regions,
      lowLatencyKey: temporal ? (temporal.lowLatencyKey as TemporalKey) : null,
      antiMevKey: temporal ? (temporal.antiMevKey as TemporalKey) : null,
      publicRpc: config.publicRpc ?? 'fast',
    },
    tipAccounts,
    tipAccountSet: new Set(tipAccounts),
    computeUnitPrice: price
      ? { min: price.min as MicroLamportsPerCu, max: price.max as MicroLamportsPerCu }
      : undefined,
    floorUrl: tip?.floorUrl ?? DEFAULT_TIP_FLOOR_URL,
    percentiles,
    floorFallback,
  }
}

async function fanOut(
  fetchImpl: FetchLike,
  targets: readonly LandingTarget[],
  serialized: string,
  wire: CompiledWire,
): Promise<{ hash: string; acceptedBy: LandingTargetId }> {
  const hash = firstSignature(wire)
  try {
    const acceptedBy = await Promise.any(
      targets.map(async (target) => {
        await postTransaction(fetchImpl, target, serialized, hash)
        return target.id
      }),
    )
    return { hash, acceptedBy }
  } catch (error) {
    throw new SendorTransportError('svm', 'every landing target rejected the transaction', {
      cause: error,
    })
  }
}

async function postTransaction(
  fetchImpl: FetchLike,
  target: LandingTarget,
  serialized: string,
  hash: string,
): Promise<void> {
  const response = await fetchImpl(target.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'sendTransaction',
      params: [serialized, { encoding: 'base64', skipPreflight: true, maxRetries: 1 }],
    }),
  })
  const body: unknown = await response.json().catch(() => null)
  const record = body && typeof body === 'object' ? new Map(Object.entries(body)) : null
  if (response.ok && typeof record?.get('result') === 'string') return

  const error = record?.get('error')
  const detail = error === undefined ? `request failed (${response.status})` : JSON.stringify(error)
  if (/already (been )?processed/i.test(detail) && detail.includes(hash)) return
  throw new SendorTransportError(target.id, detail)
}
