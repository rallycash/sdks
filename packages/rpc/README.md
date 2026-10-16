# `@rallycash/rpc`

Injected RPC helpers. Nothing in this package reads `process.env`, `Deno.env`, or `import.meta.env`. The host passes URLs, signers, and relayer calls in.

`withRpcFallback` takes `rpcUrls` and a `createClient` callback. `mode` is `sequential` (default: try URLs in order) or `race` (first success wins).

## TransactionDispatcher

Both sponsored and user-paid sends go through `TransactionDispatcher.send`. Sponsorship is `send({ sponsor: true })`. It is not a second method.

The constructor holds an RPC URL list per chain and one `sponsor` function for the app's relayer. Each `send` carries the transaction and the wallet signer, because one relayer serves transfers from different wallets.

`sponsor` does not broadcast. It returns the serialized transaction the relayer already signed, plus the related response fields. The dispatcher broadcasts that same payload by posting it to every configured URL at once and returning the first acceptance. One URL error does not fail the send, and a later URL cannot submit a different transaction. A user-paid send uses the same broadcast after `signer.signTransaction`. That signer is the wallet transport below: it returns `{ serialized }`, and the dispatcher broadcasts those bytes. There is no public client, connection, or separate sender on the constructor.

The dispatcher does not read a balance, estimate gas, or fall back from a sponsored send to a user-paid send. The relayer may already have broadcast. An "already known", "already processed", or nonce-too-low error on that rebroadcast is success, and the result uses the relayer hash or signature. A user-paid send has no prior hash, so those errors still throw.

```ts
export type Hex = `0x${string}`

export type EvmTransactionRequest = {
  chainId: number
  from: Hex
  to: Hex
  data: Hex
  value?: bigint
}

export type EvmPreparedTx = {
  vm: 'evm'
  chainId: number
  to: string
  data: string
  value?: bigint
}

export type EvmSignedTx = {
  vm: 'evm'
  chainId: number
  serialized: string
}

export type EvmSigner = {
  signTransaction(prepared: EvmPreparedTx): Promise<EvmSignedTx>
}

export type EvmSponsoredTransaction = {
  serializedTransaction: Hex
  txHash: Hex
  relayerAddress?: string
}

export type EvmSponsorInput<TSigner extends EvmSigner> = {
  transaction: EvmTransactionRequest
  signer: TSigner
}

export type EvmSponsor<TSigner extends EvmSigner> = (
  input: EvmSponsorInput<TSigner>,
) => Promise<EvmSponsoredTransaction>

export type SolanaTransactionRequest = {
  serialized: Uint8Array
}

export type SvmPreparedTx = {
  vm: 'svm'
  chainId: number
  serialized: string
}

export type SvmSignedTx = {
  vm: 'svm'
  chainId: number
  serialized: string
}

export type SolanaSigner = {
  chainId: number
  signTransaction(prepared: SvmPreparedTx): Promise<SvmSignedTx>
}

export type SolanaSponsoredTransaction = {
  serializedTransaction: Uint8Array
  signature: string
  feePayer?: string
}

export type SolanaSponsorInput<TSigner extends SolanaSigner> = {
  transaction: SolanaTransactionRequest
  signer: TSigner
}

export type SolanaSponsor<TSigner extends SolanaSigner> = (
  input: SolanaSponsorInput<TSigner>,
) => Promise<SolanaSponsoredTransaction>

export type TransactionDispatcherConfig<
  TEvmSigner extends EvmSigner = EvmSigner,
  TSolanaSigner extends SolanaSigner = SolanaSigner,
> = {
  evm?: {
    rpcUrls: readonly string[]
    sponsor?: EvmSponsor<TEvmSigner>
  }
  solana?: {
    rpcUrls: readonly string[]
    sponsor?: SolanaSponsor<TSolanaSigner>
  }
}

export type EvmDispatchRequest<TSigner extends EvmSigner = EvmSigner> = {
  chain: 'evm'
  transaction: EvmTransactionRequest
  sponsor?: boolean
  signer: TSigner
}

export type SolanaDispatchRequest<TSigner extends SolanaSigner = SolanaSigner> = {
  chain: 'solana'
  transaction: SolanaTransactionRequest
  sponsor?: boolean
  signer: TSigner
}

export type DispatchRequest<
  TEvmSigner extends EvmSigner = EvmSigner,
  TSolanaSigner extends SolanaSigner = SolanaSigner,
> = EvmDispatchRequest<TEvmSigner> | SolanaDispatchRequest<TSolanaSigner>

export type EvmDispatchResult = { chain: 'evm'; hash: Hex }
export type SolanaDispatchResult = { chain: 'solana'; signature: string }
export type DispatchResult = EvmDispatchResult | SolanaDispatchResult

export type DispatchErrorCode =
  | 'chain_not_configured'
  | 'sponsor_required'
  | 'signer_required'
  | 'submit_failed'

export class TransactionDispatchError extends Error {
  readonly code: DispatchErrorCode
  constructor(code: DispatchErrorCode, message: string, options?: { cause: unknown })
}

export class TransactionDispatcher<
  TEvmSigner extends EvmSigner = EvmSigner,
  TSolanaSigner extends SolanaSigner = SolanaSigner,
> {
  constructor(config: TransactionDispatcherConfig<TEvmSigner, TSolanaSigner>)
  send(request: EvmDispatchRequest<TEvmSigner>): Promise<EvmDispatchResult>
  send(request: SolanaDispatchRequest<TSolanaSigner>): Promise<SolanaDispatchResult>
}
```

Sponsored EVM send. The wallet can have zero native gas. `sponsor` returns the relayer payload. The dispatcher broadcasts that payload on every EVM URL.

```ts
const dispatcher = new TransactionDispatcher({
  evm: {
    rpcUrls,
    sponsor: async ({ transaction, signer }) => {
      const sponsored = await appSponsor(signer, transaction)
      return {
        serializedTransaction: sponsored.txPayload,
        txHash: sponsored.txHash,
        relayerAddress: sponsored.relayerAddress,
      }
    },
  },
  solana: {
    rpcUrls: solanaRpcUrls,
    sponsor: async ({ transaction, signer }) => {
      const sponsored = await appSponsorSolana(signer, transaction)
      return {
        serializedTransaction: sponsored.transaction,
        signature: sponsored.signature,
        feePayer: sponsored.feePayer,
      }
    },
  },
})

const submitted = await dispatcher.send({
  chain: 'evm',
  sponsor: true,
  transaction: { chainId, from, to, data, value },
  signer,
})
// submitted.chain === 'evm'
// submitted.hash
```

User-paid EVM send. `signer.signTransaction` returns `EvmSignedTx`. The dispatcher broadcasts `serialized` on every EVM URL.

```ts
const submitted = await dispatcher.send({
  chain: 'evm',
  transaction: { chainId, from, to, data },
  signer,
})
```

Sponsored Solana send. `transaction.serialized` is the unsigned transaction. `sponsor` returns the fully signed wire transaction. The dispatcher broadcasts those bytes on every Solana URL.

```ts
const submitted = await dispatcher.send({
  chain: 'solana',
  sponsor: true,
  transaction: { serialized },
  signer,
})
// submitted.chain === 'solana'
// submitted.signature
```

User-paid Solana send. `signer.signTransaction` returns `SvmSignedTx` (`serialized` is base64). The dispatcher decodes it and broadcasts those bytes on every Solana URL. `signer.chainId` is the chain id on the prepared transaction.

```ts
const submitted = await dispatcher.send({
  chain: 'solana',
  transaction: { serialized },
  signer,
})
```

`send` returns after one URL accepts the transaction. It does not wait for a receipt. The other URL posts keep running.

Failures throw `TransactionDispatchError`:

| `code` | When |
| --- | --- |
| `chain_not_configured` | `send` asked for a chain missing from the constructor, or that chain's `rpcUrls` is empty |
| `sponsor_required` | `sponsor: true` and that chain has no `sponsor` |
| `signer_required` | `send` has no signer, or a user-paid send has no `signTransaction` |
| `submit_failed` | `sponsor` or `signTransaction` threw, every URL rejected the broadcast, or the hash, signature, or serialized transaction was empty or invalid |

`submit_failed` uses the underlying error message and sets `cause` to that error.

## Wallet transports

`createEvmWalletTransport` and `createSvmWalletTransport` sign. They do not submit. The host adapts Privy, a viem wallet client, or a remote signer into the callbacks. There is one factory per VM.

```ts
import { createEvmWalletTransport } from '@rallycash/rpc'

const evmWallet = createEvmWalletTransport({
  chainId: 8453,
  address: '0xfrom',
  signTransaction: async ({ to, data, value, chainId }) => {
    const serialized = await hostSign({ to, data, value, chainId })
    return { serialized }
  },
  signTypedData: async (typedData) => hostSignTypedData(typedData),
})

const signed = await evmWallet.signTransaction({
  vm: 'evm',
  chainId: 8453,
  to: '0xto',
  data: '0x',
  value: 0n,
})
// signed is EvmSignedTx: { vm: 'evm', chainId, serialized }
```

`signTransaction` on the transport returns `EvmSignedTx`: `{ vm: 'evm', chainId: number, serialized: string }`. The callback's `signTransaction` returns `{ serialized }`. `signTypedData` returns the signature string. A chain mismatch or an empty signature throws `WalletTransportError`.

```ts
import { createSvmWalletTransport } from '@rallycash/rpc'

const svmWallet = createSvmWalletTransport({
  chainId: 792703809,
  address: solanaAddress,
  signTransaction: async ({ serialized, chainId }) => {
    const signed = await hostSign(serialized, chainId)
    return { serialized: signed }
  },
  signMessage: async (message) => hostSignMessage(message),
})

const signedSvm = await svmWallet.signTransaction({
  vm: 'svm',
  chainId: 792703809,
  serialized: 'AQID...',
})
// signedSvm is SvmSignedTx: { vm: 'svm', chainId, serialized }
```

`signMessage` returns the signature bytes. Pass either wallet as `signer` on a user-paid `TransactionDispatcher.send`. The transport still does not broadcast.
