import { isAddress } from '@solana/kit'
import { isEvmAddress } from '../address.js'
import { SendorConfigError, SendorWalletMismatchError } from '../errors.js'
import type { PreparedTx, SignedTx, WalletTransport } from '../types.js'

export type SvmSignTransaction = (tx: {
  serialized: string
  chainId: number
}) => Promise<{ serialized: string }>

export function createSvmWalletTransport(input: {
  chainId: number
  address: string
  signTransaction: SvmSignTransaction
}): WalletTransport {
  if (input.chainId <= 0) {
    throw new SendorConfigError('createSvmWalletTransport requires a positive chainId')
  }
  if (!input.address.trim()) {
    throw new SendorConfigError('createSvmWalletTransport requires an address')
  }
  if (isEvmAddress(input.address) || !isAddress(input.address)) {
    throw new SendorConfigError('createSvmWalletTransport requires a Solana address')
  }

  return {
    address: input.address,
    chainId: input.chainId,
    vm: 'svm',
    async signTransaction(prepared: PreparedTx): Promise<SignedTx> {
      if (prepared.vm !== 'svm') {
        throw new SendorWalletMismatchError(
          `svm wallet cannot sign ${prepared.vm} transaction`,
        )
      }
      if (prepared.chainId !== input.chainId) {
        throw new SendorWalletMismatchError(
          `prepared chain ${prepared.chainId} does not match wallet chain ${input.chainId}`,
        )
      }

      const signed = await input.signTransaction({
        serialized: prepared.serialized,
        chainId: prepared.chainId,
      })
      if (!signed.serialized.trim()) {
        throw new SendorConfigError('svm wallet sign returned an empty transaction')
      }
      return {
        vm: 'svm',
        chainId: prepared.chainId,
        serialized: signed.serialized,
      }
    },
  }
}
