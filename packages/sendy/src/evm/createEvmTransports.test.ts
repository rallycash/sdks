import { describe, expect, it, vi } from 'vitest'
import { SendyConfigError, SendyWalletMismatchError } from '../errors.js'
import { createEvmChainTransport } from './createEvmChainTransport.js'
import { createEvmWalletTransport } from './createEvmWalletTransport.js'

describe('createEvmChainTransport', () => {
  it('waits through the injected public client', async () => {
    const waitForTransactionReceipt = vi.fn(async () => ({
      status: 'success' as const,
      transactionHash: '0xabc' as `0x${string}`,
    }))
    const chain = createEvmChainTransport({
      chainId: 8453,
      publicClient: { waitForTransactionReceipt },
    })

    expect(chain.vm).toBe('evm')
    const receipt = await chain.waitForTransaction('0xabc')
    expect(waitForTransactionReceipt).toHaveBeenCalledWith({ hash: '0xabc' })
    expect(receipt).toEqual({
      hash: '0xabc',
      chainId: 8453,
      status: 'success',
    })
  })

  it('requires a positive chainId', () => {
    expect(() =>
      createEvmChainTransport({
        chainId: 0,
        publicClient: {
          waitForTransactionReceipt: async () => ({
            status: 'success',
            transactionHash: '0x1',
          }),
        },
      }),
    ).toThrow(SendyConfigError)
  })
})

describe('createEvmWalletTransport', () => {
  it('sends through the injected wallet client', async () => {
    const sendTransaction = vi.fn(async () => '0xsent' as `0x${string}`)
    const wallet = createEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      walletClient: { sendTransaction },
    })

    const result = await wallet.send({
      vm: 'evm',
      chainId: 8453,
      to: '0xto',
      data: '0xdead',
      value: 1n,
    })

    expect(result.hash).toBe('0xsent')
    expect(sendTransaction).toHaveBeenCalledWith({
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
        sendTransaction: async () => '0x1',
      },
    })
    expect(wallet.address).toBe('0xaccount')
  })

  it('rejects svm prepared transactions', async () => {
    const wallet = createEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      walletClient: { sendTransaction: async () => '0x1' },
    })

    await expect(
      wallet.send({ vm: 'svm', chainId: 8453, serialized: 'bytes' }),
    ).rejects.toBeInstanceOf(SendyWalletMismatchError)
  })
})
