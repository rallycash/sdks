import { SendorConfigError } from '../errors.js'
import type { ChainTransport, TxReceipt } from '../types.js'

export type EvmPublicClientLike = {
  waitForTransactionReceipt: (args: {
    hash: `0x${string}`
  }) => Promise<{
    status: 'success' | 'reverted'
    transactionHash: `0x${string}`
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
    async waitForTransaction(hash: string): Promise<TxReceipt> {
      const receipt = await input.publicClient.waitForTransactionReceipt({
        hash: hash as `0x${string}`,
      })
      return {
        hash: receipt.transactionHash,
        chainId: input.chainId,
        status: receipt.status,
      }
    },
  }
}
