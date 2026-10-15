import { describe, expect, it } from 'vitest'

import { NumberUtils } from './number-utils.js'

const decimalLike = {
  toFixed(digits: number) {
    return (1.5).toFixed(digits)
  },
  toNumber() {
    return 1.5
  },
}

describe('NumberUtils.formatNumber', () => {
  it('formats a normal amount with grouping and two fraction digits', () => {
    expect(NumberUtils.formatNumber(1234.5)).toBe('1,234.50')
  })

  it('abbreviates from 10 million', () => {
    expect(NumberUtils.formatNumber(12_345_678)).toBe('12.3M')
    expect(NumberUtils.formatNumber(1_000_000)).toBe('1,000,000.00')
  })

  it('renders dust with a subscript zero count', () => {
    expect(NumberUtils.formatNumber(0.0000001234)).toBe('0.0₆123')
  })

  it('accepts a decimal-like object', () => {
    expect(NumberUtils.formatNumber(decimalLike)).toBe('1.50')
  })

  it('returns an empty string for null', () => {
    expect(NumberUtils.formatNumber(null)).toBe('')
  })

  it('keeps the sign on a tiny number when exponents are off', () => {
    expect(
      NumberUtils.formatNumber(-0.0000001234, { showExponents: false }),
    ).toBe('-0.0000001234')
  })

  it('honors abbreviation options', () => {
    expect(
      NumberUtils.formatNumber(1_000_000_000, { abbrThreshold: 1e12 }),
    ).toBe('1,000,000,000.00')
    expect(
      NumberUtils.formatNumber(1_000_000_000, { abbreviateLargeNumbers: false }),
    ).toBe('1,000,000,000.00')
  })

  it('shows a minus by default and a plus only when asked', () => {
    expect(NumberUtils.formatNumber(-1.2)).toBe('-1.20')
    expect(NumberUtils.formatNumber(-1.2, { showNegativeSign: false })).toBe(
      '1.20',
    )
    expect(NumberUtils.formatNumber(1.2, { showPositiveSign: true })).toBe(
      '+1.20',
    )
    expect(NumberUtils.formatNumber(0, { showPositiveSign: true })).toBe('0.00')
  })
})

describe('NumberUtils.abbreviateNumber', () => {
  it('uses the suffix of an exact tier and promotes a rounded 1000', () => {
    expect(NumberUtils.abbreviateNumber(1_000_000, 2)).toBe('1M')
    expect(NumberUtils.abbreviateNumber(999_500, 0)).toBe('1M')
  })
})

describe('NumberUtils presets', () => {
  it('formats a crypto balance with the general formatter', () => {
    expect(NumberUtils.formatCryptoBalance(1234.5)).toBe('1,234.50')
    expect(NumberUtils.formatCryptoBalance(0.0000001234)).toBe('0.0₆123')
  })

  it('formats a USD balance with a leading dollar sign and two decimals', () => {
    expect(NumberUtils.formatUsdBalance(1234.5)).toBe('$1,234.50')
    expect(NumberUtils.formatUsdBalance(-1.2)).toBe('-$1.20')
    expect(NumberUtils.formatUsdBalance(0)).toBe('$0.00')
    expect(NumberUtils.formatUsdBalance(12_345_678)).toBe('$12.3M')
  })

  it('formats abbreviated USD', () => {
    expect(NumberUtils.formatUsdCompact(1.5)).toBe('$1.50')
    expect(NumberUtils.formatUsdCompact(1234.5)).toBe('$1.23K')
    expect(NumberUtils.formatUsdCompact(-12_345_678)).toBe('-$12.35M')
    expect(NumberUtils.formatUsdCompact(null)).toBe('$0.00')
  })

  it('can hide the dollar sign and choose the sign character', () => {
    expect(
      NumberUtils.formatUsdBalance(1234.5, { showCurrencySymbol: false }),
    ).toBe('1,234.50')
    expect(
      NumberUtils.formatUsdBalance(-1.2, {
        showCurrencySymbol: false,
        showNegativeSign: false,
      }),
    ).toBe('1.20')
    expect(
      NumberUtils.formatUsdBalance(1.2, { showPositiveSign: true }),
    ).toBe('+$1.20')
    expect(
      NumberUtils.formatUsdCompact(1234.5, { showCurrencySymbol: false }),
    ).toBe('1.23K')
    expect(
      NumberUtils.formatUsdCompact(-12_345_678, { showNegativeSign: false }),
    ).toBe('$12.35M')
    expect(NumberUtils.formatUsdCompact(1.5, { showPositiveSign: true })).toBe(
      '+$1.50',
    )
  })

  it('formats a percentage with at most two decimals and no subscript', () => {
    expect(NumberUtils.formatPercentage(12.3)).toBe('12.3')
    expect(NumberUtils.formatPercentage(12.345)).toBe('12.35')
    expect(NumberUtils.formatPercentage(0.0000001234)).toBe('0')
  })

  it('formats an integer', () => {
    expect(NumberUtils.formatInteger(6737233.2323223)).toBe('6,737,233')
    expect(
      NumberUtils.formatInteger(12_345_678, { abbreviateLargeNumbers: false }),
    ).toBe('12,345,678')
  })
})

describe('NumberUtils.formatBigInt', () => {
  it('formats atomic units with the general formatter', () => {
    expect(NumberUtils.formatBigInt(1_500000n, 6)).toBe('1.50')
  })
})

describe('NumberUtils.expToString', () => {
  it('expands scientific notation', () => {
    expect(NumberUtils.expToString(1e23)).toBe('100000000000000000000000')
    expect(NumberUtils.expToString(-1e-7)).toBe('-0.0000001')
    expect(NumberUtils.expToString('1e23')).toBe('100000000000000000000000')
    expect(NumberUtils.expToString('100000000000000000000000')).toBe(
      '100000000000000000000000',
    )
  })
})

describe('NumberUtils.computePercentile', () => {
  it('interpolates', () => {
    expect(NumberUtils.computePercentile([10, 20, 30, 40, 50], 50)).toBe(30)
    expect(NumberUtils.computePercentile([10, 20, 30, 40, 50], 75)).toBe(40)
    expect(NumberUtils.computePercentile([10, 20, 30, 40, 50], 95)).toBe(48)
  })

  it('returns null for an empty list', () => {
    expect(NumberUtils.computePercentile([], 50)).toBeNull()
  })
})

describe('NumberUtils.formatSwapAmount', () => {
  it('keeps three digits after leading zeros', () => {
    expect(NumberUtils.formatSwapAmount(0.000015045814)).toBe('0.0000150')
    expect(NumberUtils.formatSwapAmount(1.5e-7)).toBe('0.00000015')
    expect(NumberUtils.formatSwapAmount(0.15045814096)).toBe('0.150')
  })

  it('adds a plus only when asked and can hide the negative marker', () => {
    expect(
      NumberUtils.formatSwapAmount(0.15045814096, { showPositiveSign: true }),
    ).toBe('+0.150')
    expect(NumberUtils.formatSwapAmount(-1, { showNegativeSign: false })).toBe(
      '0',
    )
    expect(NumberUtils.formatSwapAmount(-1)).toBe('<0')
  })
})

describe('NumberUtils sign options on abbreviation', () => {
  it('applies to abbreviateNumber and formatLargeNumber', () => {
    expect(NumberUtils.abbreviateNumber(-1500, 2)).toBe('-1.5K')
    expect(
      NumberUtils.abbreviateNumber(-1500, 2, false, { showNegativeSign: false }),
    ).toBe('1.5K')
    expect(NumberUtils.formatLargeNumber(1500, { showPositiveSign: true })).toBe(
      '+1.5K',
    )
  })
})
