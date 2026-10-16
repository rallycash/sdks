import { isEvmAddress, isSolanaAddress } from './solanaAddress.js'
import {
  type SvmSignedTx,
  type SvmSignMessage,
  type SvmSignTransaction,
  type SvmWalletTransport,
  WalletTransportError,
} from './types.js'

function signMessageOrThrow(signMessage: SvmSignMessage): SvmSignMessage {
  return async (message) => {
    const signature = await signMessage(message)
    if (signature.length === 0) {
      throw new WalletTransportError(
        'config',
        'svm wallet signMessage returned an empty signature',
      )
    }
    return signature
  }
}

export function createSvmWalletTransport(input: {
  chainId: number
  address: string
  signTransaction: SvmSignTransaction
  signMessage: SvmSignMessage
}): SvmWalletTransport {
  if (input.chainId <= 0) {
    throw new WalletTransportError(
      'config',
      'createSvmWalletTransport requires a positive chainId',
    )
  }
  if (!input.address.trim()) {
    throw new WalletTransportError(
      'config',
      'createSvmWalletTransport requires an address',
    )
  }
  if (isEvmAddress(input.address) || !isSolanaAddress(input.address)) {
    throw new WalletTransportError(
      'config',
      'createSvmWalletTransport requires a Solana address',
    )
  }

  return {
    address: input.address,
    chainId: input.chainId,
    vm: 'svm',
    async signTransaction(prepared): Promise<SvmSignedTx> {
      if (prepared.chainId !== input.chainId) {
        throw new WalletTransportError(
          'mismatch',
          `prepared chain ${prepared.chainId} does not match wallet chain ${input.chainId}`,
        )
      }
      const signed = await input.signTransaction({
        serialized: prepared.serialized,
        chainId: prepared.chainId,
      })
      if (!signed.serialized.trim()) {
        throw new WalletTransportError(
          'config',
          'svm wallet sign returned an empty transaction',
        )
      }
      return {
        vm: 'svm',
        chainId: prepared.chainId,
        serialized: signed.serialized,
      }
    },
    signMessage: signMessageOrThrow(input.signMessage),
  }
}
