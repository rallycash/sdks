import { describe, expect, it, vi } from 'vitest'
import { SendorConfigError, SendorWalletMismatchError } from '../errors.js'
import { createEvmChainTransport } from './createEvmChainTransport.js'
import { createEvmWalletTransport } from './createEvmWalletTransport.js'
import { createRemoteEvmWalletTransport } from './createRemoteEvmWalletTransport.js'

describe('createEvmChainTransport', () => {
  it('waits through the injected public client', async () => {
    const waitForTransactionReceipt = vi.fn(async () => ({
      status: 'success' as const,
      transactionHash: '0xabc' as `0x${string}`,
      blockNumber: 4n,
      gasUsed: 21_000n,
    }))
    const chain = createEvmChainTransport({
      chainId: 8453,
      publicClient: { waitForTransactionReceipt },
    })

    expect(chain.vm).toBe('evm')
    const receipt = await chain.waitForTransaction('0xabc')
    expect(waitForTransactionReceipt).toHaveBeenCalledWith({ hash: '0xabc' })
    expect(receipt).toEqual({
      chainType: 'evm',
      hash: '0xabc',
      chainId: 8453,
      status: 'success',
      blockNumber: 4n,
      gasUsed: 21_000n,
      logs: [],
    })
  })

  it('requires a positive chainId', () => {
    expect(() =>
      createEvmChainTransport({
        chainId: 0,
        publicClient: {
          waitForTransactionReceipt: async () => ({
            status: 'success' as const,
            transactionHash: '0x1' as `0x${string}`,
            blockNumber: 1n,
            gasUsed: 1n,
          }),
        },
      }),
    ).toThrow(SendorConfigError)
  })
})

describe('createEvmWalletTransport', () => {
  it('signs through the injected wallet client', async () => {
    const signTransaction = vi.fn(async () => '0xsigned' as `0x${string}`)
    const wallet = createEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      walletClient: { signTransaction },
    })

    const result = await wallet.signTransaction({
      vm: 'evm',
      chainId: 8453,
      to: '0xto',
      data: '0xdead',
      value: 1n,
    })

    expect(result).toEqual({ vm: 'evm', chainId: 8453, serialized: '0xsigned' })
    expect(signTransaction).toHaveBeenCalledWith({
      to: '0xto',
      data: '0xdead',
      value: 1n,
    })
  })

  it('reads address from walletClient.account when omitted', () => {
    const wallet = createEvmWalletTransport({
      chainId: 1,
      walletClient: {
        account: { address: '0xaccount' },
        signTransaction: async () => '0x1',
      },
    })
    expect(wallet.address).toBe('0xaccount')
  })

  it('rejects svm prepared transactions', async () => {
    const wallet = createEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      walletClient: { signTransaction: async () => '0x1' },
    })

    await expect(
      wallet.signTransaction({ vm: 'svm', chainId: 8453, serialized: 'bytes' }),
    ).rejects.toBeInstanceOf(SendorWalletMismatchError)
  })
})

describe('createRemoteEvmWalletTransport', () => {
  it('returns the signed transaction from the injected signer', async () => {
    const signTransaction = vi.fn(async () => ({ serialized: '0xremote' }))
    const wallet = createRemoteEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      signTransaction,
    })

    const result = await wallet.signTransaction({
      vm: 'evm',
      chainId: 8453,
      to: '0xto',
      data: '0xdead',
      value: 2n,
    })

    expect(result).toEqual({ vm: 'evm', chainId: 8453, serialized: '0xremote' })
    expect(signTransaction).toHaveBeenCalledWith({
      to: '0xto',
      data: '0xdead',
      value: 2n,
      chainId: 8453,
    })
  })

  it('rejects a chain mismatch and an empty address', async () => {
    expect(() =>
      createRemoteEvmWalletTransport({
        chainId: 8453,
        address: '  ',
        signTransaction: async () => ({ serialized: '0x1' }),
      }),
    ).toThrow(SendorConfigError)

    const wallet = createRemoteEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      signTransaction: async () => ({ serialized: '0x1' }),
    })
    await expect(
      wallet.signTransaction({ vm: 'evm', chainId: 1, to: '0xto', data: '0x' }),
    ).rejects.toBeInstanceOf(SendorWalletMismatchError)
  })
})
