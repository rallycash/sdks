# `@rallycash/sendor`

Install with `yarn add @rallycash/sendor` (or `npm install @rallycash/sendor`).

Class-based swap client. Inject quote, chain, and wallet transports. The library never reads `process.env`.

Wallets only sign. Chains send. `Sendor` quotes, calls `signTransaction`, calls `sendTransaction`, then `waitForSwapResult`. Solana 0x compiles its versioned transaction with the RPC already on the registered SVM chain transport.

## `new Sendor({ chains, quoters })`

```ts
import {
  FlashQuoteTransport,
  JupiterQuoteTransport,
  RelayQuoteTransport,
  Sendor,
  SOLANA_CHAIN_ID,
  UniswapQuoteTransport,
  ZeroExQuoteTransport,
  createEvmChainTransport,
  createSvmChainTransport,
} from "@rallycash/sendor"

const sendor = new Sendor({
  chains: [
    createEvmChainTransport({
      chainId: 8453,
      rpcUrls: ["https://mainnet.base.org"],
    }),
    createSvmChainTransport({
      chainId: SOLANA_CHAIN_ID,
      rpcUrls: ["https://api.mainnet-beta.solana.com"],
    }),
  ],
  quoters: [
    new ZeroExQuoteTransport({ apiKey: zeroExApiKey }),
    new FlashQuoteTransport({ apiKey: flashApiKey, solanaRpcUrl }),
    new JupiterQuoteTransport({ apiKey: jupiterApiKey }),
    new RelayQuoteTransport({ apiKey: relayApiKey }),
    new UniswapQuoteTransport({ paths, publicClient }),
  ],
})
```

`SendorConfig`:

```ts
{
  quoters: QuoteTransport[]
  chains: ChainTransport[]
  defaultWallet?: WalletTransport
  hooks?: SwapHooks
}
```

## `quote`

```ts
const quote = await sendor.quote({
  tokenIn: { chainId: 8453, address: usdc, decimals: 6 },
  tokenOut: { chainId: 8453, address: weth, decimals: 18 },
  amountIn: 1_000_000n,
  taker: evmWallet.address,
  slippageBps: 50,
})
```

`QuoteRequest`:

```ts
{
  tokenIn: { chainId: number; address: string; decimals: number }
  tokenOut: { chainId: number; address: string; decimals: number }
  amountIn: bigint
  taker?: string
  slippageBps?: number
}
```

Same-chain `Quote`:

```ts
{
  kind: "same-chain"
  source: "0x" | "jupiter" | string
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  expectedAmountOut: bigint
  originChainId: number
  originVm: "evm" | "svm"
  prepared:
    | { vm: "evm"; chainId: number; to: string; data?: string; value?: bigint }
    | { vm: "svm"; chainId: number; serialized: string }
  timings?: {
    requestedAt?: number
    quotePreparedAt?: number
    transactionPreparedAt?: number
  }
}
```

Cross-chain `Quote` adds `destinationChainId`, `destinationVm`, and `waitForFill`. `expectedAmountOut` is the quoter's estimate. The settled `amountOut` on a same-chain success is parsed from the confirmed transaction. `timings` is set by `Sendor.quote`: `requestedAt` when the quote starts, `quotePreparedAt` when the winning quoter returns, and `transactionPreparedAt` when that quote has a prepared transaction.

## `send`

```ts
const swap = await sendor.send({
  quote,
  wallet: evmWallet,
})
```

`ExecutedSwap`:

```ts
{
  hash: string
  quote: Quote
  sentAt: number
  timings: SwapTimings
  waitForConfirmation: (options?: {
    timeout?: number
    poll?: { intervalMs?: number; maxIntervalMs?: number }
  }) => Promise<SwapConfirmation>
  waitForSwapResult: () => Promise<SwapResult>
}
```

`sentAt` is the millisecond timestamp from when `sendTransaction` finished. It is the same number as `timings.submittedAt`. `timings` also keeps the quote stamps and adds `signedAt`.

`hooks.onSwapEvent` receives one event per stage:

```ts
{
  stage: "requested" | "quoted" | "prepared" | "signed" | "submitted" | "confirmed" | "filled"
  status: "ok" | "failed"
  at: number
  quote?: Quote
  hash?: string
  error?: unknown
}
```

A success emits each stage once, in that order, with `status: "ok"`. A failure emits that prefix, then one `failed` on the stage that stopped, then nothing further. Same-chain `confirmed` and `filled` fire back to back. Cross-chain waits between them. `at` is captured before the callback runs. Constructor and per-send listeners both run, constructor first. `SuccessResult.filledAt` is the `filled` stamp.

`SwapConfirmation`:

```ts
{
  txReceipt: TxReceipt
  confirmedAt: number
}
```

`confirmedAt` is the millisecond timestamp when the receipt or signature was observed, including a reverted landing. `hash` is the origin transaction hash (EVM) or signature (Solana). `TxReceipt` is `EvmTxReceipt | SvmTxReceipt` (fields below). `SwapResult` is `SuccessResult | FailedResult`. Landed failures (`TransactionReverted`, `SlippageExceeded`, `OutOfGas`, `InsufficientBalance`, `TransactionDropped`) resolve from `waitForSwapResult` as `FailedResult` and are not thrown. `send()` throws `SwapPreparationFailed` when the wallet, chain, or signed payload is invalid before broadcast. `waitForConfirmation({ timeout })` throws `TransactionTimeout` when the wait exceeds `timeout` milliseconds. That timeout is not a `FailedResult`. Omit `timeout` to wait until the transaction lands.

## `createEvmChainTransport`

The chain broadcasts a signed transaction. It does not sign. Pass `rpcUrls`. Send and receipt wait race that list.

```ts
import { createEvmChainTransport } from "@rallycash/sendor"

const chain = createEvmChainTransport({
  chainId: 8453,
  rpcUrls: ["https://mainnet.base.org"],
})

const sent = await chain.sendTransaction({
  vm: "evm",
  chainId: 8453,
  serialized: "0x02f8...",
})
```

`sendTransaction` returns `{ hash: string }`.

`waitForTransaction(hash, options?)` returns `EvmTxReceipt`. Each attempt calls `eth_getTransactionReceipt` through the same race fallback. Missing receipts wait 200ms, then 400ms, doubling until 4s. `options.poll.intervalMs` and `options.poll.maxIntervalMs` override that start and cap. `options.timeout` is the millisecond deadline.

```ts
const receipt = await chain.waitForTransaction(sent.hash, {
  timeout: 60_000,
  poll: { intervalMs: 200, maxIntervalMs: 4_000 },
})
```

`EvmTxReceipt`:

```ts
{
  chainType: "evm"
  hash: string
  chainId: number
  status: "success" | "reverted"
  blockNumber: bigint
  gasUsed: bigint
  gasLimit?: bigint
  logs: ReadonlyArray<{
    address?: string | null
    topics?: ReadonlyArray<string | null> | null
    data?: string | null
  }>
}
```

## `createEvmWalletTransport`

The wallet signs. It does not submit.

```ts
import { createEvmWalletTransport } from "@rallycash/sendor"

const wallet = createEvmWalletTransport({
  chainId: 8453,
  walletClient,
  address: "0xfrom",
})

const signed = await wallet.signTransaction({
  vm: "evm",
  chainId: 8453,
  to: "0xto",
  data: "0x",
  value: 0n,
})
```

`signTransaction` returns `EvmSignedTx`:

```ts
{
  vm: "evm"
  chainId: number
  serialized: string
}
```

`address` falls back to `walletClient.account.address` when omitted. `signTypedData` is required. An EVM wallet is `EvmWalletTransport`.

## `createRemoteEvmWalletTransport`

The host callback signs and returns the serialized transaction. It does not submit.

```ts
import { createRemoteEvmWalletTransport } from "@rallycash/sendor"

const wallet = createRemoteEvmWalletTransport({
  chainId: 8453,
  address: "0xfrom",
  signTransaction: async ({ to, data, value, chainId }) => {
    const serialized = await hostSign({ to, data, value, chainId })
    return { serialized }
  },
  signTypedData: async (typedData) => hostSignTypedData(typedData),
})

const signed = await wallet.signTransaction({
  vm: "evm",
  chainId: 8453,
  to: "0xto",
  data: "0x",
})
```

Same `EvmSignedTx` as `createEvmWalletTransport`: `{ vm: "evm", chainId, serialized }`. `signTypedData` is required.

## `createSvmChainTransport`

`@solana/kit` RPC. Pass `rpcUrls`. Send and signature confirmation race that list. Other reads try the URLs in order. The chain sends the signed transaction and, after confirmation, loads the `jsonParsed` transaction used to parse `amountOut`.

```ts
import { SOLANA_CHAIN_ID, createSvmChainTransport } from "@rallycash/sendor"

const chain = createSvmChainTransport({
  chainId: SOLANA_CHAIN_ID,
  rpcUrls: ["https://api.mainnet-beta.solana.com"],
})

const sent = await chain.sendTransaction({
  vm: "svm",
  chainId: SOLANA_CHAIN_ID,
  serialized: "AQID...",
})
```

`sendTransaction` returns `{ hash: string }` where `hash` is the Solana signature.

`waitForTransaction(signature, options?)` returns `SvmTxReceipt`. Solana keeps its own poll interval. `options.timeout` still stops that poll and rejects with `TransactionTimeout`.

`SvmTxReceipt`:

```ts
{
  chainType: "svm"
  signature: string
  chainId: number
  slot: number
  confirmationStatus: "processed" | "confirmed" | "finalized"
  transaction: {
    meta?: {
      fee?: number
      err?: unknown
      preBalances?: readonly number[]
      postBalances?: readonly number[]
      preTokenBalances?: ReadonlyArray<{
        mint?: string
        owner?: string
        uiTokenAmount?: { amount?: string }
      }>
      postTokenBalances?: ReadonlyArray<{
        mint?: string
        owner?: string
        uiTokenAmount?: { amount?: string }
      }>
    }
    transaction?: {
      message?: { accountKeys?: ReadonlyArray<{ pubkey?: string }> }
    }
  } | null
}
```

## `createSvmWalletTransport`

The injected signer signs with `@solana/kit` (or any host signer) and returns the signed bytes. The host does not pass a submit function.

```ts
import { SOLANA_CHAIN_ID, createSvmWalletTransport } from "@rallycash/sendor"

const wallet = createSvmWalletTransport({
  chainId: SOLANA_CHAIN_ID,
  address: solanaAddress,
  signTransaction: async ({ serialized, chainId }) => {
    const signed = await hostSign(serialized, chainId)
    return { serialized: signed }
  },
  signMessage: async (message) => hostSignMessage(message),
})

const signed = await wallet.signTransaction({
  vm: "svm",
  chainId: SOLANA_CHAIN_ID,
  serialized: "AQID...",
})
```

`signMessage` is required. A Solana wallet is `SvmWalletTransport`. Flash orders Ed25519-sign the order message and return the 64-byte signature.

`signTransaction` returns `SvmSignedTx`:

```ts
{
  vm: "svm"
  chainId: number
  serialized: string
}
```

## `UniswapQuoteTransport`

Same-chain EVM quotes for injected Uniswap paths. Paths may be different pairs. `supports` is true when at least one path matches the request tokenIn, tokenOut, and chain. `quote` simulates only those paths and keeps the highest `expectedAmountOut`. This is not an aggregator HTTP API. `publicClient` is injected and runs the Universal Router simulation. Addresses live in `UNISWAP_CHAIN_CONTRACTS` (Base `8453`: Universal Router, Permit2, wrapped native). A chain missing from that map is not quoted.

```ts
import { UniswapQuoteTransport, UNISWAP_CHAIN_CONTRACTS } from "@rallycash/sendor"

const quoter = new UniswapQuoteTransport({
  paths: [
    {
      chainId: 8453,
      tokenIn: usdc,
      tokenOut: weth,
      hops: [{ protocol: "UNIV3", tokenIn: usdc, tokenOut: weth, fee: 500 }],
    },
  ],
  publicClient,
  slippageBps: 50,
})

UNISWAP_CHAIN_CONTRACTS[8453].universalRouter
```

`UniswapSwapPath`:

```ts
{
  chainId: number
  tokenIn: string
  tokenOut: string
  hops: {
    protocol: "UNIV2" | "UNIV3" | "UNIV4"
    tokenIn: string
    tokenOut: string
    fee?: number | null
    tickSpacing?: number | null
    hooks?: string | null
    poolId?: string | null
  }[]
}
```

## `ZeroExQuoteTransport`

EVM quotes use `GET /swap/allowance-holder/quote` and return the transaction in the response. Solana (`792703809`) posts `/solana/swap-instructions`. `Sendor` compiles that into a versioned transaction with the SVM chain transport RPC. There is no `svmRpc` argument. A missing SVM chain throws `SendorNoChainError`.

```ts
import { ZeroExQuoteTransport } from "@rallycash/sendor"

const quoter = new ZeroExQuoteTransport({
  apiKey: zeroExApiKey,
  slippageBps: 50,
})

const quote = await sendor.quote({
  tokenIn: { chainId: 8453, address: usdc, decimals: 6 },
  tokenOut: { chainId: 8453, address: weth, decimals: 18 },
  amountIn: 1_000_000n,
  taker: "0xfrom",
})
```

Same-chain quote fields:

```ts
{
  kind: "same-chain"
  source: "0x"
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  expectedAmountOut: bigint
  originChainId: number
  originVm: "evm" | "svm"
  prepared:
    | { vm: "evm"; chainId: number; to: string; data?: string; value?: bigint }
    | { vm: "svm"; chainId: number; serialized: string }
}
```

## `JupiterQuoteTransport`

Solana only. `GET /order` returns a compiled base64 transaction. No RPC argument.

```ts
import { JupiterQuoteTransport } from "@rallycash/sendor"

const quoter = new JupiterQuoteTransport({
  apiKey: jupiterApiKey,
  slippageBps: 50,
})

const quote = await sendor.quote({
  tokenIn: { chainId: 792703809, address: solUsdcMint, decimals: 6 },
  tokenOut: { chainId: 792703809, address: wsolMint, decimals: 9 },
  amountIn: 1_000_000n,
  taker: solanaAddress,
})
```

```ts
{
  kind: "same-chain"
  source: "jupiter"
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  expectedAmountOut: bigint
  originChainId: 792703809
  originVm: "svm"
  prepared: { vm: "svm"; chainId: 792703809; serialized: string }
}
```

## `FlashQuoteTransport`

Same-chain market swaps through Definitive Flash (`POST /quote`, then `POST /order`). EVM orders sign EIP-712 typed data. Solana orders Ed25519-sign `svm.orderMessage`. `waitForFill` polls `GET /orders/{orderId}` until the order is filled and reads the received amount from `filled.contraAmount`.

`apiKey` is injected. A Solana quote that returns token-account, wrap, or delegation instructions also needs `solanaRpcUrl`: those instructions are compiled, signed by the funder, and broadcast before the order. Solana `setupTxs` are signed and posted to `POST /setup-transaction`. A `pending` setup is confirmed on `solanaRpcUrl` before the order is submitted.

When `allowance` is set, approve that spender for `amount` before `send`. Native EVM gas is `0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee`; the wrap transaction is signed and submitted inside `executeOrigin`. Native SOL is the system address `11111111111111111111111111111111`, quoted as wSOL with `svmUseNativeSOL`. The wSOL mint alone spends an existing wSOL balance.

```ts
import { FlashQuoteTransport, SOLANA_CHAIN_ID } from "@rallycash/sendor"

const quoter = new FlashQuoteTransport({
  apiKey: flashApiKey,
  solanaRpcUrl,
  slippageBps: 50,
})

const quote = await sendor.quote({
  tokenIn: { chainId: 8453, address: usdc, decimals: 6 },
  tokenOut: { chainId: 8453, address: weth, decimals: 18 },
  amountIn: 1_000_000n,
  taker: "0xfrom",
})
```

```ts
{
  kind: "same-chain"
  source: "flash"
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  expectedAmountOut: bigint
  originChainId: number
  originVm: "evm" | "svm"
  allowance: { spender: string; amount: bigint } | null
  prepared:
    | { vm: "evm"; chainId: number; to: string; data?: string; value?: bigint }
    | { vm: "svm"; chainId: number; serialized: string }
  waitForFill: (input: { originHash: string }) => Promise<SwapResult>
}
```

## `RelayQuoteTransport`

EVM-origin cross-chain quotes. `waitForFill` polls Relay until a destination hash exists. Relay's status payload has no transfer logs or token balances, so that path's `amountOut` stays `expectedAmountOut`.

```ts
import { RelayQuoteTransport } from "@rallycash/sendor"

const quoter = new RelayQuoteTransport({ apiKey: relayApiKey })

const quote = await sendor.quote({
  tokenIn: { chainId: 8453, address: usdc, decimals: 6 },
  tokenOut: { chainId: 792703809, address: solUsdcMint, decimals: 6 },
  amountIn: 1_000_000n,
  taker: "0xfrom",
})
```

```ts
{
  kind: "cross-chain"
  source: "relay"
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  expectedAmountOut: bigint
  originChainId: number
  originVm: "evm"
  destinationChainId: number
  destinationVm: "evm" | "svm"
  prepared: { vm: "evm"; chainId: number; to: string; data?: string; value?: bigint }
  waitForFill: (input: { originHash: string }) => Promise<SwapResult>
}
```

## `waitForSwapResult`

```ts
const result = await swap.waitForSwapResult()
```

`SwapResult` is `EvmSwapResult | SvmSwapResult | FailedResult`. Same-chain `amountOut` is the wallet's net received amount on the confirmed transaction: ERC-20 `Transfer` logs on EVM (received minus sent), or the Solana balance change for `tokenOut` (native lamports include the fee add-back; SPL uses pre/post token amounts). `FailedResult` has no `amountOut`.

EVM `SuccessResult`:

```ts
{
  chainType: "evm",
  status: "success",
  quote,
  amountIn: 1000000n,
  amountOut: 500000000000000000n,
  chainId: 8453,
  transactionId: "0xabc",
  hash: "0xabc",
  blockNumber: 12345678n,
  gasUsed: 21000n,
  txReceipt: {
    chainType: "evm",
    hash: "0xabc",
    chainId: 8453,
    status: "success",
    blockNumber: 12345678n,
    gasUsed: 21000n,
    logs: [
      {
        address: "0xweth",
        topics: [
          "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
          "0x000000000000000000000000pool",
          "0x000000000000000000000000wallet",
        ],
        data: "0x06f05b59d3b20000",
      },
    ],
  },
}
```

SVM `SuccessResult`:

```ts
{
  chainType: "svm",
  status: "success",
  quote,
  amountIn: 1000000n,
  amountOut: 900n,
  chainId: 792703809,
  transactionId: "5j7s6NiJS3JAkvpf",
  signature: "5j7s6NiJS3JAkvpf",
  slot: 1234,
  confirmationStatus: "confirmed",
  txReceipt: {
    chainType: "svm",
    signature: "5j7s6NiJS3JAkvpf",
    chainId: 792703809,
    slot: 1234,
    confirmationStatus: "confirmed",
    transaction: {
      meta: {
        fee: 5000,
        preTokenBalances: [
          { mint: "EPjF...", owner: "So111...", uiTokenAmount: { amount: "100" } },
        ],
        postTokenBalances: [
          { mint: "EPjF...", owner: "So111...", uiTokenAmount: { amount: "1000" } },
        ],
      },
      transaction: {
        message: { accountKeys: [{ pubkey: "So111..." }] },
      },
    },
  },
}
```

`FailedResult` (reverted EVM receipt, failed Solana program, or a dropped transaction). `txReceipt` is present only when the chain returned one. There is no `amountOut`. A landed revert is `TransactionReverted`, unless that revert is slippage (`SlippageExceeded`), out of gas (`OutOfGas`), or an insufficient token balance (`InsufficientBalance`). A confirmation timeout throws `TransactionTimeout` instead.

```ts
import {
  InsufficientBalance,
  OutOfGas,
  SlippageExceeded,
  SwapPreparationFailed,
  TransactionDropped,
  TransactionReverted,
  TransactionTimeout,
} from "@rallycash/sendor"

try {
  await sendor.send({ quote, wallet })
} catch (error) {
  if (SwapPreparationFailed.matchesError(error)) {
    error.message // "swap preparation failed: send requires a wallet transport"
    error.cause // SendorNoWalletError, SendorNoChainError, or the signed-payload error
  }
}

try {
  await swap.waitForConfirmation({ timeout: 60_000 })
} catch (error) {
  if (TransactionTimeout.matchesError(error)) {
    error.txHash
    error.message // includes the original timeout string
    error.cause // the original timeout error
  }
}

const failed = await swap.waitForSwapResult()
// {
//   status: "failed",
//   quote,
//   chainId: 8453,
//   transactionId: "0xabc",
//   error: TransactionReverted,
//   txReceipt: {
//     chainType: "evm",
//     hash: "0xabc",
//     chainId: 8453,
//     status: "reverted",
//     blockNumber: 12345678n,
//     gasUsed: 21000n,
//     logs: [],
//   },
// }

if (failed.status === "failed" && TransactionReverted.matchesError(failed.error)) {
  failed.error.txHash // "0xabc"
  failed.error.message // "transaction 0xabc reverted", plus the revert string when the receipt has one
  failed.error.reason // null, or the parsed revert string when the receipt has one
}
```

The same `matchesError()` check works for the other landed failures on `FailedResult`:

- `SlippageExceeded` when the filled amount is under the quote minimum, the revert reason is slippage (Universal Router `V2TooLittleReceived` / `V3TooLittleReceived` / `V4TooLittleReceived`, 0x `TooMuchSlippage`), or a landed Solana instruction fails with custom code 6001 (Jupiter / Arena), 6010 (OKX min return), or 6018 (Raydium CLMM), or a Solana log mentions slippage (`reason`, `expectedMinAmountOut`, `quotedAmountOut`, `amountOut`)
- `OutOfGas` when an EVM revert has no earlier failure and `gasUsed / gasLimit >= 0.95` (`txHash`, `gasUsed`, `gasLimit`). `gasLimit` comes from `eth_getTransaction` after the receipt
- `InsufficientBalance` when a known ERC-20 balance or allowance revert matches, when the taker's `tokenIn` balance at the revert block is below `amountIn`, or when a Solana log or instruction error reports insufficient funds or insufficient lamports (`txHash`, `reason`, `balance`, `amountIn`)
- `TransactionDropped` when the transaction is gone from the mempool (`txHash`)

Each of those errors keeps the underlying message in `error.message` and sets `error.cause` when there was an original error.

`SendorTransportError` remains for transport failures that are not a revert, drop, timeout, slippage, out of gas, or insufficient balance. A dropped confirmation leaves `txReceipt` unset.
