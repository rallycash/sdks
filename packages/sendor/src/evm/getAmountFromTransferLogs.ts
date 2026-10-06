import type { EvmTransferLog } from '../types.js'

const ERC20_TRANSFER_SIGNATURE =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

export function getAmountFromTransferLogs(
  logs: readonly EvmTransferLog[],
  targetAddress: string,
  tokenAddress: string,
): bigint {
  try {
    if (!logs?.length) return BigInt(0)

    const normalizedTargetAddress = `0x000000000000000000000000${targetAddress
      .slice(2)
      .toLowerCase()}`
    const normalizedTokenAddress = tokenAddress.toLowerCase()

    let amount = BigInt(0)

    for (const log of logs) {
      if (!log.topics || log.topics[0] !== ERC20_TRANSFER_SIGNATURE) continue

      const from = log.topics[1]?.toLowerCase()
      const to = log.topics[2]?.toLowerCase()
      const logTokenAddress = log.address?.toLowerCase()

      if (logTokenAddress !== normalizedTokenAddress) continue
      if (!from || !to) continue

      const amountData = log.data || '0x0'
      const value = BigInt(amountData === '0x' ? '0x0' : amountData)

      if (to === normalizedTargetAddress) amount += value
      if (from === normalizedTargetAddress) amount -= value
    }

    return amount
  } catch {
    return BigInt(0)
  }
}

export function getAmountsReceivedFromBlockReceipt(
  receipt: { logs?: readonly EvmTransferLog[] | null },
  targetAddress: string,
  tokenAddress: string,
): bigint {
  return getAmountFromTransferLogs(receipt?.logs ?? [], targetAddress, tokenAddress)
}
