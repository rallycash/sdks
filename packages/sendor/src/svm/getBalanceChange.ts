import type { SvmParsedTransaction } from './svmTransaction.js'

export const NATIVE_SOL_MINT = 'So11111111111111111111111111111111111111111'

export function getBalanceChange({
  transaction,
  accountAddress,
  tokenAddress,
}: {
  transaction: SvmParsedTransaction
  accountAddress: string
  tokenAddress: string
}): { change: bigint } {
  const isNative = NATIVE_SOL_MINT.toLowerCase() === tokenAddress.toLowerCase()

  if (isNative) {
    const gasCost = transaction.meta?.fee ?? 0
    const accountIndex = transaction.transaction?.message?.accountKeys?.findIndex(
      (key) => key.pubkey?.toString() === accountAddress,
    )

    if (accountIndex === undefined || accountIndex === -1) {
      return { change: BigInt(0) }
    }

    const preBalance = transaction.meta?.preBalances?.[accountIndex] ?? 0
    const postBalance = transaction.meta?.postBalances?.[accountIndex] ?? 0

    return { change: BigInt((postBalance - preBalance + gasCost).toString()) }
  }

  const beforeBalance = transaction.meta?.preTokenBalances?.find(
    (balance) =>
      balance.mint?.toLowerCase() === tokenAddress?.toLowerCase() &&
      balance.owner?.toLowerCase() === accountAddress.toLowerCase(),
  )

  const afterBalance = transaction.meta?.postTokenBalances?.find(
    (balance) =>
      balance.mint?.toLowerCase() === tokenAddress?.toLowerCase() &&
      balance.owner?.toLowerCase() === accountAddress.toLowerCase(),
  )

  const beforeAmount = BigInt(beforeBalance?.uiTokenAmount?.amount ?? 0n)
  const afterAmount = BigInt(afterBalance?.uiTokenAmount?.amount ?? 0n)

  const change = afterAmount - beforeAmount

  return {
    change,
  }
}
