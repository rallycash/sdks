import type { Hex } from 'viem'

export type UniswapChainContracts = {
  universalRouter: Hex
  permit2: Hex
  wrappedNative: Hex
}

/**
 * Chains the wallet.xyz direct builders hardcode. Universal Router and Permit2
 * are the Base addresses from those builders. Wrapped native is Base WETH,
 * which the same builders use when a hop spends or receives WETH.
 */
export const UNISWAP_CHAIN_CONTRACTS: Readonly<Record<number, UniswapChainContracts>> = {
  8453: {
    universalRouter: '0x6fF5693b99212Da76ad316178A184AB56D299b43',
    permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
    wrappedNative: '0x4200000000000000000000000000000000000006',
  },
}

export function uniswapChainContracts(chainId: number): UniswapChainContracts | null {
  return UNISWAP_CHAIN_CONTRACTS[chainId] ?? null
}
