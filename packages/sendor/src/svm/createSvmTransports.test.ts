import { withRpcFallback, type RpcProvider } from '@rallycash/rpc'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SendorConfigError, TransactionTimeout } from '../errors.js'
import { Sendor } from '../Sendor.js'
import type { Quote, QuoteRequest, QuoteTransport } from '../types.js'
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
    sendTransaction: () => ({ send: async () => 'sig' }),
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

describe('svm sign and waitForSwapResult', () => {
  it('signs a Solana transaction and parses amountOut from token balances', async () => {
    const signTransaction = vi.fn(async () => ({ serialized: 'signed-bytes' }))
    const sendTransaction = vi.fn(async () => 'signed-sig')
    const wallet = createSvmWalletTransport({
      chainId: SOLANA_CHAIN_ID,
      address: walletAddress,
      signTransaction,
      signMessage: async () => new Uint8Array([1]),
    })
    const stub = rpcFixture({
      sendTransaction: (encoded, config) => ({
        send: () => sendTransaction(encoded, config),
      }),
      getSignatureStatuses: () => ({
        send: async () => ({
          value: [
            {
              slot: 20n,
              confirmationStatus: 'confirmed' as const,
              err: null,
            },
          ],
        }),
      }),
      getTransaction: () => ({
        send: async () => ({
          meta: {
            preTokenBalances: [
              {
                mint: walletAddress,
                owner: walletAddress,
                uiTokenAmount: { amount: '1' },
              },
            ],
            postTokenBalances: [
              {
                mint: walletAddress,
                owner: walletAddress,
                uiTokenAmount: { amount: '6' },
              },
            ],
          },
          transaction: { message: { accountKeys: [{ pubkey: walletAddress }] } },
        }),
      }),
    })
    vi.mocked(withRpcFallback).mockImplementation(async (fn) => fn(stub as SvmRpcLike, provider))
    const chain = createSvmChainTransport({
      chainId: SOLANA_CHAIN_ID,
      sleep: async () => undefined,
      rpcUrls,
    })
    const request: QuoteRequest = {
      tokenIn: {
        chainId: SOLANA_CHAIN_ID,
        address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        decimals: 6,
      },
      tokenOut: {
        chainId: SOLANA_CHAIN_ID,
        address: walletAddress,
        decimals: 9,
      },
      amountIn: 1n,
      taker: walletAddress,
    }
    const quoter: QuoteTransport = {
      id: 'svm-mock',
      supports: () => true,
      quote: async (): Promise<Quote> => ({
        kind: 'same-chain',
        source: 'svm-mock',
        tokenIn: request.tokenIn,
        tokenOut: request.tokenOut,
        amountIn: request.amountIn,
        expectedAmountOut: 2n,
        originChainId: SOLANA_CHAIN_ID,
        originVm: 'svm',
        prepared: {
          vm: 'svm',
          chainId: SOLANA_CHAIN_ID,
          serialized: 'unsigned-tx',
        },
      }),
    }
    const sendor = new Sendor({ quoters: [quoter], chains: [chain] })
    const quote = await sendor.quote(request)
    const swap = await sendor.send({ quote, wallet })
    const result = await swap.waitForSwapResult()

    expect(signTransaction).toHaveBeenCalledWith({
      serialized: 'unsigned-tx',
      chainId: SOLANA_CHAIN_ID,
    })
    expect(sendTransaction).toHaveBeenCalledWith('signed-bytes', { encoding: 'base64' })
    expect(result).toMatchObject({
      chainType: 'svm',
      status: 'success',
      transactionId: 'signed-sig',
      signature: 'signed-sig',
      slot: 20,
      confirmationStatus: 'confirmed',
      amountIn: 1n,
      amountOut: 5n,
    })
    if (result.status !== 'success' || result.chainType !== 'svm') {
      throw new Error('expected an SVM success')
    }
    expect(result.txReceipt.transaction?.meta?.postTokenBalances?.[0]?.uiTokenAmount?.amount).toBe(
      '6',
    )
  })
})
