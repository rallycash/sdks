# Rally Cash SDKs

Rally Cash's public SDK monorepo ([`rallycash/sdks`](https://github.com/rallycash/sdks)). Packages live in [`packages/`](packages/). Licensed under [MIT](LICENSE).

## Packages

- [`@rallycash/networks`](packages/networks/README.md) - Shared chain list: Arbitrum, Robinhood, Base, Solana, and Hyperliquid perps.
- [`@rallycash/sendor`](packages/sendor/README.md) - Inject-on-init swap client. Quote, sign, send, and wait. Quoters include 0x (EVM and Solana), Jupiter, Relay, and Definitive Flash.
- [`@rallycash/rpc`](packages/rpc/README.md) - Injected RPC URL fallback for one-shot calls. `withRpcFallback` tries an injected URL list in `sequential` mode (default) or `race`.
- [`@rallycash/numbers`](packages/numbers/README.md) - Number formatting (`NumberUtils`) and fixed-point bigint conversion (`BigIntUtils`).
- [`@rallycash/cache`](packages/cache/README.md) - Schema-typed cache (`SchemaCache`) over ordered `CacheTransport`s, plus process-local `InMemoryCacheTransport`.
- [`@rallycash/logger`](packages/logger/README.md) - Structured console logger (`Logger`, `logger`) with optional Grafana Cloud OTLP (`GrafanaLogTransport`) and host ingest (`IngestLogTransport`). `LoggerType` is the contract host apps inject.

Each package takes config on construction.

## Install

```bash
yarn add @rallycash/networks
yarn add @rallycash/sendor
yarn add @rallycash/rpc
yarn add @rallycash/numbers
yarn add @rallycash/cache
yarn add @rallycash/logger
```

## Development

Yarn 4 (see `packageManager` in [`package.json`](package.json)). Node `>=20`.

```bash
corepack enable
yarn
yarn test
yarn typecheck
yarn lint:errors
```

`build`, `lint`, `changeset`, and `release` are the other scripts in [`package.json`](package.json).

GitHub Actions: [`.github/actions.md`](.github/actions.md). Release notes for maintainers: [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).
