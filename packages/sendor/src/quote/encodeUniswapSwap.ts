import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  parseAbiParameters,
  zeroAddress,
  type Hex,
} from 'viem'
import { CommandType, RoutePlanner, V4Actions, V4Planner } from './uniswapRoutePlanner.js'

const ROUTER_AS_RECIPIENT = '0x0000000000000000000000000000000000000002' as Hex
const CONTRACT_BALANCE = BigInt(
  '0x8000000000000000000000000000000000000000000000000000000000000000',
)
const NATIVE_SENTINEL = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

const UNIVERSAL_ROUTER_ABI = [
  {
    inputs: [
      { internalType: 'bytes', name: 'commands', type: 'bytes' },
      { internalType: 'bytes[]', name: 'inputs', type: 'bytes[]' },
      { internalType: 'uint256', name: 'deadline', type: 'uint256' },
    ],
    name: 'execute',
    outputs: [],
    stateMutability: 'payable',
    type: 'function',
  },
] as const

type HookDataConfig = {
  abiTypes: string
  abiValues: readonly unknown[]
}

const V4_HOOK_DATA_REGISTRY: Record<string, HookDataConfig> = {
  ['0xb429d62f8f3bffb98cdb9569533ea23bf0ba28cc']: {
    abiTypes: '(bytes mevModuleSwapData, bytes poolExtensionSwapData)',
    abiValues: [{ mevModuleSwapData: '0x', poolExtensionSwapData: '0x' }] as const,
  },
  ['0xd60d6b218116cfd801e28f78d011a203d2b068cc']: {
    abiTypes: '(bytes mevModuleSwapData, bytes poolExtensionSwapData)',
    abiValues: [{ mevModuleSwapData: '0x', poolExtensionSwapData: '0x' }] as const,
  },
  ['0xc8d077444625eb300a427a6dfb2b1dbf9b159040']: {
    abiTypes: 'address',
    abiValues: ['0xC3e0bf53232a46E904626bf4B4E14ED22A234c31'] as const,
  },
}

export type UniswapProtocol = 'UNIV2' | 'UNIV3' | 'UNIV4'

export type UniswapSwapHop = {
  protocol: UniswapProtocol
  tokenIn: string
  tokenOut: string
  poolAddress?: string
  poolId?: string | null
  hooks?: string | null
  fee?: number | null
  tickSpacing?: number | null
  zeroForOne?: boolean
}

export type UniswapSwapPath = {
  chainId: number
  tokenIn: string
  tokenOut: string
  hops: readonly UniswapSwapHop[]
}

export type EncodedUniswapSwap = {
  to: Hex
  data: Hex
  value: bigint
}

type EncodeUniswapSwapInput = {
  tokenIn: string
  tokenOut: string
  hops: readonly UniswapSwapHop[]
  amountIn: bigint
  minimumAmountOut: bigint
  recipient: Hex
  deadline: bigint
  universalRouter: Hex
  wrappedNative: Hex
}

function encodeV4HookData(hookAddress: string): Hex {
  if (!hookAddress) return '0x'
  const config = V4_HOOK_DATA_REGISTRY[hookAddress.toLowerCase()]
  if (!config) return '0x'
  return encodeAbiParameters(parseAbiParameters(config.abiTypes), config.abiValues as never)
}

export function isNativeAsset(address: string): boolean {
  const lower = address.toLowerCase()
  return lower === zeroAddress || lower === NATIVE_SENTINEL
}

export function encodeUniswapSwap(input: EncodeUniswapSwapInput): EncodedUniswapSwap {
  const { tokenIn, tokenOut, hops, amountIn, minimumAmountOut, recipient, deadline } = input
  if (hops.length === 0) throw new Error('At least one swap path hop is required')

  const routePlanner = new RoutePlanner()
  const inputIsNative = isNativeAsset(tokenIn)
  const outputIsNative = isNativeAsset(tokenOut)

  addSwapCommandsForPath(routePlanner, hops, amountIn, {
    inputIsNative,
    outputIsNative,
    wrappedNative: input.wrappedNative,
  })

  routePlanner.addCommand(CommandType.SWEEP, [
    outputIsNative ? zeroAddress : tokenOut,
    recipient,
    minimumAmountOut,
  ])

  const data = encodeFunctionData({
    abi: UNIVERSAL_ROUTER_ABI,
    functionName: 'execute',
    args: [routePlanner.commands, routePlanner.inputs, deadline],
  })

  return {
    to: input.universalRouter,
    data,
    value: inputIsNative ? amountIn : 0n,
  }
}

function addSwapCommandsForPath(
  planner: RoutePlanner,
  hops: readonly UniswapSwapHop[],
  inputAmount: bigint,
  opts: { inputIsNative: boolean; outputIsNative: boolean; wrappedNative: string },
): void {
  let hopIndex = 0
  const inputIsNative = opts.inputIsNative
  const outputIsNative = opts.outputIsNative
  const wrappedNative = opts.wrappedNative.toLowerCase()

  while (hopIndex < hops.length) {
    const hop = hops[hopIndex]
    if (!hop) break
    const isFirstHop = hopIndex === 0
    const hopInputAmount = isFirstHop ? inputAmount : 0n
    let payerIsUser = isFirstHop
    const v4SettlesNativeEth =
      hop.protocol === 'UNIV4' && resolveV4Currency(hop.tokenIn, hop, wrappedNative) === zeroAddress
    let spendNativeEthFromValue = false

    if (isFirstHop && inputIsNative && hop.tokenIn.toLowerCase() === wrappedNative) {
      if (v4SettlesNativeEth) {
        spendNativeEthFromValue = true
      } else {
        planner.addCommand(CommandType.WRAP_ETH, [ROUTER_AS_RECIPIENT, hopInputAmount])
        payerIsUser = false
      }
    }

    if (hop.protocol === 'UNIV3') {
      addV3SwapCommand(planner, hop, hopInputAmount, payerIsUser)
      hopIndex++
    } else if (hop.protocol === 'UNIV4') {
      const v4Hops: UniswapSwapHop[] = []
      while (hopIndex < hops.length) {
        const nextHop = hops[hopIndex]
        if (!nextHop || nextHop.protocol !== 'UNIV4') break
        v4Hops.push(nextHop)
        hopIndex++
      }
      const isLastSegment = hopIndex >= hops.length
      const wrapNativeOutput = !isLastSegment || !outputIsNative
      if (v4Hops.length === 1) {
        const singleHop = v4Hops[0]
        if (!singleHop) throw new Error('Expected V4 hop')
        addV4SwapSingleCommand(planner, singleHop, hopInputAmount, payerIsUser, wrappedNative, {
          spendNativeEthFromValue,
          wrapNativeOutput,
        })
      } else {
        addV4SwapCommand(planner, v4Hops, hopInputAmount, payerIsUser, wrappedNative, {
          spendNativeEthFromValue,
          wrapNativeOutput,
        })
      }
    } else if (hop.protocol === 'UNIV2') {
      const v2Hops: UniswapSwapHop[] = []
      while (hopIndex < hops.length) {
        const nextHop = hops[hopIndex]
        if (!nextHop || nextHop.protocol !== 'UNIV2') break
        v2Hops.push(nextHop)
        hopIndex++
      }
      addV2SwapCommand(planner, v2Hops, hopInputAmount, payerIsUser)
    } else {
      throw new Error(`Unsupported protocol: ${hop.protocol}`)
    }
  }
}

function addV2SwapCommand(
  planner: RoutePlanner,
  hops: readonly UniswapSwapHop[],
  inputAmount: bigint,
  payerIsUser: boolean,
): void {
  const firstHop = hops[0]
  if (!firstHop) throw new Error('At least one V2 hop is required')

  const path: string[] = [firstHop.tokenIn]
  for (const hop of hops) path.push(hop.tokenOut)
  const amount = inputAmount === 0n ? CONTRACT_BALANCE : inputAmount
  planner.addCommand(CommandType.V2_SWAP_EXACT_IN, [
    ROUTER_AS_RECIPIENT,
    amount,
    0n,
    path,
    payerIsUser,
  ])
}

function addV3SwapCommand(
  planner: RoutePlanner,
  hop: UniswapSwapHop,
  inputAmount: bigint,
  payerIsUser: boolean,
): void {
  const path = encodeV3Path([hop])
  const amount = inputAmount === 0n ? CONTRACT_BALANCE : inputAmount
  planner.addCommand(CommandType.V3_SWAP_EXACT_IN, [
    ROUTER_AS_RECIPIENT,
    amount,
    0n,
    path,
    payerIsUser,
  ])
}

function encodeV3Path(hops: readonly UniswapSwapHop[]): Hex {
  const firstHop = hops[0]
  if (!firstHop) throw new Error('At least one V3 hop is required')

  let path = firstHop.tokenIn.toLowerCase()
  if (!path.startsWith('0x')) path = `0x${path}`
  for (const hop of hops) {
    if (hop.fee == null) throw new Error('V3 hop requires fee')
    const feeHex = Number(hop.fee).toString(16).padStart(6, '0')
    const tokenOut = hop.tokenOut.toLowerCase().replace('0x', '')
    path = path + feeHex + tokenOut
  }
  return path as Hex
}

function addV4SwapCommand(
  planner: RoutePlanner,
  hops: readonly UniswapSwapHop[],
  inputAmount: bigint,
  payerIsUser: boolean,
  wrappedNative: string,
  opts: { spendNativeEthFromValue?: boolean; wrapNativeOutput?: boolean } = {},
): void {
  const spendNativeEthFromValue = opts.spendNativeEthFromValue ?? false
  const wrapNativeOutput = opts.wrapNativeOutput ?? true
  const firstHop = hops[0]
  const lastHop = hops[hops.length - 1]
  if (!firstHop || !lastHop) throw new Error('At least one V4 hop is required')

  const v4Planner = new V4Planner()
  const openDelta = 0n
  const pathKeys = hops.map((hop) => buildV4PathKey(hop, wrappedNative))

  const firstPoolKey = buildV4PoolKey(firstHop, wrappedNative)
  const resolvedTokenIn = resolveV4Currency(firstHop.tokenIn, firstHop, wrappedNative)
  const firstZeroForOne = resolvedTokenIn === firstPoolKey.currency0
  const inputCurrency = firstZeroForOne ? firstPoolKey.currency0 : firstPoolKey.currency1
  const inputIsNativeEth = inputCurrency === zeroAddress

  const lastPoolKey = buildV4PoolKey(lastHop, wrappedNative)
  const lastZeroForOne = resolveV4Currency(lastHop.tokenIn, lastHop, wrappedNative) === lastPoolKey.currency0
  const outputCurrency = lastZeroForOne ? lastPoolKey.currency1 : lastPoolKey.currency0
  const outputIsNativeEth = outputCurrency === zeroAddress

  if (inputIsNativeEth && payerIsUser && !spendNativeEthFromValue) {
    planner.addCommand(CommandType.PERMIT2_TRANSFER_FROM, [
      wrappedNative,
      ROUTER_AS_RECIPIENT,
      inputAmount,
    ])
    planner.addCommand(CommandType.UNWRAP_WETH, [ROUTER_AS_RECIPIENT, 0n])
  } else if (inputIsNativeEth && !payerIsUser && !spendNativeEthFromValue) {
    planner.addCommand(CommandType.UNWRAP_WETH, [ROUTER_AS_RECIPIENT, 0n])
  }

  if (inputAmount === 0n) {
    v4Planner.addAction(V4Actions.SETTLE, [
      inputCurrency,
      CONTRACT_BALANCE,
      inputIsNativeEth ? false : payerIsUser,
    ])
  }

  v4Planner.addAction(V4Actions.SWAP_EXACT_IN, [[resolvedTokenIn, pathKeys, inputAmount, 0n]])

  if (inputIsNativeEth) {
    v4Planner.addAction(V4Actions.SETTLE, [zeroAddress, openDelta, false])
  } else if (payerIsUser) {
    v4Planner.addAction(V4Actions.SETTLE, [inputCurrency, openDelta, true])
  } else {
    v4Planner.addAction(V4Actions.SETTLE_ALL, [inputCurrency, openDelta])
  }

  v4Planner.addAction(V4Actions.TAKE, [outputCurrency, ROUTER_AS_RECIPIENT, openDelta])
  planner.addCommand(CommandType.V4_SWAP, [v4Planner.finalize()])

  if (outputIsNativeEth && wrapNativeOutput) {
    planner.addCommand(CommandType.WRAP_ETH, [ROUTER_AS_RECIPIENT, CONTRACT_BALANCE])
  }
}

function addV4SwapSingleCommand(
  planner: RoutePlanner,
  hop: UniswapSwapHop,
  inputAmount: bigint,
  payerIsUser: boolean,
  wrappedNative: string,
  opts: { spendNativeEthFromValue?: boolean; wrapNativeOutput?: boolean } = {},
): void {
  const spendNativeEthFromValue = opts.spendNativeEthFromValue ?? false
  const wrapNativeOutput = opts.wrapNativeOutput ?? true
  const v4Planner = new V4Planner()
  const openDelta = 0n
  const hopAmountIn = inputAmount

  const poolKey = buildV4PoolKey(hop, wrappedNative)
  const resolvedTokenIn = resolveV4Currency(hop.tokenIn, hop, wrappedNative)
  const resolvedTokenOut = resolveV4Currency(hop.tokenOut, hop, wrappedNative)
  const zeroForOne = resolvedTokenIn === poolKey.currency0
  const inputIsNativeEth = resolvedTokenIn === zeroAddress
  const outputIsNativeEth = resolvedTokenOut === zeroAddress

  if (inputIsNativeEth && payerIsUser && !spendNativeEthFromValue) {
    planner.addCommand(CommandType.PERMIT2_TRANSFER_FROM, [
      wrappedNative,
      ROUTER_AS_RECIPIENT,
      hopAmountIn,
    ])
    planner.addCommand(CommandType.UNWRAP_WETH, [ROUTER_AS_RECIPIENT, 0n])
  } else if (inputIsNativeEth && !payerIsUser && !spendNativeEthFromValue) {
    planner.addCommand(CommandType.UNWRAP_WETH, [ROUTER_AS_RECIPIENT, 0n])
  }

  const swapParams = {
    poolKey: {
      currency0: poolKey.currency0,
      currency1: poolKey.currency1,
      fee: poolKey.fee,
      tickSpacing: poolKey.tickSpacing,
      hooks: poolKey.hooks,
    },
    zeroForOne,
    amountIn: hopAmountIn,
    amountOutMinimum: 0n,
    hookData: encodeV4HookData(poolKey.hooks),
  }

  if (hopAmountIn === 0n) {
    v4Planner.addAction(V4Actions.SETTLE, [
      resolvedTokenIn,
      CONTRACT_BALANCE,
      inputIsNativeEth ? false : payerIsUser,
    ])
  }

  v4Planner.addAction(V4Actions.SWAP_EXACT_IN_SINGLE, [swapParams])

  if (inputIsNativeEth) {
    v4Planner.addAction(V4Actions.SETTLE, [zeroAddress, openDelta, false])
  } else if (payerIsUser) {
    v4Planner.addAction(V4Actions.SETTLE, [resolvedTokenIn, openDelta, true])
  } else {
    v4Planner.addAction(V4Actions.SETTLE_ALL, [resolvedTokenIn, openDelta])
  }

  v4Planner.addAction(V4Actions.TAKE, [resolvedTokenOut, ROUTER_AS_RECIPIENT, openDelta])
  planner.addCommand(CommandType.V4_SWAP, [v4Planner.finalize()])

  if (outputIsNativeEth && wrapNativeOutput) {
    planner.addCommand(CommandType.WRAP_ETH, [ROUTER_AS_RECIPIENT, CONTRACT_BALANCE])
  }
}

function isV4NativeEthPool(hop: UniswapSwapHop, wrappedNative: string): boolean {
  if (!hop.poolId || hop.fee == null || hop.tickSpacing == null) return false

  const tokenA = hop.tokenIn.toLowerCase()
  const tokenB = hop.tokenOut.toLowerCase()
  if (tokenA !== wrappedNative && tokenB !== wrappedNative) return false

  const hooks = (hop.hooks || zeroAddress).toLowerCase()
  const nativeA = tokenA === wrappedNative ? zeroAddress : tokenA
  const nativeB = tokenB === wrappedNative ? zeroAddress : tokenB
  const [nat0, nat1] = nativeA < nativeB ? [nativeA, nativeB] : [nativeB, nativeA]

  const nativePoolId = keccak256(
    encodeAbiParameters(
      [
        { type: 'address' },
        { type: 'address' },
        { type: 'uint24' },
        { type: 'int24' },
        { type: 'address' },
      ],
      [nat0 as Hex, nat1 as Hex, hop.fee, hop.tickSpacing, hooks as Hex],
    ),
  )

  return nativePoolId === hop.poolId.toLowerCase()
}

function resolveV4Currency(tokenAddress: string, hop: UniswapSwapHop, wrappedNative: string): string {
  const lower = tokenAddress.toLowerCase()
  if (lower === wrappedNative && isV4NativeEthPool(hop, wrappedNative)) return zeroAddress
  return lower
}

function buildV4PoolKey(hop: UniswapSwapHop, wrappedNative: string) {
  if (hop.fee == null) throw new Error('V4 hop requires fee')
  if (hop.tickSpacing == null) throw new Error('V4 hop requires tickSpacing')

  const tokenA = resolveV4Currency(hop.tokenIn, hop, wrappedNative)
  const tokenB = resolveV4Currency(hop.tokenOut, hop, wrappedNative)
  const [currency0, currency1] = tokenA < tokenB ? [tokenA, tokenB] : [tokenB, tokenA]

  return {
    currency0,
    currency1,
    fee: hop.fee,
    tickSpacing: hop.tickSpacing,
    hooks: (hop.hooks || zeroAddress).toLowerCase(),
  }
}

function buildV4PathKey(hop: UniswapSwapHop, wrappedNative: string) {
  if (hop.fee == null) throw new Error('V4 hop requires fee')
  if (hop.tickSpacing == null) throw new Error('V4 hop requires tickSpacing')

  const hooks = (hop.hooks || zeroAddress).toLowerCase()
  return {
    intermediateCurrency: resolveV4Currency(hop.tokenOut, hop, wrappedNative),
    fee: hop.fee,
    tickSpacing: hop.tickSpacing,
    hooks,
    hookData: encodeV4HookData(hooks),
  }
}
