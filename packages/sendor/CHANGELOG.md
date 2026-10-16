# sendor

## 0.9.0

### Minor Changes

- a0d8b76: Add `TransactionDispatcher` and move `createEvmWalletTransport` and `createSvmWalletTransport` into `@rallycash/rpc`. `@rallycash/sendor` re-exports them.

### Patch Changes

- Updated dependencies [a0d8b76]
  - @rallycash/rpc@0.2.0

## 0.8.0

### Minor Changes

- 232e0c9: Land Solana swaps through Temporal. The chain transport inserts a configurable tip before sign and fans one signature out to the host's regions, with Arena's tip schedule as the default.

## 0.7.0

### Minor Changes

- 6a6c767: EVM wallets require `signTypedData` and Solana wallets require `signMessage`. Add `@rallycash/networks` for the shared product chain list.

### Patch Changes

- 2e18e3e: Add `FlashQuoteTransport` for same-chain Definitive Flash market swaps on EVM and Solana.
- e9300c6: OKX EVM quotes send `approveAmount` with `approveTransaction`, which the swap API requires.

## 0.6.2

### Patch Changes

- 827d1ea: Quotes include an ERC-20 allowance spender and amount, and OKX EVM quotes request `approveTransaction=true`.

## 0.6.1

### Patch Changes

- 69f243c: OKX quotes sign with HMAC-SHA256 without `crypto.subtle`, so React Native can quote before the proxy re-signs.

## 0.6.0

### Minor Changes

- 1f5eb26: Time each swap stage through one callback, classify landed reverts, quote Uniswap paths, and poll Relay until the destination receipt is readable.

## 0.5.0

### Minor Changes

- 52bd201: Add OkxQuoteTransport for same-chain EVM and Solana swaps.

## 0.4.1

### Patch Changes

- Publish `@rallycash/rpc` as `0.1.0`. The 0.4.0 npm tarball depended on `workspace:*` and cannot be installed.

## 0.4.0

### Minor Changes

- 6085f75: Publish `@rallycash/rpc` for injected one-shot RPC fallback, and use it from `@rallycash/sendor` chain transports.

### Patch Changes

- Updated dependencies [6085f75]
  - @rallycash/rpc@0.1.0

## 0.3.0

### Minor Changes

- 6b5c1ca: Publish the swap client as `@rallycash/sendor`. Hosts depend on `@rallycash/sendor` and import `from "@rallycash/sendor"`.

Versions through 0.2.0 were published as `@rallycash/sendy`.

## 0.2.0

### Minor Changes

- 3246338: Add createRemoteEvmWalletTransport for hosts that sign through an injected network sender.

## 0.1.0

### Minor Changes

- Publish the swap client with 0x and Relay quote transports. npm 0.0.0 is the earlier client-only cut.
