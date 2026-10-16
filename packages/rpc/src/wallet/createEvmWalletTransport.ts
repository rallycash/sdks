import {
  type EvmPreparedTx,
  type EvmSignedTx,
  type EvmSignTransaction,
  type EvmSignTypedData,
  type EvmWalletTransport,
  WalletTransportError,
} from './types.js'

function isTypedDataPrepared(prepared: EvmPreparedTx): boolean {
  return (prepared as EvmPreparedTx & { kind?: string }).kind === 'signature'
}

export function createEvmWalletTransport(input: {
  chainId: number
  address: string
  signTransaction: EvmSignTransaction
  signTypedData: EvmSignTypedData
}): EvmWalletTransport {
  if (input.chainId <= 0) {
    throw new WalletTransportError(
      'config',
      'createEvmWalletTransport requires a positive chainId',
    )
  }
  if (!input.address.trim()) {
    throw new WalletTransportError(
      'config',
      'createEvmWalletTransport requires an address',
    )
  }

  return {
    address: input.address,
    chainId: input.chainId,
    vm: 'evm',
    async signTransaction(prepared): Promise<EvmSignedTx> {
      if (prepared.vm !== 'evm' || isTypedDataPrepared(prepared)) {
        throw new WalletTransportError(
          'mismatch',
          prepared.vm !== 'evm'
            ? `evm wallet cannot sign ${prepared.vm} transaction`
            : 'evm wallet cannot sign a typed-data signature as a transaction',
        )
      }
      if (prepared.chainId !== input.chainId) {
        throw new WalletTransportError(
          'mismatch',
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
        throw new WalletTransportError(
          'config',
          'evm wallet sign returned an empty transaction',
        )
      }
      return {
        vm: 'evm',
        chainId: prepared.chainId,
        serialized: signed.serialized,
      }
    },
    async signTypedData(typedData) {
      const signature = (await input.signTypedData(typedData)).trim()
      if (!signature) {
        throw new WalletTransportError(
          'config',
          'evm wallet signTypedData returned an empty signature',
        )
      }
      return signature
    },
  }
}
