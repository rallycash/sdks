/**
 * `formatUnits` / `parseUnits` behavior from viem's `Value` module.
 * Inlined so this package does not depend on viem.
 */

export function formatUnits(value: bigint, decimals: number): string {
  assertDecimals(decimals)

  let display = value.toString()
  const negative = display.startsWith('-')
  if (negative) display = display.slice(1)

  display = display.padStart(decimals, '0')

  const integer = display.slice(0, display.length - decimals)
  let fraction = display.slice(display.length - decimals)
  fraction = fraction.replace(/(0+)$/, '')
  return `${negative ? '-' : ''}${integer || '0'}${fraction ? `.${fraction}` : ''}`
}

export function parseUnits(value: string, decimals: number): bigint {
  assertDecimals(decimals)

  if (!/^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(value)) {
    throw new Error(`\`${value}\` is not a valid decimal number.`)
  }

  let [integer = '', fraction = '0'] = value.split('.')

  const negative = integer.startsWith('-')
  if (negative) integer = integer.slice(1)
  if (integer === '') integer = '0'

  fraction = fraction.replace(/(0+)$/, '')

  if (decimals === 0) {
    const firstFractionDigit = fraction[0]
    if (
      fraction.length > 0 &&
      firstFractionDigit !== undefined &&
      Number.parseInt(firstFractionDigit, 10) >= 5
    ) {
      integer = `${BigInt(integer) + 1n}`
    }
    fraction = ''
  } else if (fraction.length > decimals) {
    const left = fraction.slice(0, decimals)
    const roundDigitChar = fraction.slice(decimals, decimals + 1)
    const roundDigit = Number.parseInt(roundDigitChar, 10)

    if (roundDigit >= 5) {
      const carried = carry(left)
      if (carried.length > decimals) {
        fraction = carried.slice(1)
        integer = `${BigInt(integer) + 1n}`
      } else {
        fraction = carried
      }
    } else {
      fraction = left
    }
  } else {
    fraction = fraction.padEnd(decimals, '0')
  }

  return BigInt(`${negative ? '-' : ''}${integer}${fraction}`)
}

function assertDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new Error(
      `decimals must be a non-negative integer. Got \`${decimals}\`.`,
    )
  }
}

function carry(digits: string): string {
  const out = digits.split('')
  let i = out.length - 1
  while (i >= 0) {
    const current = out[i]
    if (current === undefined) break
    const next = Number.parseInt(current, 10) + 1
    if (next < 10) {
      out[i] = String(next)
      return out.join('')
    }
    out[i] = '0'
    i -= 1
  }
  return `1${out.join('')}`
}
