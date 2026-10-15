/**
 * Structural stand-in for Prisma's `Decimal` and decimal.js.
 * Both satisfy this: `toFixed` keeps the decimal string, `toNumber` is the float view.
 */
export type DecimalLike = {
  toFixed(digits: number): string
  toNumber(): number
}

export type NumberInput = number | DecimalLike | null | undefined

export function isDecimalLike(value: unknown): value is DecimalLike {
  if (typeof value !== 'object' || value === null) return false
  if (!('toFixed' in value) || !('toNumber' in value)) return false
  return (
    typeof value.toFixed === 'function' && typeof value.toNumber === 'function'
  )
}

export function coerceNumber(value: NumberInput): number | null | undefined {
  if (value == null) return value
  if (typeof value === 'number') return value
  if (isDecimalLike(value)) return value.toNumber()
  return undefined
}
