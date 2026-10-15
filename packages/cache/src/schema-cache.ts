import { type LoggerType, logger as defaultLogger } from '@rallycash/logger'
import { type StaticDecode, type TSchema } from 'typebox'
import { Compile, type Validator } from 'typebox/compile'
import { v4 } from 'uuid'
import { applyCoercion, buildCoercionTree, type CoercionNode } from './coercion.js'
import type {
  CacheFetchOptions,
  CacheGetOptions,
  CacheSetOptions,
  CacheTransport,
  SchemaCacheOptions,
  SetWithLockOptions,
} from './types.js'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function cloneValue<T>(value: T): T {
  if (value == null || typeof value !== 'object') return value
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch {
      // Fall through for non-cloneable values
    }
  }
  return JSON.parse(JSON.stringify(value)) as T
}

type Infer<S extends TSchema> = StaticDecode<S>

type SerializePrimitive<T extends bigint | Date | undefined> = T extends bigint
  ? string
  : T extends Date
    ? string
    : T extends undefined
      ? null
      : T

export type SchemaCacheSerialized<T> = T extends bigint | Date | undefined
  ? SerializePrimitive<T>
  : T extends object
    ? {
        [K in keyof T]: T[K] extends bigint | Date
          ? SerializePrimitive<T[K]>
          : T[K] extends bigint | null
            ? string | null
            : T[K] extends bigint | undefined
              ? string | null
              : T[K] extends Date | null
                ? string | null
                : T[K] extends Date | undefined
                  ? string | null
                  : T[K] extends object
                    ? SchemaCacheSerialized<T[K]>
                    : T[K]
      }
    : T

/**
 * Schema-typed cache over an ordered list of {@link CacheTransport}s.
 *
 * - Lookup tries transports in array order (first hit wins); later hits backfill earlier transports.
 * - Writes/deletes go through every transport.
 * - Locks use the **last** transport (durable end). For `[inMemory, redis]` that is Redis.
 */
export class SchemaCache<
  Key extends string = string,
  Schema extends TSchema = TSchema,
  DefaultValue extends Value | undefined = undefined,
  Value = Infer<Schema>,
> {
  schema: Schema
  validator: Validator
  logger: LoggerType
  keyPrefix: string
  defaultValue: Value | undefined
  defaultExpirySeconds: number
  skipReadValidation: boolean
  skipWriteValidation: boolean
  private transports: CacheTransport[]
  private coercionTree: CoercionNode | null

  constructor(schema: Schema, opts: SchemaCacheOptions<DefaultValue>) {
    if (!opts.transports || opts.transports.length === 0) {
      throw new Error('SchemaCache requires at least one transport')
    }

    this.schema = schema
    this.validator = Compile(schema)
    this.logger = (opts.logger ?? defaultLogger).spawn({ namespace: 'SchemaCache' })
    this.keyPrefix = opts.keyPrefix || 'default'
    this.defaultValue = opts.defaultValue as Value | undefined
    this.defaultExpirySeconds = opts.defaultExpirySeconds ?? 60 * 5
    this.skipReadValidation = opts.skipReadValidation ?? true
    this.skipWriteValidation = opts.skipWriteValidation ?? true
    this.transports = opts.transports
    this.coercionTree = buildCoercionTree(schema)

    this.getKey = this.getKey.bind(this)
    this.set = this.set.bind(this)
    this.setWithLock = this.setWithLock.bind(this)
    this.del = this.del.bind(this)
    this.get = this.get.bind(this)
    this.getMany = this.getMany.bind(this)
    this.setMany = this.setMany.bind(this)
    this.fetch = this.fetch.bind(this)
    this.clearAll = this.clearAll.bind(this)
  }

  /** Full redis/memory key: `Cache:{keyPrefix}:{key}` */
  getKey(key: Key): string {
    return `Cache:${this.keyPrefix}:${key}`
  }

  /** Durable transport used for distributed / process locks. */
  private get lockTransport(): CacheTransport {
    return this.transports[this.transports.length - 1]!
  }

  private async forEachTransport(
    op: (transport: CacheTransport) => Promise<void>,
    context: Record<string, unknown>,
    throwOnConnectionError = false
  ): Promise<void> {
    const errors: Error[] = []
    await Promise.all(
      this.transports.map(async (transport) => {
        try {
          await op(transport)
        } catch (error: unknown) {
          if (error instanceof Error) {
            this.logger.logError(error, 'Cache transport operation failed', {
              ...context,
              transport: transport.name,
            })
            errors.push(error)
          }
        }
      })
    )
    if (throwOnConnectionError && errors[0]) {
      throw errors[0]
    }
  }

  private resolveDefaultValue(): Value | null {
    if (this.defaultValue === undefined) return null
    return cloneValue(this.defaultValue)
  }

  private async backfillExpirySeconds(
    source: CacheTransport,
    key: string
  ): Promise<number | undefined> {
    try {
      const ttl = await source.getTtlSeconds(key)
      // null = missing/expired; undefined = no expiry on source
      if (ttl === null) {
        return this.defaultExpirySeconds
      }
      return ttl
    } catch {
      return this.defaultExpirySeconds
    }
  }

  async set(key: Key = 'default' as Key, data: Value, opts: CacheSetOptions = {}) {
    try {
      if (!this.skipWriteValidation) {
        const isValid = this.validator.Check(data)
        if (!isValid) {
          const errors = this.validator.Errors(data)
          this.logger.error('Failed to set cache', {
            ...opts.logger?.context,
            errors: [...errors].slice(0, 5),
            setData: data,
          })
          return
        }
      }

      const serialized = JSON.stringify(this.serialize(data))
      const expirySeconds = opts.expirySeconds ?? this.defaultExpirySeconds
      const fullKey = this.getKey(key)

      await this.forEachTransport(
        (transport) => transport.set(fullKey, serialized, { expirySeconds }),
        { key, flow: 'set' },
        opts.throwOnConnectionError ?? false
      )
    } catch (error: unknown) {
      if (opts.throwOnConnectionError) throw error
      if (error instanceof Error) {
        this.logger.logError(error, `Failed to set cache key:${key}`)
      }
    }
  }

  async del(key: Key): Promise<void> {
    const fullKey = this.getKey(key)
    await this.forEachTransport((transport) => transport.del(fullKey), { key, flow: 'del' })
  }

  async setWithLock(
    key: Key,
    data: Value,
    opts: SetWithLockOptions<Value> = {}
  ): Promise<boolean> {
    const lockerId = v4()
    const lockKey = `lockSet:${this.getKey(key)}`

    const timeoutMs = opts.timeoutMs ?? 3_000
    const retryIntervalMs = opts.retryIntervalMs ?? 100
    const lockExpiryMs = opts.lockExpiryMs ?? 5_000
    const throwOnConnectionError = opts.throwOnConnectionError ?? false
    const acquireOnConnectionError = opts.acquireOnConnectionError ?? false

    const startTime = Date.now()
    const lockTransport = this.lockTransport

    while (Date.now() - startTime < timeoutMs) {
      this.logger.debug(`Attempting to acquire lock ${lockKey}`, {
        ...opts.logger?.context,
        lockerId,
      })

      const lockAcquired = await lockTransport.acquireLock(lockKey, lockerId, {
        expiryMilis: lockExpiryMs,
        acquireOnConnectionError,
        throwOnConnectionError,
      })

      if (lockAcquired) {
        this.logger.debug(`Lock acquired ${lockKey}`, {
          ...opts.logger?.context,
          lockerId,
        })
        try {
          if (opts.shouldSet) {
            const currentValue = await this.get(key, opts)
            const shouldSet = await opts.shouldSet(currentValue)
            if (!shouldSet) {
              return false
            }
          }

          await this.set(key, data, opts)
          return true
        } finally {
          await lockTransport.releaseLock(lockKey, lockerId)
        }
      }

      await sleep(retryIntervalMs)
    }

    this.logger.warn(`setWithLock timed out after ${timeoutMs}ms trying to acquire lock`, {
      ...opts.logger?.context,
      lockerId,
      key,
      timeoutMs,
    })

    return false
  }

  async get(
    key: Key = 'default' as Key,
    options: CacheGetOptions = {}
  ): Promise<DefaultValue extends undefined ? Value | null : Value> {
    const stored = await this.getStored(key, options)
    if (stored !== undefined) {
      return stored as DefaultValue extends undefined ? Value | null : Value
    }
    return this.resolveDefaultValue() as DefaultValue extends undefined
      ? Value | null
      : Value
  }

  /**
   * Lookup without applying `defaultValue`. Returns `undefined` on a true miss
   * so callers like `fetch` can distinguish miss from a stored falsy value.
   */
  private async getStored(
    key: Key,
    options: CacheGetOptions = {}
  ): Promise<Value | null | undefined> {
    try {
      const fullKey = this.getKey(key)
      const missTransports: CacheTransport[] = []

      for (const transport of this.transports) {
        let raw: string | null
        try {
          raw = await transport.get(fullKey)
        } catch (error: unknown) {
          if (options.throwOnConnectionError) throw error
          if (error instanceof Error) {
            this.logger.warnError(error, 'Cache transport get failed', {
              ...options.logger?.context,
              key,
              transport: transport.name,
            })
          }
          missTransports.push(transport)
          continue
        }

        if (raw == null) {
          missTransports.push(transport)
          continue
        }

        const parsed = this.parseRaw(raw)
        const deserialized = this.deserialize<Value>(parsed, key)
        if (deserialized == null) {
          missTransports.push(transport)
          continue
        }

        if (missTransports.length > 0) {
          const expirySeconds = await this.backfillExpirySeconds(transport, fullKey)
          const serialized = typeof raw === 'string' ? raw : JSON.stringify(raw)
          await Promise.all(
            missTransports.map(async (earlier) => {
              try {
                await earlier.set(fullKey, serialized, {
                  ...(expirySeconds != null ? { expirySeconds } : {}),
                })
              } catch (error: unknown) {
                if (error instanceof Error) {
                  this.logger.warnError(error, 'Cache backfill failed', {
                    key,
                    transport: earlier.name,
                  })
                }
              }
            })
          )
        }

        return deserialized
      }

      return undefined
    } catch (error: unknown) {
      if (options.throwOnConnectionError) throw error
      if (error instanceof Error) {
        this.logger.warnError(error, 'Failed to get cache data', {
          ...options.logger?.context,
          key,
        })
      }
      return undefined
    }
  }

  async getMany(
    keys: Key[],
    options: CacheGetOptions = {}
  ): Promise<Array<DefaultValue extends undefined ? Value | null : Value>> {
    const missResult = (): Array<
      DefaultValue extends undefined ? Value | null : Value
    > =>
      keys.map(
        () =>
          this.resolveDefaultValue() as DefaultValue extends undefined
            ? Value | null
            : Value
      )

    try {
      const results: Array<Value | null> = new Array(keys.length).fill(null)
      let pending = keys.map((key, index) => ({ key, index, fullKey: this.getKey(key) }))

      for (let tIndex = 0; tIndex < this.transports.length; tIndex++) {
        if (pending.length === 0) break
        const transport = this.transports[tIndex]!

        let rawValues: Array<string | null>
        try {
          rawValues = await transport.getMany(pending.map((p) => p.fullKey))
        } catch (error: unknown) {
          if (options.throwOnConnectionError) throw error
          if (error instanceof Error) {
            this.logger.warnError(error, 'Cache transport getMany failed', {
              ...options.logger?.context,
              transport: transport.name,
            })
          }
          continue
        }

        const stillPending: typeof pending = []
        const backfillEntries: Array<{ key: string; value: string; expirySeconds?: number }> = []

        for (let i = 0; i < pending.length; i++) {
          const item = pending[i]!
          const raw = rawValues[i] ?? null
          if (raw == null) {
            stillPending.push(item)
            continue
          }

          const parsed = this.parseRaw(raw)
          const deserialized = this.deserialize<Value>(parsed, item.key)
          if (deserialized == null) {
            stillPending.push(item)
            continue
          }

          results[item.index] = deserialized
          const serialized = typeof raw === 'string' ? raw : JSON.stringify(raw)
          const expirySeconds = await this.backfillExpirySeconds(transport, item.fullKey)
          backfillEntries.push({
            key: item.fullKey,
            value: serialized,
            ...(expirySeconds != null ? { expirySeconds } : {}),
          })
        }

        if (backfillEntries.length > 0 && tIndex > 0) {
          const earlier = this.transports.slice(0, tIndex)
          await Promise.all(
            earlier.map(async (earlierTransport) => {
              try {
                await earlierTransport.setMany(backfillEntries)
              } catch (error: unknown) {
                if (error instanceof Error) {
                  this.logger.warnError(error, 'Cache getMany backfill failed', {
                    transport: earlierTransport.name,
                  })
                }
              }
            })
          )
        }

        pending = stillPending
      }

      for (let i = 0; i < results.length; i++) {
        if (results[i] == null) {
          results[i] = this.resolveDefaultValue()
        }
      }

      return results as Array<
        DefaultValue extends undefined ? Value | null : Value
      >
    } catch (error: unknown) {
      if (options.throwOnConnectionError) throw error
      if (error instanceof Error) {
        this.logger.logError(error, 'Failed to get many cache keys', {
          ...options.logger?.context,
          keys,
        })
      }
      return missResult()
    }
  }

  async setMany(sets: Array<{ key: Key; data: Value; opts?: CacheSetOptions }>) {
    try {
      const entries: Array<{ key: string; value: string; expirySeconds: number }> = []

      for (const { key, data, opts = {} } of sets) {
        if (!this.skipWriteValidation) {
          const isValid = this.validator.Check(data)
          if (!isValid) {
            const errors = this.validator.Errors(data)
            this.logger.error('Failed to set cache', {
              errors: [...errors].slice(0, 5),
              setData: data,
            })
            continue
          }
        }

        entries.push({
          key: this.getKey(key),
          value: JSON.stringify(this.serialize(data)),
          expirySeconds: opts.expirySeconds ?? this.defaultExpirySeconds,
        })
      }

      if (entries.length === 0) return

      await this.forEachTransport((transport) => transport.setMany(entries), {
        keys: sets.map(({ key }) => key),
        flow: 'setMany',
      })
    } catch (error: unknown) {
      if (error instanceof Error) {
        this.logger.logError(error, 'Failed to batchSet cache', {
          keys: sets.map(({ key }) => key),
        })
      }
    }
  }

  async fetch(
    key: Key,
    fn: () => Value | Promise<Value>,
    opts: CacheFetchOptions = {}
  ): Promise<Value> {
    try {
      const data = await this.getStored(key, opts)
      if (data !== undefined && data !== null) return data
    } catch (error: unknown) {
      if (error instanceof Error) {
        this.logger.logError(error, 'Failed to fetch cache data', {
          ...opts.logger?.context,
          key,
        })
      }
    }

    if (opts.lock) {
      return this.fetchWithLock(key, fn, opts)
    }

    return this.executeFetchAndStore(key, fn, opts)
  }

  private async fetchWithLock(
    key: Key,
    fn: () => Value | Promise<Value>,
    opts: CacheFetchOptions
  ): Promise<Value> {
    const lockerId = v4()
    const lockKey = `lockFetch:${this.getKey(key)}`
    const lockConfig = typeof opts.lock === 'object' ? opts.lock : {}
    const lockExpiryMs = lockConfig.lockExpiryMs ?? 5_000
    const lockThrowOnConnectionError = lockConfig.throwOnConnectionError ?? false
    const lockAcquireOnConnectionError = lockConfig.acquireOnConnectionError ?? false
    const lockRetryDelayMs = lockConfig.lockRetryDelayMs ?? 50
    const maxLockRetries = lockConfig.maxLockRetries ?? 50
    const lockTransport = this.lockTransport

    let retries = 0

    while (retries < maxLockRetries) {
      this.logger.debug(`Attempting to acquire lock ${lockKey}`, {
        ...opts.logger?.context,
        lockerId,
      })
      const lockAcquired = await lockTransport.acquireLock(lockKey, lockerId, {
        expiryMilis: lockExpiryMs,
        acquireOnConnectionError: lockAcquireOnConnectionError,
        throwOnConnectionError: lockThrowOnConnectionError,
      })

      if (lockAcquired) {
        this.logger.debug(`Lock acquired ${lockKey}. performing fetch`, {
          ...opts.logger?.context,
          lockerId,
        })
        try {
          const existingData = await this.getStored(key, opts)
          if (existingData !== undefined && existingData !== null) return existingData

          return await this.executeFetchAndStore(key, fn, opts)
        } finally {
          await lockTransport.releaseLock(lockKey, lockerId)
        }
      }

      await sleep(lockRetryDelayMs)

      try {
        const existingData = await this.getStored(key, opts)
        if (existingData !== undefined && existingData !== null) return existingData
      } catch {
        // Ignore get errors during retry
      }

      retries++
    }

    this.logger.warn(`Lock acquisition failed after ${maxLockRetries} retries`, {
      ...opts.logger?.context,
      lockerId,
      key,
    })
    return this.executeFetchAndStore(key, fn, opts)
  }

  private async executeFetchAndStore(
    key: Key,
    fn: () => Value | Promise<Value>,
    opts: CacheFetchOptions
  ): Promise<Value> {
    const data = await fn()

    if (data != null) {
      await this.set(key, data, opts)
      return data
    }

    const fallback = this.resolveDefaultValue()
    if (fallback != null) return fallback

    // Loader returned null/undefined with no defaultValue configured.
    return data as Value
  }

  async clearAll(): Promise<void> {
    await this.clearByKeyPrefix('')
  }

  /**
   * Delete all keys under this cache whose key (after `Cache:{keyPrefix}:`)
   * starts with `keyPrefixSuffix`. Pass `""` to clear the whole prefix.
   */
  async clearByKeyPrefix(keyPrefixSuffix: string): Promise<void> {
    const prefix = `Cache:${this.keyPrefix}:${keyPrefixSuffix}`
    await this.forEachTransport((transport) => transport.clearByPrefix(prefix), {
      flow: 'clearByKeyPrefix',
      prefix,
    })
  }

  private parseRaw(raw: string | unknown): unknown {
    if (typeof raw !== 'string') return raw
    try {
      return JSON.parse(raw)
    } catch {
      return raw
    }
  }

  private serialize<Obj>(obj: Obj): SchemaCacheSerialized<Obj> {
    if (Array.isArray(obj)) {
      return obj.map((item) => this.serialize(item)) as SchemaCacheSerialized<Obj>
    }

    if (typeof obj === 'bigint') return obj.toString() as SchemaCacheSerialized<Obj>
    if (obj instanceof Date) return obj.toISOString() as SchemaCacheSerialized<Obj>
    if (obj == null) return null as SchemaCacheSerialized<Obj>

    if (typeof obj === 'object') {
      const result: Record<string, unknown> = {}
      for (const key of Object.keys(obj)) {
        const value = (obj as Record<string, unknown>)[key]
        result[key] = value == null ? null : this.serialize(value)
      }
      return result as SchemaCacheSerialized<Obj>
    }

    return obj as SchemaCacheSerialized<Obj>
  }

  private deserialize<Obj>(_data: unknown, key: Key): Obj | null {
    try {
      if (this.skipReadValidation) {
        if (this.coercionTree) {
          applyCoercion(_data, this.coercionTree)
        }
        return _data as Obj
      }
      const decoded = this.validator.Decode(_data)
      return decoded as Obj
    } catch {
      void this.del(key)
      this.logger.warn('Failed to deserialize cache data', {
        key,
        data: _data,
      })
      return null
    }
  }
}
