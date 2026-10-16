import { describe, expect, it, vi } from 'vitest'
import { createEvmWalletTransport } from './createEvmWalletTransport.js'
import { createSvmWalletTransport } from './createSvmWalletTransport.js'
import { WalletTransportError } from './types.js'

const typedData = {
  domain: {
    name: 'Test',
    version: '1',
    chainId: 8453,
    verifyingContract: '0x0000000000000000000000000000000000000001',
  },
  types: { Mail: [{ name: 'contents', type: 'string' }] },
  primaryType: 'Mail',
  message: { contents: 'hi' },
}

describe('createEvmWalletTransport', () => {
  it('returns the signed transaction from the injected signer', async () => {
    const signTransaction = vi.fn(async () => ({ serialized: '0xremote' }))
    const wallet = createEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      signTransaction,
      signTypedData: async () => '0xsig',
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
    expect(wallet.vm).toBe('evm')
    expect(wallet.address).toBe('0xfrom')
  })

  it('rejects an empty address, an empty signature, and a chain mismatch', async () => {
    expect(() =>
      createEvmWalletTransport({
        chainId: 8453,
        address: '  ',
        signTransaction: async () => ({ serialized: '0x1' }),
        signTypedData: async () => '0xsig',
      }),
    ).toThrow(WalletTransportError)

    const wallet = createEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      signTransaction: async () => ({ serialized: '  ' }),
      signTypedData: async () => '  ',
    })
    await expect(
      wallet.signTransaction({
        vm: 'evm',
        chainId: 1,
        to: '0xto',
        data: '0x',
      }),
    ).rejects.toBeInstanceOf(WalletTransportError)
    await expect(wallet.signTypedData(typedData)).rejects.toBeInstanceOf(
      WalletTransportError,
    )
  })

  it('rejects a typed-data payload passed to signTransaction', async () => {
    const wallet = createEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      signTransaction: async () => ({ serialized: '0x1' }),
      signTypedData: async () => '0xsig',
    })
    await expect(
      wallet.signTransaction({
        vm: 'evm',
        chainId: 8453,
        to: '0xto',
        data: '0x',
        kind: 'signature',
      } as never),
    ).rejects.toMatchObject({ code: 'mismatch' })
  })
})

describe('createSvmWalletTransport', () => {
  it('rejects an EVM address', () => {
    expect(() =>
      createSvmWalletTransport({
        chainId: 792703809,
        address: '0x1111111111111111111111111111111111111111',
        signTransaction: async () => ({ serialized: 'sig' }),
        signMessage: async () => new Uint8Array([1]),
      }),
    ).toThrow(WalletTransportError)
  })

  it('returns the signed transaction from the injected signer', async () => {
    const signTransaction = vi.fn(async () => ({ serialized: 'signed-bytes' }))
    const signMessage = vi.fn(async () => new Uint8Array([9]))
    const wallet = createSvmWalletTransport({
      chainId: 792703809,
      address: 'So11111111111111111111111111111111111111112',
      signTransaction,
      signMessage,
    })

    await expect(
      wallet.signTransaction({
        vm: 'svm',
        chainId: 792703809,
        serialized: 'AQID',
      }),
    ).resolves.toEqual({
      vm: 'svm',
      chainId: 792703809,
      serialized: 'signed-bytes',
    })
    expect(signTransaction).toHaveBeenCalledWith({
      serialized: 'AQID',
      chainId: 792703809,
    })
    await expect(wallet.signMessage(new Uint8Array([1, 2]))).resolves.toEqual(
      new Uint8Array([9]),
    )
  })

  it('rejects an empty message signature', async () => {
    const wallet = createSvmWalletTransport({
      chainId: 792703809,
      address: '11111111111111111111111111111111',
      signTransaction: async () => ({ serialized: 'signed' }),
      signMessage: async () => new Uint8Array(),
    })
    await expect(wallet.signMessage(new Uint8Array([1]))).rejects.toMatchObject(
      { code: 'config' },
    )
  })
})
