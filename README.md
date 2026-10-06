# Rally Cash SDKs

Public TypeScript SDKs from Rally Cash. All packages live in [`packages/`](packages/) and have more detail in their individual READMEs.

GitHub: [`rallycash/sdks`](https://github.com/rallycash/sdks).

## Packages

| Package | Description |
|---------|-------------|
| [`@rallycash/sendor`](packages/sendor) | Class-based swap client with 0x (EVM and Solana), Jupiter, and Relay |

## Install

Consume published packages from npm:

```bash
yarn add @rallycash/sendor
```

```bash
npm install @rallycash/sendor
```

```ts
import {
  JupiterQuoteTransport,
  Sendor,
  SOLANA_CHAIN_ID,
  ZeroExQuoteTransport,
  createSvmChainTransport,
  createSvmWalletTransport,
} from "@rallycash/sendor"

const chain = createSvmChainTransport({
  chainId: SOLANA_CHAIN_ID,
  rpc: solanaRpcUrl,
})

const sendor = new Sendor({
  quoters: [
    new ZeroExQuoteTransport({ apiKey: zeroExApiKey }),
    new JupiterQuoteTransport({ apiKey: jupiterApiKey }),
  ],
  chains: [chain],
})

const swap = await sendor.send({
  quote,
  wallet: createSvmWalletTransport({
    chainId: SOLANA_CHAIN_ID,
    address: solanaAddress,
    signTransaction: async ({ serialized, chainId }) => {
      const signed = await hostSign(serialized, chainId)
      return { serialized: signed }
    },
  }),
})

const result = await swap.waitForSwapResult()
```

`waitForSwapResult()` is `SuccessResult | FailedResult`. Same-chain `amountOut` is parsed from the confirmed transaction, and each success includes `txReceipt`.

See [`packages/sendor/README.md`](packages/sendor/README.md) for each method and the full result objects.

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
yarn workspace @rallycash/sendor build
yarn workspace @rallycash/sendor test
yarn workspace @rallycash/sendor typecheck
```

Every package is inject-on-init. Host apps pass RPC and chain config. Libraries never read `process.env`.

## Contributing

Maintainer notes for releases live in [CONTRIBUTING.md](CONTRIBUTING.md).
