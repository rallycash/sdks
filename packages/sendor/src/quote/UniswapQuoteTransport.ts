import {
  createPublicClient,
  encodeAbiParameters,
  http,
  keccak256,
  type Hex,
  type StateOverride,
} from 'viem'
import { isEvmAddress } from '../address.js'
import { SendorConfigError, SendorTransportError } from '../errors.js'
import { getAmountFromTransferLogs } from '../evm/getAmountFromTransferLogs.js'
import type { Quote, QuoteContext, QuoteRequest, QuoteTransport } from '../types.js'
import {
  encodeUniswapSwap,
  isNativeAsset,
  type UniswapSwapPath,
} from './encodeUniswapSwap.js'
import { uniswapChainContracts } from './uniswapContracts.js'

const DEFAULT_SLIPPAGE_BPS = 50
const QUOTE_DEADLINE_SECONDS = 1800
const NATIVE_ETH_TRACE_ADDRESS = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const COMMON_ERC20_SLOTS = [0n, 1n, 2n, 3n, 4n, 5n, 9n, 51n]

export type UniswapSimulationLog = {
  address?: string | null
  topics?: readonly (string | null)[] | null
  data?: string | null
}

export type UniswapSimulationCallResult = {
  status: 'success' | 'failure' | 'reverted'
  logs?: readonly UniswapSimulationLog[] | null
  error?: unknown
}

export type UniswapSimulationClient = {
  simulateBlocks(args: {
    blocks: readonly {
      stateOverrides: StateOverride
      calls: readonly {
        from: Hex
        to: Hex
        data: Hex
        value: bigint
      }[]
    }[]
    traceTransfers: true
  }): Promise<readonly { calls: readonly UniswapSimulationCallResult[] }[]>
}

export type UniswapQuoteTransportConfig = {
  paths: readonly UniswapSwapPath[]
  slippageBps?: number
}

function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

function asHexAddress(value: string): Hex | null {
  if (!isEvmAddress(value)) return null
  return value as Hex
}

function pathMatches(path: UniswapSwapPath, request: QuoteRequest): boolean {
  if (path.chainId !== request.tokenIn.chainId) return false
  if (path.hops.length === 0) return false
  return (
    sameAddress(path.tokenIn, request.tokenIn.address) &&
    sameAddress(path.tokenOut, request.tokenOut.address)
  )
}

function resolveSlippageBps(requestBps: number | undefined, fallback: number): number {
  const bps = requestBps ?? fallback
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) return fallback
  return bps
}

function simulationErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = error.message
    if (typeof message === 'string' && message.length > 0) return message
  }
  return 'Uniswap simulation reverted'
}

function buildSwapStateOverrides(input: {
  walletAddress: Hex
  tokenInAddress: string
  amount: bigint
  permit2: Hex
  universalRouter: Hex
}): StateOverride {
  const overrides: StateOverride = [
    {
      address: input.walletAddress,
      balance: input.amount + 100n * 10n ** 18n,
    },
  ]
  if (isNativeAsset(input.tokenInAddress)) return overrides

  const tokenAddress = asHexAddress(input.tokenInAddress)
  if (!tokenAddress) throw new Error('Uniswap tokenIn is not an EVM address')

  const paddedAmount = encodeAbiParameters([{ type: 'uint256' }], [input.amount * 2n])
  const paddedMaxUint256 = encodeAbiParameters([{ type: 'uint256' }], [(1n << 256n) - 1n])

  const balanceStateDiff = COMMON_ERC20_SLOTS.map((slotIndex) => ({
    slot: keccak256(
      encodeAbiParameters(
        [{ type: 'address' }, { type: 'uint256' }],
        [input.walletAddress, slotIndex],
      ),
    ),
    value: paddedAmount,
  }))

  const allowanceStateDiff = COMMON_ERC20_SLOTS.map((slotIndex) => {
    const holderSlot = keccak256(
      encodeAbiParameters(
        [{ type: 'address' }, { type: 'uint256' }],
        [input.walletAddress, slotIndex],
      ),
    )
    return {
      slot: keccak256(
        encodeAbiParameters(
          [{ type: 'address' }, { type: 'bytes32' }],
          [input.permit2, holderSlot],
        ),
      ),
      value: paddedMaxUint256,
    }
  })

  overrides.push({
    address: tokenAddress,
    stateDiff: [...balanceStateDiff, ...allowanceStateDiff],
  })

  // Permit2 allowance[owner][token][spender] is slot 1. Slot 0 is nonceBitmap.
  const permit2AllowanceSlotIndex = 1n
  const oneYearFromNow = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60)
  const maxUint160 = (1n << 160n) - 1n
  const packedAllowance = (oneYearFromNow << 160n) | maxUint160
  const ownerHash = keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }],
      [input.walletAddress, permit2AllowanceSlotIndex],
    ),
  )
  const tokenHash = keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [tokenAddress, ownerHash]),
  )
  const spenderHash = keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'bytes32' }],
      [input.universalRouter, tokenHash],
    ),
  )

  overrides.push({
    address: input.permit2,
    stateDiff: [
      {
        slot: spenderHash,
        value: encodeAbiParameters([{ type: 'uint256' }], [packedAllowance]),
      },
    ],
  })

  return overrides
}

function simulationClient(rpcUrl: string) {
  return createPublicClient({
    transport: http(rpcUrl, { retryCount: 0 }),
  })
}

type SimulationClient = ReturnType<typeof simulationClient>

export class UniswapQuoteTransport implements QuoteTransport {
  readonly id = 'uniswap'
  private readonly paths: readonly UniswapSwapPath[]
  private readonly slippageBps: number

  constructor(config: UniswapQuoteTransportConfig) {
    if (config.paths.length === 0) {
      throw new SendorConfigError('UniswapQuoteTransport requires at least one path')
    }
    this.paths = config.paths
    this.slippageBps = config.slippageBps ?? DEFAULT_SLIPPAGE_BPS
  }

  supports(request: QuoteRequest): boolean {
    if (request.tokenIn.chainId !== request.tokenOut.chainId) return false
    if (!isEvmAddress(request.tokenIn.address) || !isEvmAddress(request.tokenOut.address)) {
      return false
    }
    if (!uniswapChainContracts(request.tokenIn.chainId)) return false
    return this.matchingPaths(request).length > 0
  }

  evmRpcChainId(request: QuoteRequest): number | undefined {
    if (!this.supports(request)) return undefined
    return request.tokenIn.chainId
  }

  async quote(request: QuoteRequest, context?: QuoteContext): Promise<Quote> {
    if (request.tokenIn.chainId !== request.tokenOut.chainId) {
      throw new SendorTransportError(this.id, 'Uniswap quotes same-chain EVM swaps only')
    }
    if (!isEvmAddress(request.tokenIn.address) || !isEvmAddress(request.tokenOut.address)) {
      throw new SendorTransportError(this.id, 'Uniswap quotes same-chain EVM swaps only')
    }
    if (!uniswapChainContracts(request.tokenIn.chainId)) {
      throw new SendorTransportError(
        this.id,
        `Uniswap has no router for chain ${request.tokenIn.chainId}`,
      )
    }
    const matches = this.matchingPaths(request)
    if (matches.length === 0) {
      throw new SendorTransportError(this.id, 'Uniswap has no path for this pair')
    }
    if (!request.taker) {
      throw new SendorConfigError('UniswapQuoteTransport.quote requires request.taker')
    }
    if (!isEvmAddress(request.taker)) {
      throw new SendorTransportError(this.id, 'Uniswap taker must be an EVM address')
    }
    const rpcUrl = context?.rpcUrl.trim()
    if (!rpcUrl) {
      throw new SendorConfigError('Uniswap simulation requires the EVM chain transport RPC')
    }
    const publicClient = simulationClient(rpcUrl)

    const failures: unknown[] = []
    let best: Quote | null = null
    for (const path of matches) {
      try {
        const candidate = await this.quotePath(request, path, request.taker, publicClient)
        if (!best || candidate.expectedAmountOut > best.expectedAmountOut) best = candidate
      } catch (error) {
        failures.push(error)
      }
    }
    if (!best) {
      const cause = failures[0]
      if (SendorTransportError.matchesError(cause)) throw cause
      const message = cause instanceof Error ? cause.message : 'Uniswap simulation failed'
      throw new SendorTransportError(this.id, message, { cause })
    }
    return best
  }

  private matchingPaths(request: QuoteRequest): UniswapSwapPath[] {
    return this.paths.filter((path) => pathMatches(path, request))
  }

  private async quotePath(
    request: QuoteRequest,
    path: UniswapSwapPath,
    taker: string,
    publicClient: SimulationClient,
  ): Promise<Quote> {
    try {
      return await this.simulatePath(request, path, taker, publicClient)
    } catch (error) {
      if (SendorTransportError.matchesError(error)) throw error
      const message = error instanceof Error ? error.message : 'Uniswap simulation failed'
      throw new SendorTransportError(this.id, message, { cause: error })
    }
  }

  private async simulatePath(
    request: QuoteRequest,
    path: UniswapSwapPath,
    taker: string,
    publicClient: SimulationClient,
  ): Promise<Quote> {
    const contracts = uniswapChainContracts(path.chainId)
    if (!contracts) {
      throw new SendorTransportError(this.id, `Uniswap has no router for chain ${path.chainId}`)
    }
    const recipient = asHexAddress(taker)
    if (!recipient) {
      throw new SendorTransportError(this.id, 'Uniswap taker must be an EVM address')
    }

    const deadline = BigInt(Math.floor(Date.now() / 1000) + QUOTE_DEADLINE_SECONDS)
    const simulated = encodeUniswapSwap({
      tokenIn: path.tokenIn,
      tokenOut: path.tokenOut,
      hops: path.hops,
      amountIn: request.amountIn,
      minimumAmountOut: 0n,
      recipient,
      deadline,
      universalRouter: contracts.universalRouter,
      wrappedNative: contracts.wrappedNative,
    })
    const expectedAmountOut = await this.readSimulatedAmountOut({
      publicClient,
      walletAddress: recipient,
      tokenIn: path.tokenIn,
      tokenOut: path.tokenOut,
      amountIn: request.amountIn,
      permit2: contracts.permit2,
      tx: simulated,
    })
    const slippageBps = resolveSlippageBps(request.slippageBps, this.slippageBps)
    const minAmountOut =
      (expectedAmountOut * BigInt(10_000 - slippageBps)) / 10_000n
    const preparedTx = encodeUniswapSwap({
      tokenIn: path.tokenIn,
      tokenOut: path.tokenOut,
      hops: path.hops,
      amountIn: request.amountIn,
      minimumAmountOut: minAmountOut,
      recipient,
      deadline,
      universalRouter: contracts.universalRouter,
      wrappedNative: contracts.wrappedNative,
    })

    return {
      kind: 'same-chain',
      source: this.id,
      tokenIn: request.tokenIn,
      tokenOut: request.tokenOut,
      amountIn: request.amountIn,
      expectedAmountOut,
      minAmountOut,
      originChainId: request.tokenIn.chainId,
      originVm: 'evm',
      prepared: {
        vm: 'evm',
        chainId: request.tokenIn.chainId,
        to: preparedTx.to,
        data: preparedTx.data,
        ...(preparedTx.value > 0n ? { value: preparedTx.value } : {}),
      },
    }
  }

  private async readSimulatedAmountOut(input: {
    publicClient: SimulationClient
    walletAddress: Hex
    tokenIn: string
    tokenOut: string
    amountIn: bigint
    permit2: Hex
    tx: { to: Hex; data: Hex; value: bigint }
  }): Promise<bigint> {
    const stateOverrides = buildSwapStateOverrides({
      walletAddress: input.walletAddress,
      tokenInAddress: input.tokenIn,
      amount: input.amountIn,
      permit2: input.permit2,
      universalRouter: input.tx.to,
    })
    const result = await input.publicClient.simulateBlocks({
      blocks: [
        {
          stateOverrides,
          calls: [
            {
              from: input.walletAddress,
              to: input.tx.to,
              data: input.tx.data,
              value: input.tx.value,
            },
          ],
        },
      ],
      traceTransfers: true,
    })
    const call = result[0]?.calls[0]
    if (!call) throw new Error('No simulation call result')
    if (call.status !== 'success') throw new Error(simulationErrorMessage(call.error))
    const logs = call.logs
    if (!logs?.length) throw new Error('No simulation logs')
    const outputToken = isNativeAsset(input.tokenOut) ? NATIVE_ETH_TRACE_ADDRESS : input.tokenOut
    const amountOut = getAmountFromTransferLogs(logs, input.walletAddress, outputToken)
    if (amountOut <= 0n) throw new Error('Uniswap simulation returned no output')
    return amountOut
  }
}
