import { createSvmWalletTransport, withRpcFallback, type RpcProvider } from '@rallycash/rpc'
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createKeyPairFromPrivateKeyBytes,
  createTransactionMessage,
  decompileTransactionMessage,
  getAddressFromPublicKey,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransaction,
  type Address,
  type Instruction,
} from '@solana/kit'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SendorTransportError, SwapPreparationFailed } from '../errors.js'
import type { FetchLike } from '../http/jsonFetch.js'
import { Sendor } from '../Sendor.js'
import { usdCents, type LandingRequest, type Quote, type TokenRef } from '../types.js'
import { createSvmChainTransport, type SvmLandingConfig } from './createSvmChainTransport.js'
import { SOLANA_CHAIN_ID } from './solanaChainId.js'
import type { SvmRpcLike } from './svmRpc.js'

vi.mock('@rallycash/rpc', async () => {
  const actual = await vi.importActual<typeof import('@rallycash/rpc')>('@rallycash/rpc')
  return { ...actual, withRpcFallback: vi.fn() }
})

const RPC_A = 'https://rpc-a.example'
const RPC_B = 'https://rpc-b.example'
const EWR1_LOW = 'https://ewr1.secure.nozomi.temporal.xyz/?c=low-key'
const PIT1_LOW = 'https://pit1.secure.nozomi.temporal.xyz/?c=low-key'
const EWR1_ANTI = 'https://ewr1.secure.nozomi.temporal.xyz/?c=anti-key'
const PIT1_ANTI = 'https://pit1.secure.nozomi.temporal.xyz/?c=anti-key'
const TIP_FLOOR_URL = 'https://api.nozomi.temporal.xyz/tip_floor'

const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
const COMPUTE_BUDGET = address('ComputeBudget111111111111111111111111111111')
const SWAP_PROGRAM = address('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
const POOL = address('58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2')
const ORACLE = address('7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE')
const LOOKUP_TABLE = address('2immgwYNHBbyVQKVGCEkgWpi53bLwWNRMB5G2nbgYV17')
const NOZOMI_TIP_ACCOUNTS: ReadonlySet<string> = new Set([
  'TEMPaMeCRFAS9EKF53Jd6KpHxgL47uWLcpFArU1Fanq',
  'noz3jAjPiHuBPqiSPkkugaJDkJscPuRhYnSpbi8UvC4',
  'noz3str9KXfpKknefHji8L1mPgimezaiUyCHYMDv1GE',
  'noz6uoYCDijhu1V7cutCpwxNiSovEwLdRHPwmgCGDNo',
  'noz9EPNcT7WH6Sou3sr3GGjHQYVkN3DNirpbvDkv9YJ',
  'nozc5yT15LazbLTFVZzoNZCwjh3yUtW86LoUyqsBu4L',
  'nozFrhfnNGoyqwVuwPAW4aaGqempx4PU6g6D9CJMv7Z',
  'nozievPk7HyK1Rqy1MPJwVQ7qQg2QoJGyP71oeDwbsu',
  'noznbgwYnBLDHu8wcQVCEw6kDrXkPdKkydGJGNXGvL7',
  'nozNVWs5N8mgzuD3qigrCG2UoKxZttxzZ85pvAQVrbP',
  'nozpEGbwx4BcGp6pvEdAh1JoC2CQGZdU6HbNP1v2p6P',
  'nozrhjhkCr3zXT3BiT4WCodYCUFeQvcdUkM7MqhKqge',
  'nozrwQtWhEdrA6W8dkbt9gnUaMs52PdAv5byipnadq3',
  'nozUacTVWub3cL4mJmGCYjKZTnE9RbdY5AP46iQgbPJ',
  'nozWCyTPppJjRuw2fpzDhhWbW355fzosWSzrrMYB1Qk',
  'nozWNju6dY353eMkMqURqwQEoM3SFgEKC6psLCSfUne',
  'nozxNBgWohjR75vdspfxR5H9ceC7XXH99xpxhVGt3Bb',
])

const USDC: TokenRef = {
  chainId: SOLANA_CHAIN_ID,
  address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  decimals: 6,
}
const BONK: TokenRef = {
  chainId: SOLANA_CHAIN_ID,
  address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  decimals: 5,
}
const WSOL: TokenRef = {
  chainId: SOLANA_CHAIN_ID,
  address: 'So11111111111111111111111111111111111111112',
  decimals: 9,
}

const provider: RpcProvider = { label: 'primary', rpcUrl: RPC_A, index: 0 }

type Taker = { address: Address; keyPair: CryptoKeyPair }

async function fixedTaker(): Promise<Taker> {
  const keyPair = await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(7))
  return { keyPair, address: await getAddressFromPublicKey(keyPair.publicKey) }
}

function computeUnitLimit(units: number): Instruction {
  const data = new Uint8Array(5)
  data[0] = 2
  new DataView(data.buffer).setUint32(1, units, true)
  return { programAddress: COMPUTE_BUDGET, data }
}

function quoteTransaction(feePayer: Address, options?: { lookupTable?: boolean }): string {
  const swap: Instruction = {
    programAddress: SWAP_PROGRAM,
    accounts: [
      { address: feePayer, role: AccountRole.WRITABLE_SIGNER },
      { address: POOL, role: AccountRole.WRITABLE },
      { address: ORACLE, role: AccountRole.READONLY },
    ],
    data: new Uint8Array([9, 9, 9]),
  }
  const message = appendTransactionMessageInstructions(
    [computeUnitLimit(200_000), swap],
    setTransactionMessageLifetimeUsingBlockhash(
      {
        blockhash: blockhash('EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k'),
        lastValidBlockHeight: 100n,
      },
      setTransactionMessageFeePayer(feePayer, createTransactionMessage({ version: 0 })),
    ),
  )
  const compiled = options?.lookupTable
    ? compileTransaction(
        compressTransactionMessageUsingAddressLookupTables(message, {
          [LOOKUP_TABLE]: [POOL, ORACLE],
        }),
      )
    : compileTransaction(message)
  return getBase64EncodedWireTransaction(compiled)
}

async function signBase64(keyPair: CryptoKeyPair, serialized: string): Promise<string> {
  const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(serialized))
  return getBase64EncodedWireTransaction(await signTransaction([keyPair], transaction))
}

function decode(serialized: string, lookupTables?: Record<Address, Address[]>) {
  const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(serialized))
  const message = decompileTransactionMessage(
    getCompiledTransactionMessageDecoder().decode(transaction.messageBytes),
    lookupTables ? { addressesByLookupTableAddress: lookupTables } : undefined,
  )
  const signed = Object.values(transaction.signatures)[0] != null
  return { signature: signed ? getSignatureFromTransaction(transaction) : null, message }
}

function tipTransfer(serialized: string, lookupTables?: Record<Address, Address[]>) {
  const { message } = decode(serialized, lookupTables)
  const transfers = message.instructions.filter(
    (instruction) => instruction.programAddress === SYSTEM_PROGRAM,
  )
  if (transfers.length === 0) return null
  const [transfer] = transfers
  const data = transfer?.data
  if (transfers.length !== 1 || !data) throw new Error('expected one system transfer')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return {
    discriminator: view.getUint32(0, true),
    lamports: view.getBigUint64(4, true),
    from: transfer.accounts?.[0]?.address,
    to: transfer.accounts?.[1]?.address,
    toNozomi: NOZOMI_TIP_ACCOUNTS.has(transfer.accounts?.[1]?.address ?? ''),
  }
}

function computeUnitLimitOf(serialized: string): number | undefined {
  const { message } = decode(serialized)
  const data = message.instructions.find(
    (instruction) => instruction.programAddress === COMPUTE_BUDGET,
  )?.data
  return data ? new DataView(data.buffer, data.byteOffset).getUint32(1, true) : undefined
}

type Reply = { status: number; body: unknown }
type Post = { url: string; transaction: string; initKeys: string[]; settled: () => boolean }

function recordingFetch(options?: {
  tipFloor?: Reply
  reply?: (url: string, transaction: string) => Reply | Promise<Reply>
}) {
  const posts: Post[] = []
  const gets: string[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    if (init?.method !== 'POST') {
      gets.push(url)
      const reply = options?.tipFloor ?? {
        status: 200,
        body: [{ landed_tips_75th_percentile: 0.001, landed_tips_95th_percentile: 0.003 }],
      }
      return response(reply)
    }
    const payload = JSON.parse(init.body ?? '{}') as { params: [string, unknown] }
    let settled = false
    posts.push({
      url,
      transaction: payload.params[0],
      initKeys: Object.keys(init),
      settled: () => settled,
    })
    const reply = await (options?.reply?.(url, payload.params[0]) ?? {
      status: 200,
      body: { jsonrpc: '2.0', id: 1, result: 'provider-sig' },
    })
    settled = true
    return response(reply)
  }
  return { fetch: fetchImpl, posts, gets }
}

function response(reply: Reply) {
  return {
    ok: reply.status >= 200 && reply.status < 300,
    status: reply.status,
    json: async () => reply.body,
    text: async () => JSON.stringify(reply.body),
  }
}

function sortedUrls(posts: readonly Post[]): string[] {
  return posts.map((post) => post.url).sort()
}

async function sendThroughSendor(input: {
  fetch: FetchLike
  taker: Taker
  tokenIn: TokenRef
  tokenOut: TokenRef
  amountIn: bigint
  serialized: string
  landing?: LandingRequest
  slippageBps?: number
  withTemporal?: boolean
  landingConfig?: SvmLandingConfig
  signOverride?: string
}) {
  const chain = createSvmChainTransport({
    rpcUrls: [RPC_A, RPC_B],
    fetch: input.fetch,
    ...(input.withTemporal === false
      ? {}
      : {
          landing: input.landingConfig ?? {
            temporal: { lowLatencyKey: 'low-key', antiMevKey: 'anti-key' },
          },
        }),
  })
  const signedByWallet: string[] = []
  const wallet = createSvmWalletTransport({
    chainId: SOLANA_CHAIN_ID,
    address: input.taker.address,
    signTransaction: async ({ serialized }) => {
      const signed = await signBase64(input.taker.keyPair, input.signOverride ?? serialized)
      signedByWallet.push(signed)
      return { serialized: signed }
    },
    signMessage: async () => new Uint8Array([1]),
  })
  const sendor = new Sendor({
    quoters: [
      {
        id: 'fixture',
        supports: () => true,
        quote: async (request): Promise<Quote> => ({
          kind: 'same-chain',
          source: 'fixture',
          tokenIn: request.tokenIn,
          tokenOut: request.tokenOut,
          amountIn: request.amountIn,
          expectedAmountOut: 1_000_000n,
          originChainId: SOLANA_CHAIN_ID,
          originVm: 'svm',
          prepared: { vm: 'svm', chainId: SOLANA_CHAIN_ID, serialized: input.serialized },
        }),
      },
    ],
    chains: [chain],
    defaultWallet: wallet,
  })
  const quote = await sendor.quote({
    tokenIn: input.tokenIn,
    tokenOut: input.tokenOut,
    amountIn: input.amountIn,
    taker: input.taker.address,
    ...(input.slippageBps !== undefined ? { slippageBps: input.slippageBps } : {}),
  })
  const swap = await sendor.send({
    quote,
    ...(input.landing ? { landing: input.landing } : {}),
  })
  return { swap, signedByWallet }
}

async function usdcSend(
  dollars: bigint,
  options?: Partial<Parameters<typeof sendThroughSendor>[0]>,
) {
  const taker = await fixedTaker()
  const recorder = recordingFetch()
  const result = await sendThroughSendor({
    fetch: recorder.fetch,
    taker,
    tokenIn: USDC,
    tokenOut: BONK,
    amountIn: dollars * 1_000_000n,
    serialized: quoteTransaction(taker.address),
    ...options,
  })
  return { ...result, ...recorder, taker }
}

describe('Sendor.send on a Solana transport with Temporal landing', () => {
  beforeEach(() => {
    vi.mocked(withRpcFallback).mockReset()
    vi.mocked(withRpcFallback).mockImplementation(() => new Promise(() => undefined))
  })

  it('tips a $25 USDC order from the p75 floor and races Temporal low-latency plus every rpc', async () => {
    const { swap, posts, gets, taker } = await usdcSend(25n)

    expect(gets).toEqual([TIP_FLOOR_URL])
    expect(sortedUrls(posts)).toEqual([EWR1_LOW, PIT1_LOW, RPC_A, RPC_B].sort())
    const posted = posts[0]?.transaction ?? ''
    expect(posts.every((post) => post.transaction === posted)).toBe(true)
    expect(tipTransfer(posted)).toEqual({
      discriminator: 2,
      lamports: 1_000_000n,
      from: taker.address,
      to: 'nozrhjhkCr3zXT3BiT4WCodYCUFeQvcdUkM7MqhKqge',
      toNozomi: true,
    })
    expect(computeUnitLimitOf(posted)).toBe(201_000)
    expect(swap.hash).toBe(decode(posted).signature)
    expect(swap.landing).toEqual({
      tipLamports: 1_000_000n,
      mev: 'fast',
      tipSkipped: null,
      targets: ['temporal:ewr1', 'temporal:pit1', 'rpc:0', 'rpc:1'],
      acceptedBy: 'temporal:ewr1',
    })
  })

  it('routes an explicit secure order to the anti-MEV key only', async () => {
    const { swap, posts } = await usdcSend(25n, { landing: { mev: 'secure' } })

    expect(sortedUrls(posts)).toEqual([EWR1_ANTI, PIT1_ANTI])
    expect(tipTransfer(posts[0]?.transaction ?? '')?.lamports).toBe(1_000_000n)
    expect(swap.landing?.mev).toBe('secure')
  })

  it('sends a $1 auto order untipped to the rpc urls only', async () => {
    const { swap, posts, signedByWallet } = await usdcSend(1n)

    expect(sortedUrls(posts)).toEqual([RPC_A, RPC_B])
    expect(posts[0]?.transaction).toBe(signedByWallet[0])
    expect(tipTransfer(posts[0]?.transaction ?? '')).toBeNull()
    expect(computeUnitLimitOf(posts[0]?.transaction ?? '')).toBe(200_000)
    expect(swap.landing).toEqual({
      tipLamports: null,
      mev: 'fast',
      tipSkipped: 'below-tip-threshold',
      targets: ['rpc:0', 'rpc:1'],
      acceptedBy: 'rpc:0',
    })
  })

  it('tips the minimum and skips public rpcs for an explicit reduced order at $1', async () => {
    const { swap, posts } = await usdcSend(1n, { landing: { mev: 'reduced' } })

    expect(sortedUrls(posts)).toEqual([EWR1_ANTI, PIT1_ANTI])
    expect(tipTransfer(posts[0]?.transaction ?? '')?.lamports).toBe(1_000_000n)
    expect(swap.landing?.tipLamports).toBe(1_000_000n)
  })

  it('auto-picks reduced for a $500 order with 1% slippage', async () => {
    const { swap, posts } = await usdcSend(500n, { slippageBps: 100 })

    expect(sortedUrls(posts)).toEqual([EWR1_ANTI, PIT1_ANTI])
    expect(swap.landing?.mev).toBe('reduced')
  })

  it('keeps fast for a $500 order with 0.5% slippage', async () => {
    const { swap, posts } = await usdcSend(500n, { slippageBps: 50 })

    expect(sortedUrls(posts)).toEqual([EWR1_LOW, PIT1_LOW, RPC_A, RPC_B].sort())
    expect(swap.landing?.mev).toBe('fast')
  })

  it('prices from the default floor when tip_floor fails', async () => {
    const taker = await fixedTaker()
    const recorder = recordingFetch({ tipFloor: { status: 500, body: null } })
    await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 50_000_000n,
      serialized: quoteTransaction(taker.address),
    })

    expect(tipTransfer(recorder.posts[0]?.transaction ?? '')?.lamports).toBe(10_000_000n)
  })

  it('caps a $5 order at 5_000_000 lamports when the floor is higher', async () => {
    const taker = await fixedTaker()
    const recorder = recordingFetch({
      tipFloor: {
        status: 200,
        body: [{ landed_tips_75th_percentile: 0.02, landed_tips_95th_percentile: 0.05 }],
      },
    })
    await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 5_000_000n,
      serialized: quoteTransaction(taker.address),
    })

    expect(tipTransfer(recorder.posts[0]?.transaction ?? '')?.lamports).toBe(5_000_000n)
  })

  it('tips the minimum on an unknown-value pair with the low-latency key', async () => {
    const taker = await fixedTaker()
    const recorder = recordingFetch()
    const { swap } = await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: BONK,
      tokenOut: WSOL,
      amountIn: 123_456n,
      serialized: quoteTransaction(taker.address),
    })

    expect(sortedUrls(recorder.posts)).toEqual([EWR1_LOW, PIT1_LOW, RPC_A, RPC_B].sort())
    expect(tipTransfer(recorder.posts[0]?.transaction ?? '')?.lamports).toBe(1_000_000n)
    expect(swap.landing?.mev).toBe('fast')
  })

  it('sends a tipped fast order only to the regions the host lists', async () => {
    const taker = await fixedTaker()
    const recorder = recordingFetch()
    const ams = 'https://ams1.secure.nozomi.temporal.xyz/?c=low-key'
    await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 25_000_000n,
      serialized: quoteTransaction(taker.address),
      landingConfig: {
        temporal: {
          lowLatencyKey: 'low-key',
          antiMevKey: 'anti-key',
          regions: [{ id: 'ams1', url: 'https://ams1.secure.nozomi.temporal.xyz/' }],
        },
      },
    })

    expect(sortedUrls(recorder.posts)).toEqual([ams, RPC_A, RPC_B].sort())
  })

  it('keeps public rpc off a tipped fast send when publicRpc is never', async () => {
    const taker = await fixedTaker()
    const recorder = recordingFetch()
    await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 25_000_000n,
      serialized: quoteTransaction(taker.address),
      landingConfig: {
        temporal: { lowLatencyKey: 'low-key', antiMevKey: 'anti-key' },
        publicRpc: 'never',
      },
    })

    expect(sortedUrls(recorder.posts)).toEqual([EWR1_LOW, PIT1_LOW].sort())
  })

  it('uses the host tip minimum and tip account when the order value is unknown', async () => {
    const taker = await fixedTaker()
    const recorder = recordingFetch()
    const tipAccount = 'TEMPaMeCRFAS9EKF53Jd6KpHxgL47uWLcpFArU1Fanq'
    await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: BONK,
      tokenOut: WSOL,
      amountIn: 123_456n,
      serialized: quoteTransaction(taker.address),
      landingConfig: {
        temporal: { lowLatencyKey: 'low-key', antiMevKey: 'anti-key' },
        tip: { minLamports: 2_000_000n, accounts: [tipAccount] },
      },
    })

    const transfer = tipTransfer(recorder.posts[0]?.transaction ?? '')
    expect(transfer?.lamports).toBe(2_000_000n)
    expect(transfer?.to).toBe(tipAccount)
  })

  it('rejects a tip bracket whose percentile has no floor fallback', () => {
    expect(() =>
      createSvmChainTransport({
        rpcUrls: [RPC_A],
        landing: {
          temporal: { lowLatencyKey: 'low-key', antiMevKey: 'anti-key' },
          tip: {
            brackets: [{ maxCents: null, tip: { percentile: 'p50', capLamports: 1n } }],
          },
        },
      }),
    ).toThrow(/p50/)
  })

  it('uses the caller order value over the quote', async () => {
    const taker = await fixedTaker()
    const recorder = recordingFetch()
    const { swap } = await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: BONK,
      tokenOut: WSOL,
      amountIn: 123_456n,
      serialized: quoteTransaction(taker.address),
      landing: { orderValueUsdCents: usdCents(150n) },
    })

    expect(sortedUrls(recorder.posts)).toEqual([RPC_A, RPC_B])
    expect(swap.landing?.tipSkipped).toBe('below-tip-threshold')
  })

  it('submits a setup send on public RPC without a swap tip', async () => {
    const taker = await fixedTaker()
    const recorder = recordingFetch()
    const serialized = quoteTransaction(taker.address)
    const chain = createSvmChainTransport({
      rpcUrls: [RPC_A, RPC_B],
      fetch: recorder.fetch,
      landing: {
        temporal: { lowLatencyKey: 'low-key', antiMevKey: 'anti-key' },
      },
    })
    const quote: Quote = {
      kind: 'same-chain',
      source: 'fixture',
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 50_000_000n,
      expectedAmountOut: 1_000_000n,
      originChainId: SOLANA_CHAIN_ID,
      originVm: 'svm',
      prepared: { vm: 'svm', chainId: SOLANA_CHAIN_ID, serialized },
    }
    const pending = await chain.prepareSend(
      { vm: 'svm', chainId: SOLANA_CHAIN_ID, serialized },
      { quote, landing: { mev: 'secure' }, applyLanding: false },
    )

    expect(pending.prepared).toEqual({ vm: 'svm', chainId: SOLANA_CHAIN_ID, serialized })
    const submitted = await pending.submit({
      vm: 'svm',
      chainId: SOLANA_CHAIN_ID,
      serialized: await signBase64(taker.keyPair, serialized),
    })

    expect(submitted.landing).toBeNull()
    expect(recorder.gets).toEqual([])
    expect(sortedUrls(recorder.posts)).toEqual([RPC_A, RPC_B].sort())
    expect(tipTransfer(recorder.posts[0]?.transaction ?? '')).toBeNull()
  })

  it('resolves on the first accepting target without aborting the slower ones', async () => {
    let releaseEwr1: (reply: Reply) => void = () => undefined
    const taker = await fixedTaker()
    const recorder = recordingFetch({
      reply: (url) => {
        if (url === EWR1_LOW) return new Promise<Reply>((resolve) => (releaseEwr1 = resolve))
        if (url === PIT1_LOW) return { status: 200, body: { jsonrpc: '2.0', id: 1, result: 'x' } }
        return { status: 500, body: { jsonrpc: '2.0', id: 1, error: { message: 'down' } } }
      },
    })
    const { swap } = await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 25_000_000n,
      serialized: quoteTransaction(taker.address),
    })

    expect(swap.landing?.acceptedBy).toBe('temporal:pit1')
    const ewr1 = recorder.posts.find((post) => post.url === EWR1_LOW)
    expect(ewr1?.initKeys).toEqual(['method', 'headers', 'body'])
    expect(ewr1?.settled()).toBe(false)
    releaseEwr1({ status: 200, body: { jsonrpc: '2.0', id: 1, result: 'late' } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ewr1?.settled()).toBe(true)
  })

  it('counts already-processed as success only when it names the local signature', async () => {
    const alreadyProcessed = (signature: string): Reply => ({
      status: 200,
      body: {
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32002, message: `Transaction ${signature} has already been processed` },
      },
    })
    const rejectAllBut = (accept: (transaction: string) => Reply) => (url: string, tx: string) =>
      url === EWR1_LOW
        ? accept(tx)
        : { status: 503, body: { jsonrpc: '2.0', id: 1, error: { message: 'busy' } } }

    const taker = await fixedTaker()
    const own = recordingFetch({
      reply: rejectAllBut((tx) => alreadyProcessed(decode(tx).signature)),
    })
    const accepted = await sendThroughSendor({
      fetch: own.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 25_000_000n,
      serialized: quoteTransaction(taker.address),
    })
    expect(accepted.swap.landing?.acceptedBy).toBe('temporal:ewr1')
    expect(accepted.swap.hash).toBe(decode(own.posts[0]?.transaction ?? '').signature)

    const foreign = recordingFetch({
      reply: rejectAllBut(() =>
        alreadyProcessed(
          '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW',
        ),
      ),
    })
    const rejected = await sendThroughSendor({
      fetch: foreign.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 25_000_000n,
      serialized: quoteTransaction(taker.address),
    })
    expect(rejected.swap.hash).toBe('')
    const result = await rejected.swap.waitForSwapResult()
    expect(result.status).toBe('failed')
  })

  it('fails a secure send when the wallet strips the tip, and drops a fast send to rpc', async () => {
    const taker = await fixedTaker()
    const serialized = quoteTransaction(taker.address)
    const secure = recordingFetch()
    const thrown = await sendThroughSendor({
      fetch: secure.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 25_000_000n,
      serialized,
      landing: { mev: 'secure' },
      signOverride: serialized,
    }).then(
      () => null,
      (error: unknown) => error,
    )
    expect(SwapPreparationFailed.matchesError(thrown)).toBe(true)
    const cause = thrown instanceof Error ? thrown.cause : null
    expect(SendorTransportError.matchesError(cause)).toBe(true)
    expect(cause instanceof Error ? cause.message : '').toBe('secure send has no landing tip')
    expect(secure.posts).toEqual([])

    const fast = recordingFetch()
    const { swap } = await sendThroughSendor({
      fetch: fast.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 25_000_000n,
      serialized,
      landing: { mev: 'fast' },
      signOverride: serialized,
    })
    expect(sortedUrls(fast.posts)).toEqual([RPC_A, RPC_B])
    expect(tipTransfer(fast.posts[0]?.transaction ?? '')).toBeNull()
    expect(swap.landing).toEqual({
      tipLamports: null,
      mev: 'fast',
      tipSkipped: 'removed-by-signer',
      targets: ['rpc:0', 'rpc:1'],
      acceptedBy: 'rpc:0',
    })
  })

  it('posts the unchanged quote bytes to every rpc when landing is not configured', async () => {
    const taker = await fixedTaker()
    const serialized = quoteTransaction(taker.address)
    const recorder = recordingFetch()
    const { swap, signedByWallet } = await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 25_000_000n,
      serialized,
      withTemporal: false,
    })

    expect(recorder.gets).toEqual([])
    expect(sortedUrls(recorder.posts)).toEqual([RPC_A, RPC_B])
    expect(recorder.posts.map((post) => post.transaction)).toEqual([
      signedByWallet[0],
      signedByWallet[0],
    ])
    expect(decode(signedByWallet[0] ?? '').message.instructions).toEqual(
      decode(serialized).message.instructions,
    )
    expect(swap.landing).toBeNull()
  })

  it('inserts the tip into a lookup-table message without moving the swap accounts', async () => {
    const taker = await fixedTaker()
    const serialized = quoteTransaction(taker.address, { lookupTable: true })
    const tables = { [LOOKUP_TABLE]: [POOL, ORACLE] }
    const recorder = recordingFetch()
    await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 25_000_000n,
      serialized,
    })

    const before = decode(serialized, tables).message.instructions
    const after = decode(recorder.posts[0]?.transaction ?? '', tables).message.instructions
    const swapAccounts = (instructions: typeof before) =>
      instructions
        .find((instruction) => instruction.programAddress === SWAP_PROGRAM)
        ?.accounts?.map((account) => [account.address, account.role])
    expect(swapAccounts(before)).toEqual([
      [taker.address, AccountRole.WRITABLE_SIGNER],
      [POOL, AccountRole.WRITABLE],
      [ORACLE, AccountRole.READONLY],
    ])
    expect(swapAccounts(after)).toEqual(swapAccounts(before))
    expect(after.map((instruction) => instruction.programAddress)).toEqual([
      COMPUTE_BUDGET,
      SWAP_PROGRAM,
      SYSTEM_PROGRAM,
    ])
    expect(tipTransfer(recorder.posts[0]?.transaction ?? '', tables)).toEqual({
      discriminator: 2,
      lamports: 1_000_000n,
      from: taker.address,
      to: 'noznbgwYnBLDHu8wcQVCEw6kDrXkPdKkydGJGNXGvL7',
      toNozomi: true,
    })
  })
})

describe('svm sign and waitForSwapResult', () => {
  it('parses amountOut from token balances after a landed send', async () => {
    const taker = await fixedTaker()
    const stub: SvmRpcLike = {
      getLatestBlockhash: () => ({
        send: async () => ({ value: { blockhash: WSOL.address, lastValidBlockHeight: 1n } }),
      }),
      getSignatureStatuses: () => ({
        send: async () => ({
          value: [{ slot: 20n, confirmationStatus: 'confirmed' as const, err: null }],
        }),
      }),
      getTransaction: () => ({
        send: async () => ({
          meta: {
            preTokenBalances: [
              { mint: BONK.address, owner: taker.address, uiTokenAmount: { amount: '1' } },
            ],
            postTokenBalances: [
              { mint: BONK.address, owner: taker.address, uiTokenAmount: { amount: '6' } },
            ],
          },
          transaction: { message: { accountKeys: [{ pubkey: taker.address }] } },
        }),
      }),
    }
    vi.mocked(withRpcFallback).mockImplementation(async (fn) => fn(stub, provider))
    const recorder = recordingFetch()
    const { swap } = await sendThroughSendor({
      fetch: recorder.fetch,
      taker,
      tokenIn: USDC,
      tokenOut: BONK,
      amountIn: 1n,
      serialized: quoteTransaction(taker.address),
      withTemporal: false,
    })
    const result = await swap.waitForSwapResult()
    const signature = decode(recorder.posts[0]?.transaction ?? '').signature

    expect(result).toMatchObject({
      chainType: 'svm',
      status: 'success',
      transactionId: signature,
      signature,
      slot: 20,
      confirmationStatus: 'confirmed',
      amountIn: 1n,
      amountOut: 5n,
    })
  })
})
