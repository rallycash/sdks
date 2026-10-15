# `@rallycash/networks`

Product chain list shared by Rally apps. It does not read `process.env`.

`ALL_NETWORKS` is the swappable on-chain list (Arbitrum, Robinhood, Base, Solana). Hyperliquid perps is a separate family: Relay's 16-byte USDC id is not an EVM address. `getNetwork` still resolves it.

Solana's chain id here is `1399811149`. `@rallycash/sendor` quotes Solana as `792703809`.
