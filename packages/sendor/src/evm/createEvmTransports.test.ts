import { withRpcFallback, type RpcProvider } from '@rallycash/rpc'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SendorConfigError, SendorWalletMismatchError, TransactionTimeout } from '../errors.js'
import { createEvmChainTransport } from './createEvmChainTransport.js'
import { createEvmWalletTransport } from './createEvmWalletTransport.js'
import { createRemoteEvmWalletTransport } from './createRemoteEvmWalletTransport.js'

vi.mock('@rallycash/rpc', () => ({
  withRpcFallback: vi.fn(),
}))

const rpcUrls = ['https://rpc-a.example', 'https://rpc-b.example']
const provider: RpcProvider = { label: 'primary', rpcUrl: rpcUrls[0] ?? '', index: 0 }

function virtualClock() {
  let now = 0
  const sleeps: number[] = []
  return {
    sleeps,
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      now += ms
    },
  }
}

function foundReceipt() {
  return {
    status: 'success' as const,
    transactionHash: '0xabc' as `0x${string}`,
    blockNumber: 4n,
    gasUsed: 21_000n,
    logs: [],
  }
}

describe('createEvmChainTransport', () => {
  beforeEach(() => {
    vi.mocked(withRpcFallback).mockReset()
  })

  it('sends through concurrent rpc fallback', async () => {
    const sendRawTransaction = vi.fn(async () => '0xhash' as `0x${string}`)
    vi.mocked(withRpcFallback).mockImplementation(async (fn, opts) => {
      expect(opts.mode).toBe('race')
      expect(opts.operation).toBe('evm.sendRawTransaction')
      expect(opts.rpcUrls).toEqual(rpcUrls)
      return fn({ sendRawTransaction }, provider)
    })
    const chain = createEvmChainTransport({ chainId: 8453, rpcUrls })

    const prepared = { vm: 'evm' as const, chainId: 8453, to: '0xto', data: '0x' }
    const pending = await chain.prepareSend(prepared, {
      quote: {
        kind: 'same-chain',
        source: 'test',
        tokenIn: { chainId: 8453, address: '0xin', decimals: 18 },
        tokenOut: { chainId: 8453, address: '0xout', decimals: 18 },
        amountIn: 1n,
        expectedAmountOut: 1n,
        originChainId: 8453,
        originVm: 'evm',
        prepared,
      },
      landing: {},
    })
    const sent = await pending.submit({ vm: 'evm', chainId: 8453, serialized: '0x02' })

    expect(pending.prepared).toBe(prepared)
    expect(sent).toEqual({ hash: '0xhash', landing: null })
    expect(sendRawTransaction).toHaveBeenCalledWith({ serializedTransaction: '0x02' })
  })

  it('waits through concurrent rpc fallback', async () => {
    const getTransactionReceipt = vi.fn(async () => ({
      status: 'success' as const,
      transactionHash: '0xabc' as `0x${string}`,
      blockNumber: 4n,
      gasUsed: 21_000n,
    }))
    const getTransaction = vi.fn(async () => ({ gas: 50_000n }))
    vi.mocked(withRpcFallback).mockImplementation(async (fn, opts) => {
      if (opts.operation === 'evm.getTransaction') {
        expect(opts.mode).toBe('sequential')
        return fn({ getTransaction }, provider)
      }
      expect(opts.mode).toBe('race')
      expect(opts.operation).toBe('evm.getTransactionReceipt')
      expect(opts.rpcUrls).toEqual(rpcUrls)
      return fn({ getTransactionReceipt }, provider)
    })
    const chain = createEvmChainTransport({
      chainId: 8453,
      rpcUrls,
    })

    expect(chain.vm).toBe('evm')
    const receipt = await chain.waitForTransaction('0xabc')
    expect(getTransactionReceipt).toHaveBeenCalledWith({ hash: '0xabc' })
    expect(getTransaction).toHaveBeenCalledWith({ hash: '0xabc' })
    expect(receipt).toEqual({
      chainType: 'evm',
      hash: '0xabc',
      chainId: 8453,
      status: 'success',
      blockNumber: 4n,
      gasUsed: 21_000n,
      gasLimit: 50_000n,
      logs: [],
    })
  })

  it('backs off from 200ms and caps at 4s', async () => {
    const clock = virtualClock()
    const missing = new Error('receipt not found')
    let attempts = 0
    const getTransactionReceipt = vi.fn(async () => {
      attempts += 1
      if (attempts < 8) throw missing
      return foundReceipt()
    })
    const modes: Array<string | undefined> = []
    vi.mocked(withRpcFallback).mockImplementation(async (fn, opts) => {
      modes.push(opts.mode)
      return fn({ getTransactionReceipt }, provider)
    })
    const chain = createEvmChainTransport({
      chainId: 8453,
      rpcUrls,
      sleep: clock.sleep,
      now: clock.now,
    })

    await chain.waitForTransaction('0xabc')

    expect(modes).toEqual([
      'race',
      'race',
      'race',
      'race',
      'race',
      'race',
      'race',
      'race',
      'sequential',
    ])
    expect(clock.sleeps).toEqual([200, 400, 800, 1_600, 3_200, 4_000, 4_000])
  })

  it('uses a caller poll start and cap', async () => {
    const clock = virtualClock()
    let attempts = 0
    const getTransactionReceipt = vi.fn(async () => {
      attempts += 1
      if (attempts < 5) throw new Error('receipt not found')
      return foundReceipt()
    })
    vi.mocked(withRpcFallback).mockImplementation(async (fn) =>
      fn({ getTransactionReceipt }, provider),
    )
    const chain = createEvmChainTransport({
      chainId: 8453,
      rpcUrls,
      sleep: clock.sleep,
      now: clock.now,
    })

    await chain.waitForTransaction('0xabc', {
      poll: { intervalMs: 1_000, maxIntervalMs: 2_500 },
    })

    expect(clock.sleeps).toEqual([1_000, 2_000, 2_500, 2_500])
  })

  it('rejects with TransactionTimeout when the deadline passes', async () => {
    const clock = virtualClock()
    const missing = new Error('receipt not mined')
    const getTransactionReceipt = vi.fn(async () => {
      throw missing
    })
    vi.mocked(withRpcFallback).mockImplementation(async (fn, opts) => {
      expect(opts.mode).toBe('race')
      return fn({ getTransactionReceipt }, provider)
    })
    const chain = createEvmChainTransport({
      chainId: 8453,
      rpcUrls,
      sleep: clock.sleep,
      now: clock.now,
    })

    const error = await chain.waitForTransaction('0xabc', { timeout: 500 }).then(
      () => {
        throw new Error('expected TransactionTimeout')
      },
      (thrown: unknown) => thrown,
    )

    expect(TransactionTimeout.matchesError(error)).toBe(true)
    if (!TransactionTimeout.matchesError(error)) {
      throw new Error('expected TransactionTimeout')
    }
    expect(error.txHash).toBe('0xabc')
    expect(error.message).toContain(missing.message)
    expect(error.cause).toBe(missing)
    expect(clock.sleeps).toEqual([200, 300])
  })

  it('requires a positive chainId and rpcUrls', () => {
    expect(() =>
      createEvmChainTransport({
        chainId: 0,
        rpcUrls,
      }),
    ).toThrow(SendorConfigError)
    expect(() =>
      createEvmChainTransport({
        chainId: 8453,
        rpcUrls: ['  '],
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
      walletClient: { signTransaction, signTypedData: async () => '0xsig' },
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
        signTypedData: async () => '0xsig',
      },
    })
    expect(wallet.address).toBe('0xaccount')
  })

  it('signs typed data through the injected wallet client', async () => {
    const signTypedData = vi.fn(async () => ' 0xsig ')
    const wallet = createEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      walletClient: { signTransaction: async () => '0x1', signTypedData },
    })
    const typedData = {
      domain: {
        name: 'DefinitiveFlashAllowance',
        version: '1',
        chainId: 8453,
        verifyingContract: '0x0000000000000000000000000000000000000001',
      },
      types: { FlashOrder: [{ name: 'salt', type: 'uint256' }] },
      primaryType: 'FlashOrder',
      message: { salt: '1' },
    }

    await expect(wallet.signTypedData(typedData)).resolves.toBe('0xsig')
    expect(signTypedData).toHaveBeenCalledWith(typedData)
  })
})

describe('createRemoteEvmWalletTransport', () => {
  it('returns the signed transaction from the injected signer', async () => {
    const signTransaction = vi.fn(async () => ({ serialized: '0xremote' }))
    const wallet = createRemoteEvmWalletTransport({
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
  })

  it('rejects a chain mismatch and an empty address', async () => {
    expect(() =>
      createRemoteEvmWalletTransport({
        chainId: 8453,
        address: '  ',
        signTransaction: async () => ({ serialized: '0x1' }),
        signTypedData: async () => '0xsig',
      }),
    ).toThrow(SendorConfigError)

    const wallet = createRemoteEvmWalletTransport({
      chainId: 8453,
      address: '0xfrom',
      signTransaction: async () => ({ serialized: '0x1' }),
      signTypedData: async () => '0xsig',
    })
    await expect(
      wallet.signTransaction({ vm: 'evm', chainId: 1, to: '0xto', data: '0x' }),
    ).rejects.toBeInstanceOf(SendorWalletMismatchError)
  })
})
