import type { CacheTransport, LockOptions } from './types.js'

export interface InMemoryCacheTransportOptions {
  maxKeys?: number
  /** Default TTL in seconds for values (and locks when expiry not specified). */
  stdTTL?: number
}

interface MemoryRecord {
  value: string
  /** Absolute expiry in ms. Missing means the record does not expire. */
  expiresAtMs?: number
}

/**
 * Process-local string map with the TTL rules the transport relied on:
 * `0` does not expire, a positive TTL expires at now + seconds, and `maxKeys`
 * rejects every set once the map is full (including replacements).
 */
class MemoryStore {
  private readonly records = new Map<string, MemoryRecord>()

  constructor(
    private readonly stdTTL: number,
    private readonly maxKeys?: number,
  ) {}

  get(key: string): string | undefined {
    const record = this.records.get(key)
    if (record == null) return undefined
    if (record.expiresAtMs != null && record.expiresAtMs < Date.now()) {
      this.records.delete(key)
      return undefined
    }
    return record.value
  }

  set(key: string, value: string, ttlSeconds?: number): void {
    if (this.maxKeys != null && this.maxKeys > -1 && this.records.size >= this.maxKeys) {
      const error = new Error('Cache max keys amount exceeded')
      error.name = 'ECACHEFULL'
      throw error
    }
    const ttl = ttlSeconds == null ? this.stdTTL : ttlSeconds
    const expiresAtMs = ttl === 0 || !ttl ? undefined : Date.now() + ttl * 1000
    this.records.set(key, expiresAtMs == null ? { value } : { value, expiresAtMs })
  }

  del(keys: string | string[]): void {
    const list = Array.isArray(keys) ? keys : [keys]
    for (const key of list) {
      this.records.delete(key)
    }
  }

  keys(): string[] {
    return [...this.records.keys()]
  }
}

/**
 * Process-local string KV transport.
 * Batch ops iterate; locks are process-local (not cross-replica).
 */
export class InMemoryCacheTransport implements CacheTransport {
  readonly name = 'in-memory'
  private readonly store: MemoryStore
  private readonly lockStore: MemoryStore
  private readonly expiryByKey = new Map<string, number | undefined>()

  constructor(options: InMemoryCacheTransportOptions = {}) {
    const { maxKeys, stdTTL = 0 } = options
    this.store = new MemoryStore(stdTTL, maxKeys)
    this.lockStore = new MemoryStore(0)
  }

  async get(key: string): Promise<string | null> {
    if (this.hasExpired(key)) {
      this.deleteKeys([key])
      return null
    }
    const value = this.store.get(key)
    if (value === undefined) {
      this.expiryByKey.delete(key)
    }
    return value === undefined ? null : value
  }

  async set(key: string, value: string, options?: { expirySeconds?: number }): Promise<void> {
    if (options?.expirySeconds != null) {
      this.store.set(key, value, options.expirySeconds)
      this.expiryByKey.set(
        key,
        options.expirySeconds > 0
          ? Date.now() + options.expirySeconds * 1000
          : undefined
      )
    } else {
      this.store.set(key, value)
      this.expiryByKey.set(key, undefined)
    }
  }

  async del(key: string | string[]): Promise<void> {
    this.deleteKeys(Array.isArray(key) ? key : [key])
  }

  async getMany(keys: string[]): Promise<Array<string | null>> {
    return Promise.all(keys.map((key) => this.get(key)))
  }

  async setMany(
    entries: Array<{ key: string; value: string; expirySeconds?: number }>
  ): Promise<void> {
    for (const entry of entries) {
      await this.set(entry.key, entry.value, {
        ...(entry.expirySeconds != null ? { expirySeconds: entry.expirySeconds } : {}),
      })
    }
  }

  async getTtlSeconds(key: string): Promise<number | null | undefined> {
    if ((await this.get(key)) === null) return null
    const expiresAtMs = this.expiryByKey.get(key)
    if (expiresAtMs == null) return undefined
    const remainingMs = expiresAtMs - Date.now()
    if (remainingMs <= 0) return null
    return Math.max(1, Math.ceil(remainingMs / 1000))
  }

  async acquireLock(key: string, lockerId: string, opts?: LockOptions): Promise<boolean> {
    const existing = this.lockStore.get(key)
    if (existing !== undefined) {
      // Re-entrant: same locker may refresh ownership
      if (existing === lockerId) {
        const ttlSeconds = opts?.expiryMilis != null ? Math.ceil(opts.expiryMilis / 1000) : undefined
        if (ttlSeconds != null) {
          this.lockStore.set(key, lockerId, ttlSeconds)
        } else {
          this.lockStore.set(key, lockerId)
        }
        return true
      }
      return false
    }

    const ttlSeconds = opts?.expiryMilis != null ? Math.ceil(opts.expiryMilis / 1000) : undefined
    if (ttlSeconds != null) {
      this.lockStore.set(key, lockerId, ttlSeconds)
    } else {
      this.lockStore.set(key, lockerId)
    }
    return true
  }

  async releaseLock(key: string, lockerId: string): Promise<void> {
    const existing = this.lockStore.get(key)
    if (existing === undefined || existing === lockerId) {
      this.lockStore.del(key)
    }
  }

  async clearByPrefix(prefix: string): Promise<void> {
    const keys = this.store.keys().filter((key) => key.startsWith(prefix))
    if (keys.length > 0) {
      this.deleteKeys(keys)
    }
  }

  private hasExpired(key: string): boolean {
    const expiresAtMs = this.expiryByKey.get(key)
    return expiresAtMs != null && expiresAtMs <= Date.now()
  }

  private deleteKeys(keys: string[]): void {
    this.store.del(keys)
    for (const key of keys) {
      this.expiryByKey.delete(key)
    }
  }
}
