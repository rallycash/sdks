export const HYPERLIQUID_PERPS_CHAIN_ID = 1337

/** Relay's 16-byte perps USDC id. It is not a 20-byte EVM address. */
export const HYPERLIQUID_PERPS_USDC_ADDRESS = '0x00000000000000000000000000000000'

export const HYPERLIQUID_EXCHANGE_URL = 'https://api.hyperliquid.xyz/exchange'

const PERPS_USDC_ADDRESS = /^0x0{32}$/i

export function isHyperliquidPerpsCurrency(chainId: number, address: string): boolean {
  return chainId === HYPERLIQUID_PERPS_CHAIN_ID && PERPS_USDC_ADDRESS.test(address)
}
