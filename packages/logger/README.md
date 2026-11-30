# `@rallycash/logger`

Structured console logger (`Logger`, `logger`) with an injectable `LoggerType` contract. Optional transports ship the same records to Grafana Cloud OTLP (`GrafanaLogTransport`) or to a host-supplied ingest URL (`IngestLogTransport`).

Packages that accept an optional logger should take `LoggerType` and fall back to the exported `logger` instance.

## Install

```bash
yarn add @rallycash/logger
```

## Console logger

```ts
import { Logger, logger } from '@rallycash/logger'

logger.info('ready', { request_id: 'abc' })

const appLogger = new Logger({
  service: 'my-service',
  level: 'info',
  namespace: 'checkout',
})
appLogger.warn('slow path', { duration_ms: 1200 })
const child = appLogger.spawn({ namespace: 'checkout.quote' })
```

`LoggerType` is the contract host apps inject. Metric methods (`increment`, `gauge`, `histogram`, `timing`) are no-ops on the console logger; provide your own `LoggerType` if you need StatsD/Datadog.

## Grafana Cloud OTLP

Pass `grafana` on construction. Credentials stay in the host app; this package never reads the environment.

```ts
import { Logger } from '@rallycash/logger'

const logger = new Logger({
  service: 'my-service',
  grafana: {
    otlpUrl: 'https://otlp-gateway-prod-us-east-0.grafana.net/otlp',
    instanceId: grafanaInstanceId,
    token: grafanaToken,
    service: 'my-service',
    env: 'prod',
    product: 'my-app',
  },
})

await logger.flush?.()
```

`product` is an optional low-cardinality resource attribute (any string). Call `flushAllGrafanaTransports()` on graceful shutdown.

## Host ingest

Use `ingest` when the process must not hold a Grafana token. The host injects the URL and headers (for example a session token) at flush time.

```ts
const logger = new Logger({
  ingest: {
    url: 'https://api.example.com/logs',
    headers: () => ({ authorization: `Bearer ${session}` }),
    service: 'mobile-app',
    env: 'production',
  },
})
```

`parseIngestLogBatch` validates an inbound batch and drops secret context keys (`authorization`, `password`, `access_token`, and similar). `sanitizeLoggerContext` renames reserved keys (`service`, `message`, `status`, ...) to `ctx_*` so transports can set their own.
