import { SendorConfigError, SendorTransportError } from '../errors.js'
import type { ChainTransport, EvmTransferLog, SignedTx, TxReceipt } from '../types.js'

export type EvmPublicClientLike = {
  sendRawTransaction: (args: {
    serializedTransaction: `0x${string}`
  }) => Promise<`0x${string}`>
  waitForTransactionReceipt: (args: { hash: `0x${string}` }) => Promise<{
    status: 'success' | 'reverted'
    transactionHash: `0x${string}`
    blockNumber: bigint
    gasUsed: bigint
    logs?: readonly EvmTransferLog[] | null
  }>
}

export function createEvmChainTransport(input: {
  chainId: number
  publicClient: EvmPublicClientLike
}): ChainTransport {
  if (input.chainId <= 0) {
    throw new SendorConfigError('createEvmChainTransport requires a positive chainId')
  }

  return {
    chainId: input.chainId,
    vm: 'evm',
    async sendTransaction(signed: SignedTx) {
      if (signed.vm !== 'evm') {
        throw new SendorTransportError('evm', `evm chain cannot send ${signed.vm} transaction`)
      }
      if (signed.chainId !== input.chainId) {
        throw new SendorTransportError(
          'evm',
          `signed chain ${signed.chainId} does not match chain ${input.chainId}`,
        )
      }
      if (!signed.serialized.trim()) {
        throw new SendorTransportError('evm', 'signed transaction is empty')
      }
      const hash = await input.publicClient.sendRawTransaction({
        serializedTransaction: signed.serialized as `0x${string}`,
      })
      return { hash }
    },
    async waitForTransaction(hash: string): Promise<TxReceipt> {
      const receipt = await input.publicClient.waitForTransactionReceipt({
        hash: hash as `0x${string}`,
      })
      return {
        chainType: 'evm',
        hash: receipt.transactionHash,
        chainId: input.chainId,
        status: receipt.status,
        blockNumber: receipt.blockNumber,
        gasUsed: receipt.gasUsed,
        logs: receipt.logs ?? [],
      }
    },
  }
}
