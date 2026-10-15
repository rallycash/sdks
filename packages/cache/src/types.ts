import type { LoggerType } from '@rallycash/logger'

export interface LockOptions {
  expiryMilis?: number
  throwOnConnectionError?: boolean
  acquireOnConnectionError?: boolean
}

export interface CacheSetOptions {
  expirySeconds?: number
  logger?: { context?: Record<string, unknown> }
  throwOnConnectionError?: boolean
}

export interface CacheGetOptions {
  logger?: { context?: Record<string, unknown> }
  throwOnConnectionError?: boolean
}

export interface CacheFetchLockConfig {
  lockExpiryMs?: number
  lockRetryDelayMs?: number
  maxLockRetries?: number
  throwOnConnectionError?: boolean
  acquireOnConnectionError?: boolean
}

export interface CacheFetchOptions extends CacheSetOptions {
  lock?: boolean | CacheFetchLockConfig
}

export interface SetWithLockOptions<Value> extends CacheSetOptions {
  timeoutMs?: number
  retryIntervalMs?: number
  lockExpiryMs?: number
  throwOnConnectionError?: boolean
  acquireOnConnectionError?: boolean
  shouldSet?: (currentValue: Value | null) => boolean | Promise<boolean>
  logger?: { context?: Record<string, unknown> }
}

/**
 * Opaque string key/value backend. {@link SchemaCache} owns schema validation
 * and JSON serialize/deserialize; transports only move strings.
 */
export interface CacheTransport {
  readonly name: string
  get(key: string): Promise<string | null>
  set(key: string, value: string, options?: { expirySeconds?: number }): Promise<void>
  del(key: string | string[]): Promise<void>
  getMany(keys: string[]): Promise<Array<string | null>>
  setMany(entries: Array<{ key: string; value: string; expirySeconds?: number }>): Promise<void>
  /**
   * Remaining TTL in seconds for `key`.
   * - `null` when the key is missing
   * - `undefined` when the key has no expiry
   */
  getTtlSeconds(key: string): Promise<number | null | undefined>
  acquireLock(key: string, lockerId: string, opts?: LockOptions): Promise<boolean>
  releaseLock(key: string, lockerId: string): Promise<void>
  clearByPrefix(prefix: string): Promise<void>
}

export interface SchemaCacheOptions<DefaultValue> {
  keyPrefix: string
  /**
   * Ordered transports. Lookup tries them in order (first hit wins). Writes
   * go through all. Locks use the **last** transport (durable end of the chain).
   */
  transports: CacheTransport[]
  defaultExpirySeconds?: number
  defaultValue?: DefaultValue
  skipReadValidation?: boolean
  skipWriteValidation?: boolean
  logger?: LoggerType
}
