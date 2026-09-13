# Rally Cash SDKs

Public TypeScript SDKs from Rally Cash. All packages live in [`packages/`](packages/) and have more detail in their individual READMEs.

GitHub: [`rallycash/sdks`](https://github.com/rallycash/sdks).

## Packages

| Package | Description |
|---------|-------------|
| [`@rallycash/sendy`](packages/sendy) | Class-based swap client with quote, chain, and wallet transports |

## Install

Consume published packages from npm:

```bash
yarn add @rallycash/sendy
```

```bash
npm install @rallycash/sendy
```

See [`packages/sendy/README.md`](packages/sendy/README.md) for API usage.

## Development

Requires Node `>=20` (see `.nvmrc`). This monorepo uses [Yarn 4](https://yarnpkg.com/) via Corepack.

```bash
git clone https://github.com/rallycash/sdks.git
cd sdks
corepack enable
yarn
```

```bash
yarn build        # build all packages
yarn typecheck    # typecheck all packages
yarn lint         # Biome lint under packages/
yarn lint:errors  # Biome errors only (CI)
yarn test         # test all packages
```

Run a script in a single workspace:

```bash
yarn workspace @rallycash/sendy build
yarn workspace @rallycash/sendy test
yarn workspace @rallycash/sendy typecheck
```

Every package is inject-on-init. Host apps pass RPC and chain config. Libraries never read `process.env`.

## Contributing

Maintainer notes for releases live in [CONTRIBUTING.md](CONTRIBUTING.md).
