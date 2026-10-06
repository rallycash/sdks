import { SendorConfigError, SendorWalletMismatchError } from '../errors.js'
import type { PreparedTx, WalletTransport } from '../types.js'

export type EvmWalletClientLike = {
  account?: { address: string }
  sendTransaction: (tx: {
    to: `0x${string}`
    data?: `0x${string}`
    value?: bigint
  }) => Promise<`0x${string}`>
}

export function createEvmWalletTransport(input: {
  chainId: number
  walletClient: EvmWalletClientLike
  address?: string
}): WalletTransport {
  if (input.chainId <= 0) {
    throw new SendorConfigError('createEvmWalletTransport requires a positive chainId')
  }

  const address = input.address ?? input.walletClient.account?.address
  if (!address) {
    throw new SendorConfigError(
      'createEvmWalletTransport requires address or walletClient.account.address',
    )
  }

  return {
    address,
    chainId: input.chainId,
    vm: 'evm',
    async send(prepared: PreparedTx) {
      if (prepared.vm !== 'evm') {
        throw new SendorWalletMismatchError(
          `evm wallet cannot send ${prepared.vm} transaction`,
        )
      }
      if (prepared.chainId !== input.chainId) {
        throw new SendorWalletMismatchError(
          `prepared chain ${prepared.chainId} does not match wallet chain ${input.chainId}`,
        )
      }

      const tx: {
        to: `0x${string}`
        data?: `0x${string}`
        value?: bigint
      } = {
        to: prepared.to as `0x${string}`,
      }
      if (prepared.data) {
        tx.data = prepared.data as `0x${string}`
      }
      if (prepared.value !== undefined) {
        tx.value = prepared.value
      }

      const hash = await input.walletClient.sendTransaction(tx)
      return { hash }
    },
  }
}
