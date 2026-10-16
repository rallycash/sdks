import { getBase58Decoder, getBase64Decoder } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import { Sendor } from '../Sendor.js'
import { SOLANA_CHAIN_ID } from '../svm/solanaChainId.js'
import type { SvmRpcLike } from '../svm/svmRpc.js'
import type {
  ChainTransport,
  Eip712TypedData,
  QuoteRequest,
  SignedTx,
  SvmPreparedTx,
  SvmWalletTransport,
  TokenRef,
} from '../types.js'
import { FLASH_API_BASE_URL, FlashQuoteTransport } from './FlashQuoteTransport.js'

const evmUsdc: TokenRef = {
  chainId: 8453,
  address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  decimals: 6,
}

const evmWeth: TokenRef = {
  chainId: 8453,
  address: '0x4200000000000000000000000000000000000006',
  decimals: 18,
}

const solUsdc: TokenRef = {
  chainId: SOLANA_CHAIN_ID,
  address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  decimals: 6,
}

const solWsol: TokenRef = {
  chainId: SOLANA_CHAIN_ID,
  address: 'So11111111111111111111111111111111111111112',
  decimals: 9,
}

const evmTaker = '0x1111111111111111111111111111111111111111'
const solTaker = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const spender = '0x5d00000873b6bf41539e6f5365b0ff7d3c368f78'
const nativeEvm = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const nativeSol = '11111111111111111111111111111111'

const orderTypedData = JSON.stringify({
  domain: {
    name: 'DefinitiveFlashAllowance',
    version: '1',
    chainId: '8453',
    verifyingContract: spender,
  },
  types: {
    EIP712Domain: [{ name: 'name', type: 'string' }],
    FlashOrder: [{ name: 'salt', type: 'uint256' }],
  },
  primaryType: 'FlashOrder',
  message: { salt: '999' },
})

const permitTypedData = JSON.stringify({
  domain: {
    name: 'Permit2',
    version: '1',
    chainId: '8453',
    verifyingContract: '0x000000000022d473030f116ddee9f6b43ac78ba3',
  },
  types: {
    Permit: [{ name: 'spender', type: 'address' }],
  },
  primaryType: 'Permit',
  message: { spender },
})

type Call = { url: string; method?: string; body?: unknown }

function jsonResponse(body: unknown, status = 200): Awaited<ReturnType<FetchLike>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

function approveCalldata(ownerSpender: string, amount: bigint): string {
  const address = ownerSpender.slice(2).toLowerCase().padStart(64, '0')
  const value = amount.toString(16).padStart(64, '0')
  return `0x095ea7b3${address}${value}`
}

function evmRequest(overrides?: Partial<QuoteRequest>): QuoteRequest {
  return {
    tokenIn: evmUsdc,
    tokenOut: evmWeth,
    amountIn: 1_000_000n,
    taker: evmTaker,
    ...overrides,
  }
}

function solanaRequest(overrides?: Partial<QuoteRequest>): QuoteRequest {
  return {
    tokenIn: solUsdc,
    tokenOut: solWsol,
    amountIn: 1_000_000n,
    taker: solTaker,
    ...overrides,
  }
}

function transport(handler: (call: Call) => unknown) {
  const calls: Call[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    const call: Call = {
      url,
      ...(init?.method ? { method: init.method } : {}),
      ...(init?.body ? { body: JSON.parse(init.body) as unknown } : {}),
    }
    calls.push(call)
    return jsonResponse(handler(call))
  }
  return {
    calls,
    quoter: new FlashQuoteTransport({
      apiKey: 'flash-key',
      fetch: fetchImpl,
      sleep: async () => undefined,
      pollIntervalMs: 1,
    }),
  }
}

function chainRpc(blockhash = solWsol.address): { rpc: SvmRpcLike; calls: string[] } {
  const calls: string[] = []
  const rpc: SvmRpcLike = {
    getLatestBlockhash: () => ({
      send: async () => {
        calls.push('getLatestBlockhash')
        return { value: { blockhash, lastValidBlockHeight: 1n } }
      },
    }),
    getSignatureStatuses: () => ({
      send: async () => {
        calls.push('getSignatureStatuses')
        return {
          value: [{ slot: 1n, confirmationStatus: 'confirmed', err: null }],
        }
      },
    }),
    getTransaction: () => ({
      send: async () => null,
    }),
  }
  return { rpc, calls }
}

describe('FlashQuoteTransport', () => {
  it('requires an api key', () => {
    expect(() => new FlashQuoteTransport({ apiKey: '' })).toThrow(SendorConfigError)
  })

  it('quotes same-chain EVM and Solana markets only', () => {
    const { quoter } = transport(() => ({}))
    expect(quoter.supports(evmRequest())).toBe(true)
    expect(quoter.supports(solanaRequest())).toBe(true)
    expect(
      quoter.supports(evmRequest({ tokenOut: { ...evmWeth, chainId: 1 } })),
    ).toBe(false)
    expect(
      quoter.supports(evmRequest({ tokenIn: { ...evmUsdc, chainId: 777 } })),
    ).toBe(false)
  })

  it('posts an exact-in sell and parses the EVM allowance', async () => {
    const amount = 2n ** 256n - 1n
    const { calls, quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_1',
          to: { amount: '0.000398637912760113' },
          evm: {
            approveTx: {
              to: evmUsdc.address,
              data: approveCalldata(spender, amount),
            },
            permitTypedData: '',
            orderTypedData,
          },
        }
      }
      return { orderId: 'ord_1' }
    })

    const quote = await quoter.quote(evmRequest())
    expect(calls[0]?.body).toMatchObject({
      targetChain: 'base',
      contraChain: 'base',
      targetAsset: evmUsdc.address,
      contraAsset: evmWeth.address,
      side: 'sell',
      qty: '1',
      orderType: 'market',
      maxSlippage: '0.005',
      funderAddress: evmTaker,
    })
    expect(quote.kind).toBe('same-chain')
    expect(quote.expectedAmountOut).toBe(398637912760113n)
    expect(quote.allowance).toEqual({ spender, amount })
    if (!quote.executeOrigin) throw new Error('missing executeOrigin')

    const signed: Eip712TypedData[] = []
    const submitted = await quote.executeOrigin(async (typedData) => {
      signed.push(typedData)
      return '0xsig'
    })
    expect(submitted.hash).toBe('ord_1')
    expect(signed).toHaveLength(1)
    expect(signed[0]?.domain.chainId).toBe(8453)
    expect(signed[0]?.types.EIP712Domain).toBeUndefined()
    expect(signed[0]?.message.salt).toBe('999')
    expect(calls[1]?.body).toMatchObject({
      quoteId: 'q_1',
      userSignature: '0xsig',
      evmOrderTypedData: orderTypedData,
      funderAddress: evmTaker,
    })
    expect(calls[1]?.body).not.toHaveProperty('svmNonce')
  })

  it('signs a permit and echoes both typed-data strings', async () => {
    const { calls, quoter } = transport((call) => {
      if (call.url.endsWith('/order')) return { orderId: 'ord_1' }
      return {
        quoteId: 'q_1',
        to: { amount: '1' },
        evm: {
          approveTx: null,
          permitTypedData,
          orderTypedData,
        },
      }
    })
    const quote = await quoter.quote(evmRequest())
    if (!quote.executeOrigin) throw new Error('missing executeOrigin')
    await quote.executeOrigin(async () => '0xsig')
    const order = calls.find((call) => call.url.endsWith('/order'))
    expect(order?.body).toMatchObject({
      evmPermitTypedData: permitTypedData,
      evmPermitSignature: '0xsig',
      evmOrderTypedData: orderTypedData,
    })
  })

  it('submits a native EVM wrap before the order', async () => {
    const { calls, quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_1',
          to: { amount: '1' },
          evm: { approveTx: null, permitTypedData: '', orderTypedData },
          wrap: { evmTx: { to: evmWeth.address, data: '0xd0e30db0', value: '1000000000000000000' } },
        }
      }
      if (call.url.endsWith('/setup-transaction')) return { status: 'confirmed' }
      return { orderId: 'ord_1' }
    })
    const quote = await quoter.quote(
      evmRequest({ tokenIn: { ...evmUsdc, address: nativeEvm, decimals: 18 }, amountIn: 10n ** 18n }),
    )
    expect(calls[0]?.body).toMatchObject({ targetAsset: nativeEvm, qty: '1' })
    if (!quote.executeOrigin) throw new Error('missing executeOrigin')
    await quote.executeOrigin(
      async () => '0xsig',
      async (prepared) => {
        expect(prepared).toMatchObject({ to: evmWeth.address, data: '0xd0e30db0', value: 10n ** 18n })
        const signed: SignedTx = { vm: 'evm', chainId: 8453, serialized: '0x02wrap' }
        return signed
      },
    )
    expect(calls.map((call) => call.url)).toEqual([
      `${FLASH_API_BASE_URL}/quote`,
      `${FLASH_API_BASE_URL}/setup-transaction`,
      `${FLASH_API_BASE_URL}/order`,
    ])
    expect(calls[1]?.body).toEqual({ signedSetupTx: '0x02wrap' })
  })

  it('stops when a native EVM wrap is still pending', async () => {
    const { quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_1',
          to: { amount: '1' },
          evm: { approveTx: null, permitTypedData: '', orderTypedData },
          wrap: { evmTx: { to: evmWeth.address, data: '0xd0e30db0', value: '1' } },
        }
      }
      return { status: 'pending' }
    })
    const quote = await quoter.quote(
      evmRequest({ tokenIn: { ...evmUsdc, address: nativeEvm, decimals: 18 } }),
    )
    if (!quote.executeOrigin) throw new Error('missing executeOrigin')
    await expect(
      quote.executeOrigin(async () => '0xsig', async () => ({
        vm: 'evm',
        chainId: 8453,
        serialized: '0x02wrap',
      })),
    ).rejects.toThrow(/still pending/)
  })

  it('polls until the order is filled and maps the received amount', async () => {
    const statuses = ['ORDER_STATUS_ACCEPTED', 'ORDER_STATUS_FILLED']
    const { quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_1',
          to: { amount: '2' },
          evm: { approveTx: null, permitTypedData: '', orderTypedData },
        }
      }
      if (call.url.includes('/orders/')) {
        const status = statuses.shift()
        return {
          order: { status, filled: { contraAmount: status === 'ORDER_STATUS_FILLED' ? '1.5' : null } },
          fills: [{ transactionId: '0xfill', contraAmount: '1.5' }],
        }
      }
      return { orderId: 'ord_1' }
    })
    const quote = await quoter.quote(evmRequest())
    if (!quote.waitForFill) throw new Error('missing waitForFill')
    const result = await quote.waitForFill({ originHash: 'ord_1' })
    expect(result).toMatchObject({
      status: 'success',
      chainType: 'evm',
      amountOut: 1_500_000_000_000_000_000n,
      transactionId: '0xfill',
    })
  })

  it('returns a failed result when Flash closes the order', async () => {
    const { quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_1',
          to: { amount: '2' },
          evm: { approveTx: null, permitTypedData: '', orderTypedData },
        }
      }
      return {
        order: { status: 'ORDER_STATUS_CANCELLED', closeReason: 'REASON_MAXIMUM_SLIPPAGE_EXCEEDED' },
        fills: [],
      }
    })
    const quote = await quoter.quote(evmRequest())
    if (!quote.waitForFill) throw new Error('missing waitForFill')
    const result = await quote.waitForFill({ originHash: 'ord_1' })
    expect(result.status).toBe('failed')
    if (result.status === 'failed') {
      expect(result.error.message).toContain('REASON_MAXIMUM_SLIPPAGE_EXCEEDED')
    }
  })

  it('signs a Solana order message and echoes nonce and deadline', async () => {
    const signature = new Uint8Array(64).fill(7)
    const { calls, quoter } = transport((call) => {
      if (call.url.endsWith('/order')) return { orderId: 'ord_1' }
      return {
        quoteId: 'q_sol',
        to: { amount: '0.5' },
        evm: null,
        svm: {
          ataSetupIxs: null,
          delegateIx: null,
          sponsoredDelegateTx: 'sponsored-tx',
          orderMessage: 'DFS|m=mint|t=1000000|h=abc',
          nonce: '9',
          deadline: '1700000000',
        },
      }
    })
    const quote = await quoter.quote(solanaRequest())
    expect(calls[0]?.body).toMatchObject({
      targetChain: 'solana',
      targetAsset: solUsdc.address,
      contraAsset: solWsol.address,
      side: 'sell',
      qty: '1',
    })
    expect(calls[0]?.body).not.toHaveProperty('svmUseNativeSOL')
    if (!quote.executeSvmOrigin) throw new Error('missing executeSvmOrigin')
    const submitted = await quote.executeSvmOrigin({
      signMessage: async (message) => {
        expect(new TextDecoder().decode(message)).toBe('DFS|m=mint|t=1000000|h=abc')
        return signature
      },
      signTransaction: async (prepared) => ({
        vm: 'svm',
        chainId: prepared.chainId,
        serialized: `${prepared.serialized}-signed`,
      }),
    })
    expect(submitted.hash).toBe('ord_1')
    expect(calls[1]?.body).toMatchObject({
      quoteId: 'q_sol',
      userSignature: getBase58Decoder().decode(signature),
      svmNonce: '9',
      svmDeadline: '1700000000',
      svmSponsoredDelegateTx: 'sponsored-tx-signed',
    })
    expect(calls[1]?.body).not.toHaveProperty('evmOrderTypedData')
  })

  it('quotes native SOL as wSOL with svmUseNativeSOL', async () => {
    const { calls, quoter } = transport(() => ({
      quoteId: 'q_sol',
      to: { amount: '1' },
      svm: {
        orderMessage: 'DFS|m=wsol|t=1|h=abc',
        nonce: '1',
        deadline: '2',
      },
    }))
    await quoter.quote(solanaRequest({ tokenIn: { ...solWsol, address: nativeSol } }))
    expect(calls[0]?.body).toMatchObject({
      targetAsset: solWsol.address,
      svmUseNativeSOL: true,
    })
  })

  it('broadcasts Solana setup instructions through the SVM chain', async () => {
    const { calls, quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_sol',
          to: { amount: '1' },
          svm: {
            orderMessage: 'DFS|m=mint|t=1|h=abc',
            nonce: '1',
            deadline: '2',
            delegateIx: {
              programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
              accounts: [{ pubkey: solTaker, isSigner: true, isWritable: true }],
              data: getBase58Decoder().decode(Uint8Array.of(1)),
            },
          },
        }
      }
      return { orderId: 'ord_1' }
    })
    const quote = await quoter.quote(solanaRequest())
    if (!quote.executeSvmOrigin) throw new Error('missing executeSvmOrigin')
    const { rpc, calls: rpcCalls } = chainRpc()
    const broadcasted: SvmPreparedTx[] = []
    await quote.executeSvmOrigin({
      signMessage: async () => new Uint8Array(64).fill(1),
      signTransaction: async (prepared) => ({
        vm: 'svm',
        chainId: prepared.chainId,
        serialized: 'signed-setup',
      }),
      rpc,
      broadcast: async (prepared) => {
        broadcasted.push(prepared)
        return { hash: 'setup-sig' }
      },
    })
    expect(calls.map((call) => call.url)).toEqual([
      `${FLASH_API_BASE_URL}/quote`,
      `${FLASH_API_BASE_URL}/order`,
    ])
    expect(rpcCalls).toEqual(['getLatestBlockhash', 'getSignatureStatuses'])
    expect(broadcasted).toHaveLength(1)
    expect(broadcasted[0]).toMatchObject({ vm: 'svm', chainId: SOLANA_CHAIN_ID })
    expect(broadcasted[0]?.serialized.length).toBeGreaterThan(0)
  })

  it('requires the SVM chain when setup instructions are present', async () => {
    const { quoter } = transport(() => ({
      quoteId: 'q_sol',
      to: { amount: '1' },
      svm: {
        orderMessage: 'DFS|m=mint|t=1|h=abc',
        nonce: '1',
        deadline: '2',
        delegateIx: {
          programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
          accounts: [],
          data: '3',
        },
      },
    }))
    const quote = await quoter.quote(solanaRequest())
    if (!quote.executeSvmOrigin) throw new Error('missing executeSvmOrigin')
    await expect(
      quote.executeSvmOrigin({
        signMessage: async () => new Uint8Array(64),
        signTransaction: async () => ({ vm: 'svm', chainId: SOLANA_CHAIN_ID, serialized: 'x' }),
      }),
    ).rejects.toThrow(SendorConfigError)
  })

  it('posts prebuilt Solana setup transactions and skips the instruction bundle', async () => {
    const { calls, quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_sol',
          to: { amount: '1' },
          setupTxs: ['unsigned-setup'],
          svm: {
            orderMessage: 'DFS|m=mint|t=1|h=abc',
            nonce: '1',
            deadline: '2',
            delegateIx: {
              programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
              accounts: [],
              data: '3',
            },
          },
        }
      }
      if (call.url.endsWith('/setup-transaction')) return { status: 'confirmed' }
      return { orderId: 'ord_1' }
    })
    const quote = await quoter.quote(solanaRequest())
    if (!quote.executeSvmOrigin) throw new Error('missing executeSvmOrigin')
    await quote.executeSvmOrigin({
      signMessage: async () => new Uint8Array(64).fill(2),
      signTransaction: async (prepared) => ({
        vm: 'svm',
        chainId: prepared.chainId,
        serialized: `${prepared.serialized}-signed`,
      }),
    })
    expect(calls.map((call) => call.url)).toEqual([
      `${FLASH_API_BASE_URL}/quote`,
      `${FLASH_API_BASE_URL}/setup-transaction`,
      `${FLASH_API_BASE_URL}/order`,
    ])
    expect(calls[1]?.body).toEqual({ signedSetupTx: 'unsigned-setup-signed' })
  })

  it('confirms a pending Solana setup on the SVM chain before the order', async () => {
    const signedSetup = getBase64Decoder().decode(Uint8Array.of(1, ...new Uint8Array(64).fill(7)))
    const { calls, quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_sol',
          to: { amount: '1' },
          setupTxs: ['unsigned-setup'],
          svm: { orderMessage: 'DFS|m=mint|t=1|h=abc', nonce: '1', deadline: '2' },
        }
      }
      if (call.url.endsWith('/setup-transaction')) return { status: 'pending' }
      return { orderId: 'ord_1' }
    })
    const quote = await quoter.quote(solanaRequest())
    if (!quote.executeSvmOrigin) throw new Error('missing executeSvmOrigin')
    const { rpc, calls: rpcCalls } = chainRpc()
    await quote.executeSvmOrigin({
      signMessage: async () => new Uint8Array(64).fill(2),
      signTransaction: async () => ({
        vm: 'svm',
        chainId: SOLANA_CHAIN_ID,
        serialized: signedSetup,
      }),
      rpc,
    })
    expect(calls.map((call) => call.url)).toEqual([
      `${FLASH_API_BASE_URL}/quote`,
      `${FLASH_API_BASE_URL}/setup-transaction`,
      `${FLASH_API_BASE_URL}/order`,
    ])
    expect(rpcCalls).toEqual(['getSignatureStatuses'])
  })

  it('broadcasts setup instructions with the chain prepareSend path', async () => {
    const { quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_sol',
          to: { amount: '1' },
          svm: {
            orderMessage: 'DFS|m=mint|t=1|h=abc',
            nonce: '1',
            deadline: '2',
            delegateIx: {
              programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
              accounts: [{ pubkey: solTaker, isSigner: true, isWritable: true }],
              data: getBase58Decoder().decode(Uint8Array.of(1)),
            },
          },
        }
      }
      return { orderId: 'ord_1' }
    })
    const { rpc } = chainRpc()
    const preparedSeen: SvmPreparedTx[] = []
    const orders: Array<{ applyLanding?: boolean; landing: { mev?: string } }> = []
    const submitted: string[] = []
    const chain: ChainTransport & { rpc: SvmRpcLike } = {
      chainId: SOLANA_CHAIN_ID,
      vm: 'svm',
      rpc,
      prepareSend: async (prepared, order) => {
        if (prepared.vm !== 'svm') throw new Error('expected an svm setup')
        preparedSeen.push(prepared)
        orders.push(order)
        return {
          prepared,
          submit: async (signed) => {
            submitted.push(signed.serialized)
            return { hash: 'setup-sig', landing: null }
          },
        }
      },
      waitForTransaction: async () => {
        throw new Error('unused')
      },
    }
    const wallet: SvmWalletTransport = {
      address: solTaker,
      chainId: SOLANA_CHAIN_ID,
      vm: 'svm',
      signTransaction: async (prepared) => ({
        vm: 'svm',
        chainId: prepared.chainId,
        serialized: `${prepared.serialized}-signed`,
      }),
      signMessage: async () => new Uint8Array(64).fill(1),
    }
    const sendor = new Sendor({ quoters: [quoter], chains: [chain] })
    const quote = await sendor.quote(solanaRequest())
    await sendor.send({ quote, wallet })
    expect(preparedSeen).toHaveLength(1)
    expect(orders).toEqual([{ quote, landing: {}, applyLanding: false }])
    expect(submitted).toEqual([`${preparedSeen[0]?.serialized}-signed`])
  })

  it('requires the SVM chain when a prebuilt setup is still pending', async () => {
    const { quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_sol',
          to: { amount: '1' },
          setupTxs: ['unsigned-setup'],
          svm: { orderMessage: 'DFS|m=mint|t=1|h=abc', nonce: '1', deadline: '2' },
        }
      }
      return { status: 'pending' }
    })
    const quote = await quoter.quote(solanaRequest())
    if (!quote.executeSvmOrigin) throw new Error('missing executeSvmOrigin')
    await expect(
      quote.executeSvmOrigin({
        signMessage: async () => new Uint8Array(64),
        signTransaction: async () => ({ vm: 'svm', chainId: SOLANA_CHAIN_ID, serialized: 'signed' }),
      }),
    ).rejects.toThrow(/pending Solana setup/)
  })

  it('rejects a filled order whose received amount cannot be parsed', async () => {
    const { quoter } = transport((call) => {
      if (call.url.endsWith('/quote')) {
        return {
          quoteId: 'q_1',
          to: { amount: '1' },
          evm: { approveTx: null, permitTypedData: '', orderTypedData },
        }
      }
      return {
        order: { status: 'ORDER_STATUS_FILLED', filled: { contraAmount: '1.5000000000000000001' } },
        fills: [],
      }
    })
    const quote = await quoter.quote(evmRequest())
    if (!quote.waitForFill) throw new Error('missing waitForFill')
    await expect(quote.waitForFill({ originHash: 'ord_1' })).rejects.toThrow(
      /fill amount could not be parsed/,
    )
  })

  it('rejects an unsupported chain', async () => {
    const { quoter } = transport(() => ({}))
    await expect(
      quoter.quote(evmRequest({ tokenIn: { ...evmUsdc, chainId: 777 }, tokenOut: { ...evmWeth, chainId: 777 } })),
    ).rejects.toThrow(SendorTransportError)
  })
})
