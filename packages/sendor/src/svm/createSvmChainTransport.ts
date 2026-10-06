import { address, createSolanaRpc, signature, type Base64EncodedWireTransaction } from '@solana/kit'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import type { ChainTransport, SignedTx, SvmTxReceipt } from '../types.js'
import { SOLANA_CHAIN_ID } from './solanaChainId.js'
import type { SvmRpcLike } from './svmRpc.js'
import type { SvmParsedTransaction } from './svmTransaction.js'

const DEFAULT_POLL_INTERVAL_MS = 2_000
const DEFAULT_POLL_MAX_ATTEMPTS = 30

export type { SvmRpcLike } from './svmRpc.js'

function rpcFromUrl(clusterUrl: string): SvmRpcLike {
  const rpc = createSolanaRpc(clusterUrl)
  return {
    getLatestBlockhash(config) {
      return {
        send: () => rpc.getLatestBlockhash(config).send(),
      }
    },
    getSignatureStatuses(signatures, config) {
      return {
        send: () =>
          rpc
            .getSignatureStatuses(
              signatures.map((value) => signature(value)),
              config,
            )
            .send(),
      }
    },
    getMultipleAccounts(addresses, config) {
      return {
        send: async () => {
          const response = await rpc
            .getMultipleAccounts(
              addresses.map((value) => address(value)),
              { encoding: 'base64' },
            )
            .send()
          return {
            value: response.value.map((account) => {
              if (!account) return null
              const data = account.data
              if (!Array.isArray(data) || typeof data[0] !== 'string') {
                throw new SendorTransportError(
                  'svm',
                  'getMultipleAccounts did not return base64 account data',
                )
              }
              return { data: [data[0], 'base64'] as const }
            }),
          }
        },
      }
    },
    sendTransaction(encodedTransaction) {
      return {
        send: () =>
          rpc
            .sendTransaction(encodedTransaction as Base64EncodedWireTransaction, {
              encoding: 'base64',
            })
            .send(),
      }
    },
    getTransaction(txSignature) {
      return {
        send: () => fetchParsedTransaction(clusterUrl, txSignature),
      }
    },
  }
}

async function fetchParsedTransaction(
  clusterUrl: string,
  txSignature: string,
): Promise<SvmParsedTransaction | null> {
  const response = await fetch(clusterUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTransaction',
      params: [
        txSignature,
        {
          encoding: 'jsonParsed',
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        },
      ],
    }),
  })
  const body = (await response.json()) as { result?: unknown }
  if (!body.result || typeof body.result !== 'object') return null
  return body.result as SvmParsedTransaction
}

export function createSvmChainTransport(input: {
  chainId?: number
  rpc: string | SvmRpcLike
  pollIntervalMs?: number
  pollMaxAttempts?: number
  sleep?: (ms: number) => Promise<void>
}): ChainTransport & { rpc: SvmRpcLike } {
  const chainId = input.chainId ?? SOLANA_CHAIN_ID
  if (chainId <= 0) {
    throw new SendorConfigError('createSvmChainTransport requires a positive chainId')
  }
  if (typeof input.rpc === 'string' && !input.rpc.trim()) {
    throw new SendorConfigError('createSvmChainTransport requires an rpc url or client')
  }

  const rpc = typeof input.rpc === 'string' ? rpcFromUrl(input.rpc) : input.rpc
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const pollMaxAttempts = input.pollMaxAttempts ?? DEFAULT_POLL_MAX_ATTEMPTS
  const sleep =
    input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))

  return {
    chainId,
    vm: 'svm',
    rpc,
    async sendTransaction(signed: SignedTx) {
      if (signed.vm !== 'svm') {
        throw new SendorTransportError('svm', `svm chain cannot send ${signed.vm} transaction`)
      }
      if (signed.chainId !== chainId) {
        throw new SendorTransportError(
          'svm',
          `signed chain ${signed.chainId} does not match chain ${chainId}`,
        )
      }
      const txSignature = await rpc
        .sendTransaction(signed.serialized, { encoding: 'base64' })
        .send()
      if (!txSignature.trim()) {
        throw new SendorTransportError('svm', 'svm send returned an empty signature')
      }
      return { hash: txSignature }
    },
    async waitForTransaction(hash: string): Promise<SvmTxReceipt> {
      for (let attempt = 0; attempt < pollMaxAttempts; attempt++) {
        const response = await rpc
          .getSignatureStatuses([hash], { searchTransactionHistory: true })
          .send()
        const status = response.value?.[0]
        if (status?.err) {
          let transaction: SvmParsedTransaction | null = null
          try {
            transaction = await rpc.getTransaction(hash).send()
          } catch {
            transaction = null
          }
          const confirmationStatus =
            status.confirmationStatus === 'confirmed' ||
            status.confirmationStatus === 'finalized'
              ? status.confirmationStatus
              : 'processed'
          return {
            chainType: 'svm',
            signature: hash,
            chainId,
            slot: Number(status.slot),
            confirmationStatus,
            transaction: transaction
              ? {
                  ...transaction,
                  meta: {
                    ...transaction.meta,
                    err: transaction.meta?.err ?? status.err,
                  },
                }
              : { meta: { err: status.err } },
          }
        }
        if (
          status &&
          (status.confirmationStatus === 'confirmed' ||
            status.confirmationStatus === 'finalized')
        ) {
          const transaction = await rpc.getTransaction(hash).send()
          return {
            chainType: 'svm',
            signature: hash,
            chainId,
            slot: Number(status.slot),
            confirmationStatus: status.confirmationStatus,
            transaction,
          }
        }
        await sleep(pollIntervalMs)
      }
      throw new SendorTransportError('svm', `timed out waiting for signature ${hash}`)
    },
  }
}
