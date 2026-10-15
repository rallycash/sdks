import { Type } from 'typebox'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InMemoryCacheTransport } from './in-memory-cache-transport.js'
import { SchemaCache } from './schema-cache.js'
import type { CacheTransport, LockOptions } from './types.js'

const userSchema = Type.Object({
  id: Type.String(),
  handle: Type.Optional(Type.String()),
})

type User = { id: string; handle?: string }

function createRecordingTransport(name: string): CacheTransport & {
  store: Map<string, string>
  locks: Map<string, string>
  ttls: Map<string, number | undefined>
} {
  const store = new Map<string, string>()
  const locks = new Map<string, string>()
  const ttls = new Map<string, number | undefined>()

  return {
    name,
    store,
    locks,
    ttls,
    async get(key) {
      return store.get(key) ?? null
    },
    async set(key, value, options) {
      store.set(key, value)
      ttls.set(key, options?.expirySeconds)
    },
    async del(key) {
      const keys = Array.isArray(key) ? key : [key]
      for (const k of keys) {
        store.delete(k)
        ttls.delete(k)
      }
    },
    async getMany(keys) {
      return keys.map((k) => store.get(k) ?? null)
    },
    async setMany(entries) {
      for (const e of entries) {
        store.set(e.key, e.value)
        ttls.set(e.key, e.expirySeconds)
      }
    },
    async getTtlSeconds(key) {
      if (!store.has(key)) return null
      return ttls.get(key)
    },
    async acquireLock(key, lockerId, _opts?: LockOptions) {
      if (locks.has(key) && locks.get(key) !== lockerId) return false
      locks.set(key, lockerId)
      return true
    },
    async releaseLock(key, lockerId) {
      if (!locks.has(key) || locks.get(key) === lockerId) locks.delete(key)
    },
    async clearByPrefix(prefix) {
      for (const key of [...store.keys()]) {
        if (key.startsWith(prefix)) {
          store.delete(key)
          ttls.delete(key)
        }
      }
    },
  }
}

describe('InMemoryCacheTransport', () => {
  it('supports get/set/del and batch via iteration', async () => {
    const transport = new InMemoryCacheTransport()
    await transport.set('a', '"one"', { expirySeconds: 60 })
    expect(await transport.get('a')).toBe('"one"')
    await transport.setMany([
      { key: 'b', value: '"two"' },
      { key: 'c', value: '"three"' },
    ])
    expect(await transport.getMany(['a', 'b', 'missing'])).toEqual(['"one"', '"two"', null])
    await transport.del('a')
    expect(await transport.get('a')).toBeNull()
  })

  it('supports process-local locks', async () => {
    const transport = new InMemoryCacheTransport()
    expect(await transport.acquireLock('lock:1', 'a', { expiryMilis: 5_000 })).toBe(true)
    expect(await transport.acquireLock('lock:1', 'b')).toBe(false)
    expect(await transport.acquireLock('lock:1', 'a')).toBe(true)
    await transport.releaseLock('lock:1', 'a')
    expect(await transport.acquireLock('lock:1', 'b')).toBe(true)
  })

  it('clearByPrefix deletes matching keys', async () => {
    const transport = new InMemoryCacheTransport()
    await transport.set('Cache:users:1', '"a"')
    await transport.set('Cache:users:2', '"b"')
    await transport.set('Cache:other:1', '"c"')
    await transport.clearByPrefix('Cache:users:')
    expect(await transport.get('Cache:users:1')).toBeNull()
    expect(await transport.get('Cache:other:1')).toBe('"c"')
  })
})

describe('SchemaCache', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('throws when transports is empty', () => {
    expect(
      () =>
        new SchemaCache(userSchema, {
          keyPrefix: 'users',
          transports: [],
        })
    ).toThrow(/at least one transport/)
  })

  it('priority lookup with backfill to earlier transports', async () => {
    const memory = createRecordingTransport('memory')
    const redis = createRecordingTransport('redis')
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory, redis],
      defaultExpirySeconds: 60,
    })

    const user: User = { id: '1', handle: 'alice' }
    await redis.set(cache.getKey('1'), JSON.stringify(user))

    const got = await cache.get('1')
    expect(got).toEqual(user)
    expect(memory.store.get(cache.getKey('1'))).toBe(JSON.stringify(user))
  })

  it('write-through to all transports', async () => {
    const memory = createRecordingTransport('memory')
    const redis = createRecordingTransport('redis')
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory, redis],
    })

    const user: User = { id: '2', handle: 'bob' }
    await cache.set('2', user)

    expect(memory.store.get(cache.getKey('2'))).toBe(JSON.stringify(user))
    expect(redis.store.get(cache.getKey('2'))).toBe(JSON.stringify(user))
  })

  it('rejects invalid writes when validation enabled', async () => {
    const memory = createRecordingTransport('memory')
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory],
      skipWriteValidation: false,
    })

    await cache.set('bad', { handle: 'no-id' } as unknown as User)
    expect(memory.store.size).toBe(0)
  })

  it('returns defaultValue on miss', async () => {
    const memory = createRecordingTransport('memory')
    const defaultUser: User = { id: 'default' }
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory],
      defaultValue: defaultUser,
    })

    const got = await cache.get('missing')
    expect(got).toEqual(defaultUser)
  })

  it('fetch populates transports', async () => {
    const memory = createRecordingTransport('memory')
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory],
    })

    const user: User = { id: '3', handle: 'carol' }
    const result = await cache.fetch('3', async () => user)
    expect(result).toEqual(user)
    expect(await cache.get('3')).toEqual(user)
  })

  it('fetchWithLock uses last transport for locking', async () => {
    const memory = createRecordingTransport('memory')
    const redis = createRecordingTransport('redis')
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory, redis],
    })

    const user: User = { id: '4' }
    const result = await cache.fetch('4', async () => user, { lock: true })
    expect(result).toEqual(user)
    // Lock should have been released
    expect(redis.locks.size).toBe(0)
    expect(memory.locks.size).toBe(0)
  })

  it('setWithLock supports shouldSet CAS', async () => {
    const memory = createRecordingTransport('memory')
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory],
    })

    const initial: User = { id: '5', handle: 'old' }
    await cache.set('5', initial)

    const skipped = await cache.setWithLock('5', { id: '5', handle: 'new' }, {
      shouldSet: (current) => current?.handle !== 'old',
    })
    expect(skipped).toBe(false)
    expect(await cache.get('5')).toEqual(initial)

    const written = await cache.setWithLock('5', { id: '5', handle: 'new' }, {
      shouldSet: (current) => current?.handle === 'old',
    })
    expect(written).toBe(true)
    expect(await cache.get('5')).toEqual({ id: '5', handle: 'new' })
  })

  it('getMany / setMany / clearAll', async () => {
    const memory = createRecordingTransport('memory')
    const redis = createRecordingTransport('redis')
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory, redis],
    })

    await cache.setMany([
      { key: 'a', data: { id: 'a' } },
      { key: 'b', data: { id: 'b' } },
    ])

    const many = await cache.getMany(['a', 'b', 'c'])
    expect(many).toEqual([{ id: 'a' }, { id: 'b' }, null])

    await cache.clearAll()
    expect(await cache.get('a')).toBeNull()
    expect(memory.store.size).toBe(0)
    expect(redis.store.size).toBe(0)
  })

  it('getMany backfills earlier transports', async () => {
    const memory = createRecordingTransport('memory')
    const redis = createRecordingTransport('redis')
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory, redis],
    })

    await redis.set(cache.getKey('x'), JSON.stringify({ id: 'x' }))
    const many = await cache.getMany(['x'])
    expect(many).toEqual([{ id: 'x' }])
    expect(memory.store.get(cache.getKey('x'))).toBe(JSON.stringify({ id: 'x' }))
  })

  it('fetch still invokes loader when defaultValue is configured', async () => {
    const memory = createRecordingTransport('memory')
    const defaultUser: User = { id: 'default' }
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory],
      defaultValue: defaultUser,
    })

    const loaded: User = { id: 'loaded' }
    const result = await cache.fetch('miss', async () => loaded)
    expect(result).toEqual(loaded)
    expect(await cache.get('miss')).toEqual(loaded)
  })

  it('fetch preserves falsy scalar cache hits', async () => {
    const memory = createRecordingTransport('memory')
    const cache = new SchemaCache(Type.Number(), {
      keyPrefix: 'nums',
      transports: [memory],
    })

    await cache.set('zero', 0)
    const loader = vi.fn(async () => 99)
    const result = await cache.fetch('zero', loader)
    expect(result).toBe(0)
    expect(loader).not.toHaveBeenCalled()
  })

  it('clones defaultValue so callers cannot mutate the shared instance', async () => {
    const memory = createRecordingTransport('memory')
    const defaultUser: User = { id: 'default', handle: 'x' }
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory],
      defaultValue: defaultUser,
    })

    const got = await cache.get('missing')
    expect(got).toEqual(defaultUser)
    if (got) got.handle = 'mutated'
    expect(await cache.get('missing')).toEqual({ id: 'default', handle: 'x' })
  })

  it('backfill uses source TTL rather than defaultExpirySeconds', async () => {
    const memory = createRecordingTransport('memory')
    const redis = createRecordingTransport('redis')
    const cache = new SchemaCache(userSchema, {
      keyPrefix: 'users',
      transports: [memory, redis],
      defaultExpirySeconds: 3600,
    })

    const user: User = { id: 'ttl' }
    await redis.set(cache.getKey('ttl'), JSON.stringify(user), { expirySeconds: 12 })
    await cache.get('ttl')
    expect(memory.ttls.get(cache.getKey('ttl'))).toBe(12)
  })

  it('round-trips CoerceDate fields with skipReadValidation', async () => {
    const CoerceDate = () =>
      Type.Decode(Type.Union([Type.String(), Type.Number()]), (v) => new Date(v))
    const schema = Type.Object({
      id: Type.String(),
      createdAt: CoerceDate(),
    })
    const memory = createRecordingTransport('memory')
    const cache = new SchemaCache(schema, {
      keyPrefix: 'dated',
      transports: [memory],
      skipReadValidation: true,
    })

    const createdAt = new Date('2024-06-01T12:00:00.000Z')
    await cache.set('1', { id: '1', createdAt })
    const got = await cache.get('1')
    expect(got?.id).toBe('1')
    expect(got?.createdAt).toBeInstanceOf(Date)
    expect(got?.createdAt.toISOString()).toBe(createdAt.toISOString())
  })
})
