import { withRpcFallback, type RpcProvider } from '@rallycash/rpc'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SendorConfigError, TransactionTimeout } from '../errors.js'
import { createSvmChainTransport } from './createSvmChainTransport.js'
import { createSvmWalletTransport } from './createSvmWalletTransport.js'
import { SOLANA_CHAIN_ID } from './solanaChainId.js'
import type { SvmRpcLike } from './svmRpc.js'

vi.mock('@rallycash/rpc', () => ({
  withRpcFallback: vi.fn(),
}))

const rpcUrls = ['https://rpc-a.example', 'https://rpc-b.example']
const provider: RpcProvider = { label: 'primary', rpcUrl: rpcUrls[0] ?? '', index: 0 }

function rpcFixture(overrides?: Partial<SvmRpcLike>): SvmRpcLike {
  return {
    getLatestBlockhash: () => ({
      send: async () => ({
        value: { blockhash: walletAddress, lastValidBlockHeight: 1n },
      }),
    }),
    getSignatureStatuses: () => ({ send: async () => ({ value: [] }) }),
    getTransaction: () => ({ send: async () => null }),
    ...overrides,
  }
}

const walletAddress = 'So11111111111111111111111111111111111111112'

describe('createSvmChainTransport', () => {
  beforeEach(() => {
    vi.mocked(withRpcFallback).mockReset()
  })

  it('requires a positive chainId and rpcUrls', () => {
    expect(() =>
      createSvmChainTransport({
        chainId: 0,
        rpcUrls,
      }),
    ).toThrow(SendorConfigError)
    expect(() =>
      createSvmChainTransport({
        chainId: SOLANA_CHAIN_ID,
        rpcUrls: [],
      }),
    ).toThrow(SendorConfigError)
  })

  it('confirms a signature through concurrent rpc fallback', async () => {
    const stub = rpcFixture({
      getSignatureStatuses: () => ({
        send: async () => ({
          value: [
            {
              slot: 15n,
              confirmationStatus: 'finalized' as const,
              err: null,
            },
          ],
        }),
      }),
    })
    vi.mocked(withRpcFallback).mockImplementation(async (fn, opts) => {
      expect(opts.rpcUrls).toEqual(rpcUrls)
      return fn(stub as SvmRpcLike, provider)
    })
    const chain = createSvmChainTransport({
      chainId: SOLANA_CHAIN_ID,
      sleep: async () => undefined,
      rpcUrls,
    })
    const receipt = await chain.waitForTransaction('sig-1')
    expect(vi.mocked(withRpcFallback).mock.calls.map((call) => call[1]?.mode)).toEqual([
      'race',
      'sequential',
    ])
    expect(receipt).toEqual({
      chainType: 'svm',
      signature: 'sig-1',
      chainId: SOLANA_CHAIN_ID,
      slot: 15,
      confirmationStatus: 'finalized',
      transaction: null,
    })
  })

  it('stops polling when the caller timeout elapses', async () => {
    vi.mocked(withRpcFallback).mockImplementation(async (fn) => fn(rpcFixture(), provider))
    const chain = createSvmChainTransport({
      chainId: SOLANA_CHAIN_ID,
      rpcUrls,
      pollIntervalMs: 1_000,
      pollMaxAttempts: 30,
      sleep: async () => undefined,
    })

    const error = await chain.waitForTransaction('sig-1', { timeout: 2_500 }).then(
      () => {
        throw new Error('expected TransactionTimeout')
      },
      (thrown: unknown) => thrown,
    )

    expect(TransactionTimeout.matchesError(error)).toBe(true)
    if (!TransactionTimeout.matchesError(error)) {
      throw new Error('expected TransactionTimeout')
    }
    expect(error.txHash).toBe('sig-1')
  })
})

describe('createSvmWalletTransport', () => {
  it('rejects an EVM address', () => {
    expect(() =>
      createSvmWalletTransport({
        chainId: SOLANA_CHAIN_ID,
        address: '0x1111111111111111111111111111111111111111',
        signTransaction: async () => ({ serialized: 'sig' }),
        signMessage: async () => new Uint8Array([1]),
      }),
    ).toThrow(SendorConfigError)
  })

  it('returns the signed transaction from the injected signer', async () => {
    const signTransaction = vi.fn(async () => ({ serialized: 'signed-bytes' }))
    const wallet = createSvmWalletTransport({
      chainId: SOLANA_CHAIN_ID,
      address: walletAddress,
      signTransaction,
      signMessage: async () => new Uint8Array([1]),
    })
    const result = await wallet.signTransaction({
      vm: 'svm',
      chainId: SOLANA_CHAIN_ID,
      serialized: 'AQID',
    })
    expect(result).toEqual({
      vm: 'svm',
      chainId: SOLANA_CHAIN_ID,
      serialized: 'signed-bytes',
    })
    expect(signTransaction).toHaveBeenCalledWith({
      serialized: 'AQID',
      chainId: SOLANA_CHAIN_ID,
    })
  })
})
