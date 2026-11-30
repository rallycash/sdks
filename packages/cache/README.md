# `@rallycash/cache`

`@rallycash/cache` provides `SchemaCache`: a schema-typed cache layered over one or more ordered `CacheTransport`s. It owns key construction, serialization, schema coercion/validation, cache-aside loading, and lock coordination; transports only store opaque strings.

Use it for named, domain-specific caches with stable payload shapes. Keep external or unstable responses behind an adapter before they enter a `SchemaCache`.

## Install

```bash
yarn add @rallycash/cache
```

Peer/runtime needs: a [TypeBox](https://github.com/sinclairzx81/typebox) schema for each cache, and at least one `CacheTransport`. This package ships `InMemoryCacheTransport`. For durable or cross-process storage, implement `CacheTransport` in the host app (Redis, SQLite, and so on) and inject it.

## Transport architecture

A cache receives an ordered transport list. The order is part of its behavior:

- Reads query transports in order; the first hit wins.
- A hit from a later transport backfills every earlier transport that missed, preserving the remaining TTL when possible.
- Writes, deletes, and prefix clears run against every transport.
- Locks use the final transport. Put the durable, cross-process transport last.

```ts
import { InMemoryCacheTransport, SchemaCache } from '@rallycash/cache'
import { Type } from 'typebox'

const activityCache = new SchemaCache(Type.Array(Type.String()), {
  keyPrefix: 'activity',
  defaultExpirySeconds: 60,
  transports: [
    new InMemoryCacheTransport({ maxKeys: 10_000 }),
    new DurableCacheTransport(), // host-owned CacheTransport
  ],
})
```

`InMemoryCacheTransport` is a fast, process-local in-memory layer. Options: `maxKeys` and `stdTTL` (seconds; `0` means no expiry). Its locks are local to one process, so it must not be the only transport when multiple replicas need to coordinate.

## Keys and operations

Every entry is stored under:

```text
Cache:{keyPrefix}:{key}
```

Callers pass the logical `{key}` only; do not repeat the cache's domain prefix in it. For example, the `activity` cache above stores `Cache:activity:user-123`.

The main operations are:

- `get` / `set` for individual values, with optional expiry and connection-error handling.
- `fetch` for cache-aside loading. Pass `lock: true` (or lock options) when concurrent misses should be coalesced through the final transport.
- `del`, `clearAll`, and `clearByKeyPrefix` for invalidation. `clearByKeyPrefix` accepts the suffix after `Cache:{keyPrefix}:`.
- `getMany`, `setMany`, and `setWithLock` where batching or conditional, lock-protected writes are needed.

Values are serialized as JSON. `SchemaCache` handles `Date` and `bigint` round-tripping according to the supplied TypeBox schema.

## Implementing `CacheTransport`

Transports move strings. They do not know about schemas.

```ts
import type { CacheTransport, LockOptions } from '@rallycash/cache'

class DurableCacheTransport implements CacheTransport {
  readonly name = 'durable'

  async get(key: string): Promise<string | null> {
    /* ... */
  }
  async set(key: string, value: string, options?: { expirySeconds?: number }): Promise<void> {
    /* ... */
  }
  async del(key: string | string[]): Promise<void> {
    /* ... */
  }
  async getMany(keys: string[]): Promise<Array<string | null>> {
    /* ... */
  }
  async setMany(
    entries: Array<{ key: string; value: string; expirySeconds?: number }>,
  ): Promise<void> {
    /* ... */
  }
  async getTtlSeconds(key: string): Promise<number | null | undefined> {
    /* remaining seconds, null if missing, undefined if no expiry */
  }
  async acquireLock(key: string, lockerId: string, opts?: LockOptions): Promise<boolean> {
    /* ... */
  }
  async releaseLock(key: string, lockerId: string): Promise<void> {
    /* ... */
  }
  async clearByPrefix(prefix: string): Promise<void> {
    /* ... */
  }
}
```

## Configuration boundary

Applications create transports and inject all configuration at their boundary. URLs, credentials, and loggers belong in app wiring, not in this package.

For an in-memory-only test, pass only `InMemoryCacheTransport`. For production multi-replica caches, append a durable transport that implements `CacheTransport`.
