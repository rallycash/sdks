import { SendorConfigError, SendorWalletMismatchError } from '../errors.js'
import { isEvmPreparedSignature, type PreparedTx, type SignedTx, type WalletTransport } from '../types.js'

export type RemoteEvmSignTransaction = (tx: {
  to: string
  data?: string
  value?: bigint
  chainId: number
}) => Promise<{ serialized: string }>

export function createRemoteEvmWalletTransport(input: {
  chainId: number
  address: string
  signTransaction: RemoteEvmSignTransaction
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
    async signTransaction(prepared: PreparedTx): Promise<SignedTx> {
      if (prepared.vm !== 'evm' || isEvmPreparedSignature(prepared)) {
        throw new SendorWalletMismatchError(
          prepared.vm !== 'evm'
            ? `evm wallet cannot sign ${prepared.vm} transaction`
            : 'evm wallet cannot sign a typed-data signature as a transaction',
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

      const signed = await input.signTransaction(tx)
      if (!signed.serialized.trim()) {
        throw new SendorConfigError('remote wallet sign returned an empty transaction')
      }
      return {
        vm: 'evm',
        chainId: prepared.chainId,
        serialized: signed.serialized,
      }
    },
  }
}
