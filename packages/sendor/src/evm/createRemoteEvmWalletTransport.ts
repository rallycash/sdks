import { SendorConfigError, SendorWalletMismatchError } from '../errors.js'
import type { PreparedTx, WalletTransport } from '../types.js'

export type RemoteEvmSendTransaction = (tx: {
  to: string
  data?: string
  value?: bigint
  chainId: number
}) => Promise<{ hash: string }>

export function createRemoteEvmWalletTransport(input: {
  chainId: number
  address: string
  sendTransaction: RemoteEvmSendTransaction
}): WalletTransport {
  if (input.chainId <= 0) {
    throw new SendorConfigError('createRemoteEvmWalletTransport requires a positive chainId')
  }
  if (!input.address.trim()) {
    throw new SendorConfigError('createRemoteEvmWalletTransport requires an address')
  }

  return {
    address: input.address,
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
        to: string
        data?: string
        value?: bigint
        chainId: number
      } = {
        to: prepared.to,
        chainId: prepared.chainId,
      }
      if (prepared.data) tx.data = prepared.data
      if (prepared.value !== undefined) tx.value = prepared.value

      const sent = await input.sendTransaction(tx)
      if (!sent.hash.trim()) {
        throw new SendorConfigError('remote wallet send returned an empty hash')
      }
      return { hash: sent.hash }
    },
  }
}
