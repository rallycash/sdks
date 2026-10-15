import { SendorConfigError, SendorWalletMismatchError } from '../errors.js'
import {
  isEvmPreparedSignature,
  type Eip712TypedData,
  type EvmSignedTx,
  type EvmWalletTransport,
  type PreparedTx,
} from '../types.js'

export type EvmWalletClientLike = {
  account?: { address: string }
  signTransaction: (tx: {
    to: `0x${string}`
    data?: `0x${string}`
    value?: bigint
  }) => Promise<`0x${string}`>
  signTypedData: (typedData: Eip712TypedData) => Promise<string>
}

export function createEvmWalletTransport(input: {
  chainId: number
  walletClient: EvmWalletClientLike
  address?: string
}): EvmWalletTransport {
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
    async signTransaction(prepared: PreparedTx): Promise<EvmSignedTx> {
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

      const serialized = await input.walletClient.signTransaction(tx)
      return { vm: 'evm', chainId: prepared.chainId, serialized }
    },
    async signTypedData(typedData) {
      const signature = (await input.walletClient.signTypedData(typedData)).trim()
      if (!signature) {
        throw new SendorConfigError('evm wallet signTypedData returned an empty signature')
      }
      return signature
    },
  }
}
