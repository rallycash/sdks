import { describe, expect, it } from 'vitest'

import { BigIntUtils } from './bigint-utils.js'

describe('BigIntUtils.toBigInt', () => {
  it('parses a decimal string at the given scale', () => {
    expect(BigIntUtils.toBigInt('1.5', 6)).toBe(1_500000n)
  })

  it('expands scientific notation before parsing', () => {
    expect(BigIntUtils.toBigInt(1e-7, 18)).toBe(100_000_000_000n)
    expect(BigIntUtils.toBigInt(-1e-7, 18)).toBe(-100_000_000_000n)
  })

  it('leaves a bigint untouched', () => {
    expect(BigIntUtils.toBigInt(5n, 6)).toBe(5n)
  })

  it('reads a decimal-like via toFixed', () => {
    const value = {
      toFixed(digits: number) {
        return (1.25).toFixed(digits)
      },
      toNumber() {
        return 1.25
      },
    }
    expect(BigIntUtils.toBigInt(value, 2)).toBe(125n)
  })
})

describe('BigIntUtils.multiplyByNumber', () => {
  it('scales a float multiplier at 18 decimals by default', () => {
    expect(BigIntUtils.multiplyByNumber(1000n, 1.5)).toBe(1500n)
    expect(BigIntUtils.multiplyByNumber(1000n, 0.5)).toBe(500n)
  })

  it('returns 0 when the multiplier is 0', () => {
    expect(BigIntUtils.multiplyByNumber(1000n, 0)).toBe(0n)
  })
})

describe('BigIntUtils.createPercentage', () => {
  it('divides two numbers directly', () => {
    expect(BigIntUtils.createPercentage(0.0000000005, 0.0000000025)).toBe(0.2)
  })

  it('divides bigints through the float scale', () => {
    expect(BigIntUtils.createPercentage(10n, 100n)).toBe(0.1)
  })
})

describe('BigIntUtils.usdToTokenAmount', () => {
  it('converts a USD notional when the caller passes the USD scale', () => {
    expect(BigIntUtils.usdToTokenAmount(5, 2, 6, 18)).toBe(2_500_000n)
  })

  it('handles 18-decimal tokens without a float 1e18 multiply', () => {
    expect(BigIntUtils.usdToTokenAmount(5, 2500, 18, 18)).toBe(
      2_000_000_000_000_000n,
    )
  })

  it('returns 0 for non-positive inputs', () => {
    expect(BigIntUtils.usdToTokenAmount(0, 1, 6, 18)).toBe(0n)
    expect(BigIntUtils.usdToTokenAmount(5, 0, 6, 18)).toBe(0n)
  })
})

describe('BigIntUtils.multiplyAsBigInt', () => {
  it('multiplies at the caller scale and returns a number', () => {
    expect(BigIntUtils.multiplyAsBigInt(2, 3, 2)).toBe(6)
  })
})

describe('BigIntUtils.splitEvenly', () => {
  it('splits evenly with the remainder absorbed by the last bucket', () => {
    const buckets = BigIntUtils.splitEvenly(100n, 3)
    expect(buckets).toEqual([33n, 33n, 34n])
    expect(buckets.reduce((sum, bucket) => sum + bucket, 0n)).toBe(100n)
  })

  it('returns [amount] when count is 1', () => {
    expect(BigIntUtils.splitEvenly(7n, 1)).toEqual([7n])
  })

  it('throws when count is <= 0', () => {
    expect(() => BigIntUtils.splitEvenly(10n, 0)).toThrow()
    expect(() => BigIntUtils.splitEvenly(10n, -1)).toThrow()
  })
})

describe('BigIntUtils.splitWithVariance', () => {
  function makeSeq(values: number[]): () => number {
    let i = 0
    return () => values[i++ % values.length] ?? 0
  }

  it('degenerates to splitEvenly when variance <= 0', () => {
    const variance0 = BigIntUtils.splitWithVariance(100n, 4, 0)
    expect(variance0).toEqual(BigIntUtils.splitEvenly(100n, 4))

    const negative = BigIntUtils.splitWithVariance(100n, 4, -0.1)
    expect(negative).toEqual(BigIntUtils.splitEvenly(100n, 4))
  })

  it('degenerates to splitEvenly when count is 1', () => {
    expect(BigIntUtils.splitWithVariance(42n, 1, 0.5)).toEqual([42n])
  })

  it('degenerates to splitEvenly when amount is 0', () => {
    expect(BigIntUtils.splitWithVariance(0n, 5, 0.2)).toEqual([
      0n,
      0n,
      0n,
      0n,
      0n,
    ])
  })

  it('preserves the total sum exactly regardless of variance', () => {
    const rng = makeSeq([0.0, 1.0, 0.25, 0.75, 0.5])
    const buckets = BigIntUtils.splitWithVariance(1_000_000n, 5, 0.2, rng)
    expect(buckets).toHaveLength(5)
    expect(buckets.reduce((sum, bucket) => sum + bucket, 0n)).toBe(1_000_000n)
  })

  it('jitters the first N-1 buckets within ±variance of the even base', () => {
    const rng = makeSeq([0.0, 1.0, 0.0, 1.0])
    const amount = 1_000_000n
    const count = 4
    const variance = 0.2
    const base = amount / BigInt(count)
    const buckets = BigIntUtils.splitWithVariance(amount, count, variance, rng)

    expect(buckets[0]).toBe(200_000n)
    expect(buckets[1]).toBe(300_000n)
    expect(buckets[2]).toBe(200_000n)
    expect(buckets[3]).toBe(
      amount - (buckets[0] ?? 0n) - (buckets[1] ?? 0n) - (buckets[2] ?? 0n),
    )
    expect(buckets[3]).toBe(300_000n)

    for (let i = 0; i < count - 1; i++) {
      const bucket = buckets[i] ?? 0n
      const expectedMax = (base * 120n) / 100n
      const expectedMin = (base * 80n) / 100n
      expect(bucket).toBeGreaterThanOrEqual(expectedMin)
      expect(bucket).toBeLessThanOrEqual(expectedMax)
    }
  })

  it('never produces negative buckets even if the last-bucket drift would go negative', () => {
    const rng = makeSeq([1.0, 1.0, 1.0, 1.0])
    const buckets = BigIntUtils.splitWithVariance(100n, 5, 0.5, rng)
    for (const bucket of buckets) expect(bucket).toBeGreaterThanOrEqual(0n)
    expect(buckets.reduce((sum, bucket) => sum + bucket, 0n)).toBe(100n)
  })

  it('throws when count is <= 0', () => {
    expect(() => BigIntUtils.splitWithVariance(10n, 0, 0.2)).toThrow()
  })
})

describe('BigIntUtils.clampToCaps', () => {
  it('moves overflow onto the bucket with the most headroom', () => {
    expect(BigIntUtils.clampToCaps([80n, 10n], [50n, 100n])).toEqual([50n, 40n])
  })

  it('throws when the total cannot fit', () => {
    expect(() => BigIntUtils.clampToCaps([80n, 30n], [50n, 50n])).toThrow()
  })
})
