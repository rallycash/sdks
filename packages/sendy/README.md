# `@rallycash/sendy`

Class-based swap client. Inject quote, chain, and wallet transports. The library never reads `process.env`.

```ts
import {
  RelayQuoteTransport,
  Sendy,
  ZeroExQuoteTransport,
  createEvmChainTransport,
  createEvmWalletTransport,
} from '@rallycash/sendy'

const sendy = new Sendy({
  quoters: [
    new ZeroExQuoteTransport({ apiKey: zeroExApiKey }),
    new RelayQuoteTransport({ apiKey: relayApiKey }),
  ],
  chains: [createEvmChainTransport({ chainId: 8453, publicClient })],
  hooks: {
    onSubmitted: ({ hash }) => persistSubmitted(hash),
    onFilled: (result) => persistFilled(result),
  },
})

const quote = await sendy.quote({
  tokenIn: { chainId: 8453, address: usdc, decimals: 6 },
  tokenOut: { chainId: 8453, address: weth, decimals: 18 },
  amountIn: 1_000_000n,
  taker: wallet.address,
})

const swap = await sendy.send({
  quote,
  wallet: createEvmWalletTransport({ chainId: 8453, walletClient }),
})

await swap.waitForResult()
```

- `ZeroExQuoteTransport` - same-chain EVM via `GET /swap/allowance-holder/quote`
- `RelayQuoteTransport` - cross-chain (optional same-chain) via `POST /quote/v2` and fill poll on `GET /intents/status/v3`
- Host apps pass API keys. Do not ship aggregator keys to the browser unless that is intentional.

`createEvmChainTransport` / `createEvmWalletTransport` wrap viem-like clients. `createRemoteEvmWalletTransport` sends through an injected function (for example a Privy wallet API call). The host passes the sender. The package does not read the environment or import a wallet vendor.
