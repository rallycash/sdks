import { describe, expect, it } from 'vitest'
import {
  ALL_NETWORKS,
  BASE,
  HYPERLIQUID,
  SOLANA,
  getNetwork,
  isEvmNetwork,
  isHyperliquidNetwork,
  isSvmNetwork,
} from './index.js'

describe('getNetwork', () => {
  it('resolves product chains by id and chain id', () => {
    expect(getNetwork('base')).toBe(BASE)
    expect(getNetwork(8453).usdToken.symbol).toBe('USDC')
    expect(getNetwork('solana')).toBe(SOLANA)
    expect(getNetwork(1399811149).machine).toBe('svm')
  })

  it('resolves Hyperliquid without treating it as a swappable network', () => {
    expect(getNetwork('hyperliquid')).toBe(HYPERLIQUID)
    expect(getNetwork(1337).usdToken.decimals).toBe(8)
    expect(isHyperliquidNetwork(getNetwork(1337))).toBe(true)
    expect(ALL_NETWORKS.some((network) => network.id === 'hyperliquid')).toBe(false)
  })

  it('narrows EVM and Solana', () => {
    const base = getNetwork('base')
    const solana = getNetwork('solana')
    expect(isEvmNetwork(base) && base.isEvm).toBe(true)
    expect(isSvmNetwork(solana) && solana.isSvm).toBe(true)
    expect(isEvmNetwork(solana)).toBe(false)
  })

  it('rejects an unknown chain', () => {
    expect(() => getNetwork(777)).toThrow('Unsupported network: 777')
  })
})
