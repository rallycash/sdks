import { normalizeRpcUrlRing } from './parseRpcUrlList.js'

/**
 * How work is distributed across the RPC URL ring.
 *
 * - `'sequential'` (default): try URLs in order - ~1× QPS, preferred for ordinary reads.
 * - `'race'`: fire all in parallel, first success wins - opt in for latency-sensitive paths.
 */
export type RpcFallbackMode = 'race' | 'sequential'

export type RpcProvider = {
  /** `primary` for index 0, then `rpc1`, `rpc2`, … */
  label: string
  rpcUrl: string
  /** Zero-based index in the injected URL list. */
  index: number
}

const DEFAULT_RETRY_DELAY_MS = 500

export type WithRpcFallbackOpts<TClient> = {
  /** Ordered RPC URLs (duplicates / empties stripped). First is preferred. */
  rpcUrls: readonly string[]

  /** Build a client for one URL attempt. */
  createClient: (rpcUrl: string, provider: RpcProvider) => TClient

  /** See {@link RpcFallbackMode}. Defaults to `'sequential'`. */
  mode?: RpcFallbackMode

  /** Greppable log label (e.g. `'epochKeeper.getBlock'`). */
  operation: string

  /** Full-ring retries after exhaustion. Default 0. */
  retries?: number

  /** Delay between ring retries. Default 500ms. */
  retryDelay?: number

  /**
   * Return `false` to stop the ring immediately (e.g. contract reverts).
   * Default: always try the next URL.
   */
  shouldRetry?: (error: unknown) => boolean

  /** Fired per failed attempt when `shouldRetry` returned true. */
  onError?: (error: unknown, provider: RpcProvider, attempt: number) => void

  /** Fired when an attempt succeeds. */
  onSuccess?: (provider: RpcProvider) => void

  /** Injected sleep for tests. */
  sleep?: (ms: number) => Promise<void>

  logger?: {
    warn?: (message: string, context?: Record<string, unknown>) => void
  }
}

class ShortCircuit {
  constructor(public readonly error: unknown) {}
}

class RingExhausted {
  constructor(
    public readonly errors: Array<{ provider: RpcProvider; error: unknown }>,
  ) {}
}

function providerLabel(index: number): string {
  return index === 0 ? 'primary' : `rpc${index}`
}

function extractMsg(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function attachSiblings(
  error: unknown,
  siblings: Array<{ provider: RpcProvider; error: unknown }>,
): unknown {
  if (error && typeof error === 'object') {
    try {
      Object.defineProperty(error, 'rpcFallbackRingErrors', {
        value: siblings,
        enumerable: false,
        configurable: true,
      })
    } catch {
      // Sealed/frozen errors - skip.
    }
  }
  return error
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * Execute an RPC call against a ring of injected URLs (primary → fallback…).
 *
 * Apps supply URLs from env; this helper never reads `process.env`.
 * Prefer viem `fallback` transport for long-lived clients; use this helper for
 * one-shot ops that need sequential/race failover or `onSuccess` / `onError`.
 */
export async function withRpcFallback<TClient, T>(
  fn: (client: TClient, provider: RpcProvider) => Promise<T>,
  opts: WithRpcFallbackOpts<TClient>,
): Promise<T> {
  const {
    createClient,
    mode = 'sequential',
    operation,
    retries = 0,
    retryDelay = DEFAULT_RETRY_DELAY_MS,
    shouldRetry = () => true,
    onError,
    onSuccess,
    sleep = defaultSleep,
    logger,
  } = opts

  const urls = normalizeRpcUrlRing(...opts.rpcUrls)
  if (urls.length === 0) {
    throw new Error(`[${operation}] withRpcFallback called with empty rpc list`)
  }

  const providers: RpcProvider[] = urls.map((rpcUrl, index) => ({
    label: providerLabel(index),
    rpcUrl,
    index,
  }))

  const invoke = async (provider: RpcProvider): Promise<T> => {
    const client = createClient(provider.rpcUrl, provider)
    try {
      const result = await fn(client, provider)
      onSuccess?.(provider)
      return result
    } catch (error) {
      if (!shouldRetry(error)) throw new ShortCircuit(error)
      throw error
    }
  }

  const ringErrors: Array<{ provider: RpcProvider; error: unknown }> = []

  const runRingOnce = async (attempt: number): Promise<T> => {
    ringErrors.length = 0

    if (mode === 'sequential') {
      for (const provider of providers) {
        try {
          return await invoke(provider)
        } catch (error) {
          if (error instanceof ShortCircuit) throw error
          ringErrors.push({ provider, error })
          onError?.(error, provider, attempt)
          logger?.warn?.(`[${operation}] RPC ${provider.label} failed`, {
            attempt,
            rpc_url: provider.rpcUrl,
            rpc_label: provider.label,
            error: extractMsg(error),
          })
        }
      }
      logger?.warn?.(
        `[${operation}] sequential ring exhausted on attempt ${attempt}: ` +
          ringErrors
            .map((e) => `${e.provider.label}=${extractMsg(e.error)}`)
            .join(' | '),
      )
      throw new RingExhausted([...ringErrors])
    }

    return await new Promise<T>((resolve, reject) => {
      let settled = false
      let pending = providers.length

      for (const provider of providers) {
        invoke(provider).then(
          (result) => {
            if (settled) return
            settled = true
            resolve(result)
          },
          (error: unknown) => {
            if (settled) return
            if (error instanceof ShortCircuit) {
              settled = true
              reject(error)
              return
            }
            ringErrors.push({ provider, error })
            onError?.(error, provider, attempt)
            logger?.warn?.(`[${operation}] RPC ${provider.label} failed`, {
              attempt,
              rpc_url: provider.rpcUrl,
              rpc_label: provider.label,
              error: extractMsg(error),
            })
            pending -= 1
            if (pending === 0) {
              settled = true
              logger?.warn?.(
                `[${operation}] race ring exhausted on attempt ${attempt}: ` +
                  ringErrors
                    .map((e) => `${e.provider.label}=${extractMsg(e.error)}`)
                    .join(' | '),
              )
              reject(new RingExhausted([...ringErrors]))
            }
          },
        )
      }
    })
  }

  const totalAttempts = retries + 1
  let lastRingErrors: Array<{ provider: RpcProvider; error: unknown }> | null =
    null

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    if (attempt > 1) await sleep(retryDelay)
    try {
      return await runRingOnce(attempt)
    } catch (error) {
      if (error instanceof ShortCircuit) throw error.error
      if (error instanceof RingExhausted) {
        lastRingErrors = error.errors
        continue
      }
      throw error
    }
  }

  const first = lastRingErrors?.[0]
  if (first) {
    throw attachSiblings(first.error, lastRingErrors!)
  }

  throw new Error(`[${operation}] withRpcFallback exited with no captured error`)
}
