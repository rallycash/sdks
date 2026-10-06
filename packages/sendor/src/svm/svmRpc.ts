export type SvmSignatureStatus = {
  slot: bigint
  confirmationStatus: 'processed' | 'confirmed' | 'finalized' | null
  err: unknown
}

import type { SvmParsedTransaction } from './svmTransaction.js'

export type SvmAccountInfo = {
  data: readonly [string, string]
}

export type SvmRpcLike = {
  getLatestBlockhash(config?: {
    commitment?: 'processed' | 'confirmed' | 'finalized'
  }): {
    send(): Promise<{
      value: { blockhash: string; lastValidBlockHeight: bigint }
    }>
  }
  getSignatureStatuses(
    signatures: readonly string[],
    config?: { searchTransactionHistory?: boolean },
  ): {
    send(): Promise<{
      value: ReadonlyArray<SvmSignatureStatus | null> | null
    }>
  }
  getMultipleAccounts?(
    addresses: readonly string[],
    config?: { encoding?: 'base64' },
  ): {
    send(): Promise<{
      value: ReadonlyArray<SvmAccountInfo | null> | null
    }>
  }
  sendTransaction(
    encodedTransaction: string,
    config?: { encoding?: 'base64'; skipPreflight?: boolean },
  ): {
    send(): Promise<string>
  }
  getTransaction(signature: string): {
    send(): Promise<SvmParsedTransaction | null>
  }
}
