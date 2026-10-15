# `@rallycash/cache`

`@rallycash/cache` provides `SchemaCache`: a schema-typed cache layered over one or more ordered `CacheTransport`s. It owns key construction, serialization, schema coercion/validation, cache-aside loading, and lock coordination; transports only store opaque strings.

Use it for named, domain-specific caches with stable payload shapes. Keep external or unstable responses behind an adapter before they enter a `SchemaCache`.

## Transport architecture

A cache receives an ordered transport list. The order is part of its behavior:

- Reads query transports in order; the first hit wins.
- A hit from a later transport backfills every earlier transport that missed, preserving the remaining TTL when possible.
- Writes, deletes, and prefix clears run against every transport.
- Locks use the final transport. Put the durable, cross-process transport last.

The usual application configuration is:

```ts
import { InMemoryCacheTransport, SchemaCache } from '@rallycash/cache'
import { RedisCacheTransport } from '@rallycash/redis'
import { Type } from 'typebox'

const activityCache = new SchemaCache(
  Type.Array(Type.String()),
  {
    keyPrefix: 'activity',
    defaultExpirySeconds: 60,
    transports: [
      new InMemoryCacheTransport({ maxKeys: 10_000 }),
      new RedisCacheTransport({ redis: redisStore }),
    ],
  }
)
```

`InMemoryCacheTransport` is a fast, process-local in-memory layer. Its locks are local to one process, so it must not be the only transport when multiple replicas need to coordinate.

`RedisCacheTransport` is implemented by `@rallycash/redis`. It provides durable storage and distributed locks through a `RedisStore`. Keeping it last gives the application the common local-memory → Redis read path and Redis-backed locking.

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

## Application registry pattern

The API keeps its cache definitions together in [`apps/api/src/stores/cache.ts`](../../apps/api/src/stores/cache.ts). That file creates a transport pair per named cache and gives each cache a stable key prefix and payload schema. The associated schemas live in [`apps/api/src/stores/cache-schemas.ts`](../../apps/api/src/stores/cache-schemas.ts).

When adding a cache:

1. Define a narrow, stable TypeBox schema in the schema registry.
2. Keep the inferred schema type aligned with the domain type. The API registry uses compile-time `AssertType` checks for this.
3. Add a named `SchemaCache` with an explicit key prefix and TTL.
4. Invalidate through that named cache rather than constructing raw Redis keys at call sites.

## Configuration boundary

This package must never read `process.env`. Applications create transports and inject all configuration at their boundary. In particular, the Redis URL and logger belong in app wiring, not in a cache schema or shared package.

For an in-memory-only test, pass only `InMemoryCacheTransport`. For production multi-replica caches, append a durable transport that implements `CacheTransport`; `@rallycash/redis` supplies the standard Redis implementation.
