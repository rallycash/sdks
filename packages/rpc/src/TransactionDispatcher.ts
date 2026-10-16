import { normalizeRpcUrlRing } from './parseRpcUrlList.js'
import type {
  EvmPreparedTx,
  EvmSignedTx,
  SvmPreparedTx,
  SvmSignedTx,
} from './wallet/types.js'

export type Hex = `0x${string}`

export type EvmTransactionRequest = {
  chainId: number
  from: Hex
  to: Hex
  data: Hex
  value?: bigint
}

export type EvmSigner = {
  signTransaction(prepared: EvmPreparedTx): Promise<EvmSignedTx>
}

/** Relayer response. The dispatcher broadcasts `serializedTransaction`. */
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
  /** Unsigned or user-signed transaction bytes. The host builds the instructions. */
  serialized: Uint8Array
}

export type SolanaSigner = {
  chainId: number
  signTransaction(prepared: SvmPreparedTx): Promise<SvmSignedTx>
}

/** Relayer response. The dispatcher broadcasts `serializedTransaction`. */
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
  /** True asks `evm.sponsor` for a serialized transaction, then broadcasts it. */
  sponsor?: boolean
  signer: TSigner
}

export type SolanaDispatchRequest<TSigner extends SolanaSigner = SolanaSigner> =
  {
    chain: 'solana'
    transaction: SolanaTransactionRequest
    /** True asks `solana.sponsor` for a serialized transaction, then broadcasts it. */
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

  constructor(
    code: DispatchErrorCode,
    message: string,
    options?: { cause: unknown },
  ) {
    super(message, options === undefined ? undefined : { cause: options.cause })
    this.name = 'TransactionDispatchError'
    this.code = code
  }
}

const HEX = /^0x[0-9a-fA-F]+$/

function requireHash(value: string): Hex {
  if (!HEX.test(value)) {
    throw new TransactionDispatchError(
      'submit_failed',
      'EVM submit returned an invalid transaction hash',
    )
  }
  return value as Hex
}

function requireSignature(value: string): string {
  const signature = value.trim()
  if (!signature) {
    throw new TransactionDispatchError(
      'submit_failed',
      'Solana submit returned an empty signature',
    )
  }
  return signature
}

function isAlreadySubmitted(error: unknown): boolean {
  const message = (
    error instanceof Error ? error.message : String(error)
  ).toLowerCase()
  return (
    message.includes('already known') ||
    message.includes('already processed') ||
    message.includes('already been processed') ||
    message.includes('nonce too low')
  )
}

function asSubmitError(error: unknown): TransactionDispatchError {
  if (error instanceof TransactionDispatchError) return error
  const message =
    error instanceof Error && error.message
      ? error.message
      : 'Transaction submit failed'
  return new TransactionDispatchError('submit_failed', message, {
    cause: error,
  })
}

function configuredUrls(urls: readonly string[] | undefined): string[] {
  return normalizeRpcUrlRing(...(urls ?? []))
}

/**
 * @description One submit path for EVM and Solana. The constructor holds RPC URL lists and one sponsor function. Each send carries the wallet signer.
 */
export class TransactionDispatcher<
  TEvmSigner extends EvmSigner = EvmSigner,
  TSolanaSigner extends SolanaSigner = SolanaSigner,
> {
  constructor(
    private readonly config: TransactionDispatcherConfig<
      TEvmSigner,
      TSolanaSigner
    >,
  ) {}

  send(request: EvmDispatchRequest<TEvmSigner>): Promise<EvmDispatchResult>
  send(
    request: SolanaDispatchRequest<TSolanaSigner>,
  ): Promise<SolanaDispatchResult>
  async send(
    request: DispatchRequest<TEvmSigner, TSolanaSigner>,
  ): Promise<DispatchResult> {
    if (request.chain === 'evm') return this.sendEvm(request)
    return this.sendSolana(request)
  }

  private async sendEvm(
    request: EvmDispatchRequest<TEvmSigner>,
  ): Promise<EvmDispatchResult> {
    const evm = this.config.evm
    const rpcUrls = configuredUrls(evm?.rpcUrls)
    if (!evm || rpcUrls.length === 0) {
      throw new TransactionDispatchError(
        'chain_not_configured',
        'EVM is not configured',
      )
    }
    if (request.signer == null) {
      throw new TransactionDispatchError(
        'signer_required',
        'EVM send requires a signer',
      )
    }
    try {
      if (request.sponsor) {
        if (!evm.sponsor) {
          throw new TransactionDispatchError(
            'sponsor_required',
            'EVM sponsorship is not configured',
          )
        }
        const prepared = await evm.sponsor({
          transaction: request.transaction,
          signer: request.signer,
        })
        const serialized = requireHash(prepared.serializedTransaction)
        const knownHash = requireHash(prepared.txHash)
        const hash = await broadcastEvm(rpcUrls, serialized, knownHash)
        return { chain: 'evm', hash }
      }
      if (typeof request.signer.signTransaction !== 'function') {
        throw new TransactionDispatchError(
          'signer_required',
          'EVM send requires signTransaction',
        )
      }
      const signed = await request.signer.signTransaction({
        vm: 'evm',
        chainId: request.transaction.chainId,
        to: request.transaction.to,
        data: request.transaction.data,
        ...(request.transaction.value !== undefined
          ? { value: request.transaction.value }
          : {}),
      })
      const serialized = requireHash(signed.serialized)
      const hash = await broadcastEvm(rpcUrls, serialized)
      return { chain: 'evm', hash }
    } catch (error) {
      throw asSubmitError(error)
    }
  }

  private async sendSolana(
    request: SolanaDispatchRequest<TSolanaSigner>,
  ): Promise<SolanaDispatchResult> {
    const solana = this.config.solana
    const rpcUrls = configuredUrls(solana?.rpcUrls)
    if (!solana || rpcUrls.length === 0) {
      throw new TransactionDispatchError(
        'chain_not_configured',
        'Solana is not configured',
      )
    }
    if (request.signer == null) {
      throw new TransactionDispatchError(
        'signer_required',
        'Solana send requires a signer',
      )
    }
    if (
      !(request.transaction.serialized instanceof Uint8Array) ||
      request.transaction.serialized.length === 0
    ) {
      throw new TransactionDispatchError(
        'submit_failed',
        'Solana transaction bytes are empty',
      )
    }
    try {
      if (request.sponsor) {
        if (!solana.sponsor) {
          throw new TransactionDispatchError(
            'sponsor_required',
            'Solana sponsorship is not configured',
          )
        }
        const prepared = await solana.sponsor({
          transaction: request.transaction,
          signer: request.signer,
        })
        if (
          !(prepared.serializedTransaction instanceof Uint8Array) ||
          prepared.serializedTransaction.length === 0
        ) {
          throw new TransactionDispatchError(
            'submit_failed',
            'Solana sponsor returned empty transaction bytes',
          )
        }
        const signature = await broadcastSolana(
          rpcUrls,
          prepared.serializedTransaction,
          requireSignature(prepared.signature),
        )
        return { chain: 'solana', signature }
      }
      if (
        typeof request.signer.signTransaction !== 'function' ||
        typeof request.signer.chainId !== 'number' ||
        request.signer.chainId <= 0
      ) {
        throw new TransactionDispatchError(
          'signer_required',
          'Solana send requires signTransaction',
        )
      }
      const signed = await request.signer.signTransaction({
        vm: 'svm',
        chainId: request.signer.chainId,
        serialized: bytesToBase64(request.transaction.serialized),
      })
      const signedBytes = base64ToBytes(signed.serialized)
      if (signedBytes.length === 0) {
        throw new TransactionDispatchError(
          'submit_failed',
          'Solana signer returned empty transaction bytes',
        )
      }
      const signature = await broadcastSolana(rpcUrls, signedBytes)
      return { chain: 'solana', signature }
    } catch (error) {
      throw asSubmitError(error)
    }
  }
}

async function broadcastEvm(
  rpcUrls: readonly string[],
  serializedTransaction: Hex,
  knownHash?: Hex,
): Promise<Hex> {
  return firstAccepted(
    rpcUrls.map(
      (rpcUrl) => () =>
        sendEvmRawTransaction(rpcUrl, serializedTransaction).then(requireHash),
    ),
    knownHash,
  )
}

async function broadcastSolana(
  rpcUrls: readonly string[],
  serializedTransaction: Uint8Array,
  knownSignature?: string,
): Promise<string> {
  const payload = bytesToBase64(serializedTransaction)
  return firstAccepted(
    rpcUrls.map(
      (rpcUrl) => () =>
        sendSolanaTransaction(rpcUrl, payload).then(requireSignature),
    ),
    knownSignature,
  )
}

/**
 * Posts the same payload to every URL. The first acceptance wins.
 * Other URLs keep going. One failure does not fail the send.
 * A sponsored rebroadcast that is already known counts as acceptance.
 */
function firstAccepted<T>(
  tasks: Array<() => Promise<T>>,
  alreadySubmitted?: T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let pending = tasks.length
    let firstError: unknown
    let settled = false
    const finish = (value: T) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const fail = (error: unknown) => {
      if (settled) return
      if (alreadySubmitted !== undefined && isAlreadySubmitted(error)) {
        finish(alreadySubmitted)
        return
      }
      if (firstError === undefined) firstError = error
      pending -= 1
      if (pending === 0) {
        settled = true
        reject(firstError ?? new Error('Transaction submit failed'))
      }
    }
    for (const task of tasks) {
      task().then(finish, fail)
    }
  })
}

async function sendEvmRawTransaction(
  rpcUrl: string,
  serializedTransaction: Hex,
): Promise<string> {
  const result = await jsonRpc(rpcUrl, 'eth_sendRawTransaction', [
    serializedTransaction,
  ])
  if (typeof result !== 'string') {
    throw new Error('eth_sendRawTransaction did not return a hash')
  }
  return result
}

async function sendSolanaTransaction(
  rpcUrl: string,
  serializedTransaction: string,
): Promise<string> {
  const result = await jsonRpc(rpcUrl, 'sendTransaction', [
    serializedTransaction,
    { encoding: 'base64', skipPreflight: true, maxRetries: 0 },
  ])
  if (typeof result !== 'string') {
    throw new Error('sendTransaction did not return a signature')
  }
  return result
}

async function jsonRpc(
  rpcUrl: string,
  method: string,
  params: unknown[],
): Promise<unknown> {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const text = await response.text()
  let body: unknown
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {
    body = undefined
  }
  if (typeof body === 'object' && body !== null && 'error' in body && body.error != null) {
    throw new Error(rpcErrorMessage(body.error))
  }
  if (!response.ok) {
    throw new Error(text.trim() || `RPC HTTP ${response.status}`)
  }
  if (typeof body !== 'object' || body === null) {
    throw new Error('RPC response was not an object')
  }
  if (!('result' in body)) {
    throw new Error('RPC response missing result')
  }
  return body.result
}

function rpcErrorMessage(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string' &&
    error.message
  ) {
    return error.message
  }
  return 'RPC error'
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return globalThis.btoa(binary)
}

function base64ToBytes(serialized: string): Uint8Array {
  const binary = globalThis.atob(serialized)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
