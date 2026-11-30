/**
 * Chains Rally products know about.
 * `usdToken` is the stablecoin users send on that chain (USDC on
 * Arbitrum and Base, USDG on Robinhood).
 *
 * Families are separate collections with a literal discriminant.
 * Hyperliquid perps are a third family: Relay's 16-byte USDC id is not an
 * EVM address, so it is not an EvmNetwork. `ALL_NETWORKS` is the swappable
 * on-chain list (EVM and Solana). `getNetwork` still resolves Hyperliquid.
 */
export type EvmNetworkId = 'arbitrum' | 'robinhood' | 'base'
export type SvmNetworkId = 'solana'
export type HyperliquidNetworkId = 'hyperliquid'

/** Product chains. Hyperliquid is not one of these. */
export type NetworkId = EvmNetworkId | SvmNetworkId

export type EvmChainId = 42161 | 4663 | 8453
export type SvmChainId = 1399811149

/** Relay Hyperliquid perps chain. The 16-byte USDC id is not an EVM address. */
export const HYPERLIQUID_PERPS_CHAIN_ID = 1337
export const HYPERLIQUID_PERPS_USDC_ADDRESS = '0x00000000000000000000000000000000'

export type HyperliquidChainId = typeof HYPERLIQUID_PERPS_CHAIN_ID

export type UsdToken = {
  symbol: string
  name: string
  decimals: number
  address: string
}

type NetworkIdentity = {
  chainId: number
  displayName: string
  usdToken: UsdToken
}

export type EvmNetwork = NetworkIdentity & {
  id: EvmNetworkId
  chainId: EvmChainId
  accent: string
  isEvm: true
  isSvm: false
  machine: 'evm'
}

export type SvmNetwork = NetworkIdentity & {
  id: SvmNetworkId
  chainId: SvmChainId
  accent: string
  isEvm: false
  isSvm: true
  machine: 'svm'
}

/** Relay perps identity only. Settlement fields live on EVM and SVM networks. */
export type HyperliquidNetwork = NetworkIdentity & {
  id: HyperliquidNetworkId
  chainId: HyperliquidChainId
}

/** On-chain EVM and Solana networks this package treats as settlement chains. */
export type Network = EvmNetwork | SvmNetwork

/** Every network `getNetwork` can return. */
export type KnownNetwork = Network | HyperliquidNetwork

export const ARBITRUM: EvmNetwork = {
  id: 'arbitrum',
  chainId: 42161,
  displayName: 'Arbitrum',
  isEvm: true,
  isSvm: false,
  machine: 'evm',
  accent: '#28A0F0',
  usdToken: {
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  },
}

export const ROBINHOOD: EvmNetwork = {
  id: 'robinhood',
  chainId: 4663,
  displayName: 'Robinhood',
  isEvm: true,
  isSvm: false,
  machine: 'evm',
  accent: '#00C805',
  usdToken: {
    symbol: 'USDG',
    name: 'Global Dollar',
    decimals: 6,
    address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
  },
}

export const BASE: EvmNetwork = {
  id: 'base',
  chainId: 8453,
  displayName: 'Base',
  isEvm: true,
  isSvm: false,
  machine: 'evm',
  accent: '#0052FF',
  usdToken: {
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  },
}

/** Solana USDC mint. Base58 is case-sensitive. */
export const SOLANA: SvmNetwork = {
  id: 'solana',
  chainId: 1399811149,
  displayName: 'Solana',
  isEvm: false,
  isSvm: true,
  machine: 'svm',
  accent: '#9945FF',
  usdToken: {
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  },
}

/**
 * Relay Hyperliquid perps USDC. Chain 1337, 16-byte zero currency id.
 * Decimals are 8: Relay's quote for 10 USDC posts amount "1000000000".
 */
export const HYPERLIQUID: HyperliquidNetwork = {
  id: 'hyperliquid',
  chainId: HYPERLIQUID_PERPS_CHAIN_ID,
  displayName: 'Hyperliquid',
  usdToken: {
    symbol: 'USDC',
    name: 'USDC (Perps)',
    decimals: 8,
    address: HYPERLIQUID_PERPS_USDC_ADDRESS,
  },
}

export const EVM_NETWORKS: readonly EvmNetwork[] = [ARBITRUM, ROBINHOOD, BASE]
export const SVM_NETWORKS: readonly SvmNetwork[] = [SOLANA]
export const HYPERLIQUID_NETWORKS: readonly HyperliquidNetwork[] = [HYPERLIQUID]

/** On-chain networks a buy, balance, or delegation can settle on. */
export const ALL_NETWORKS: readonly Network[] = [...EVM_NETWORKS, ...SVM_NETWORKS]

const knownNetworks: readonly KnownNetwork[] = [...ALL_NETWORKS, ...HYPERLIQUID_NETWORKS]

const EVM_NETWORK_IDS = new Set<EvmNetworkId>(EVM_NETWORKS.map((network) => network.id))
const SVM_NETWORK_IDS = new Set<SvmNetworkId>(SVM_NETWORKS.map((network) => network.id))
const HYPERLIQUID_NETWORK_IDS = new Set<HyperliquidNetworkId>(
  HYPERLIQUID_NETWORKS.map((network) => network.id),
)

export function isEvmNetwork(network: KnownNetwork): network is EvmNetwork {
  return 'isEvm' in network && network.isEvm
}

export function isSvmNetwork(network: KnownNetwork): network is SvmNetwork {
  return 'isSvm' in network && network.isSvm
}

export function isHyperliquidNetwork(network: KnownNetwork): network is HyperliquidNetwork {
  return network.id === 'hyperliquid'
}

export function isEvmNetworkId(value: string): value is EvmNetworkId {
  return EVM_NETWORK_IDS.has(value as EvmNetworkId)
}

export function isSvmNetworkId(value: string): value is SvmNetworkId {
  return SVM_NETWORK_IDS.has(value as SvmNetworkId)
}

export function isHyperliquidNetworkId(value: string): value is HyperliquidNetworkId {
  return HYPERLIQUID_NETWORK_IDS.has(value as HyperliquidNetworkId)
}

export function getNetwork(id: EvmNetworkId): EvmNetwork
export function getNetwork(id: EvmChainId): EvmNetwork
export function getNetwork(id: SvmNetworkId): SvmNetwork
export function getNetwork(id: SvmChainId): SvmNetwork
export function getNetwork(id: HyperliquidNetworkId): HyperliquidNetwork
export function getNetwork(id: HyperliquidChainId): HyperliquidNetwork
export function getNetwork(id: NetworkId): Network
export function getNetwork(id: NetworkId | HyperliquidNetworkId): KnownNetwork
export function getNetwork(id: number): KnownNetwork
export function getNetwork(chainIdOrId: string | number): KnownNetwork {
  const network =
    typeof chainIdOrId === 'number'
      ? knownNetworks.find((item) => item.chainId === chainIdOrId)
      : knownNetworks.find((item) => item.id === chainIdOrId)
  if (!network) {
    throw new Error(`Unsupported network: ${String(chainIdOrId)}`)
  }
  return network
}

export const NetworkUtils = {
  getNetwork,
  isEvmNetwork,
  isSvmNetwork,
  isHyperliquidNetwork,
  isEvmNetworkId,
  isSvmNetworkId,
  isHyperliquidNetworkId,
}
