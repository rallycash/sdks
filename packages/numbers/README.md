# `@rallycash/numbers`

Shared number formatting and fixed-point bigint conversion for Rally Cash apps.

Two exports:

```ts
import { BigIntUtils, NumberUtils } from '@rallycash/numbers'
```

`NumberUtils` formats values for display. `BigIntUtils` converts and does integer arithmetic. USD and percentage scales are arguments, not constants in this package. Prisma is not a dependency. Pass any object with `toFixed(digits)` and `toNumber()`.

## Install

```bash
yarn add @rallycash/numbers
```

## NumberUtils

`formatNumber` is the general formatter. The named methods below are presets on top of it, except `formatUsd`, which always abbreviates.

### `formatNumber(value, options?)`

```ts
formatNumber(
  value: number | DecimalLike | null | undefined,
  options?: FormatNumberOptions,
): string
```

| Option | Default |
| --- | --- |
| `showExponents` | `true` |
| `minSignificantDigits` | `4` |
| `maxDecimals` | `6` |
| `minDecimals` | `2` |
| `abbrThreshold` | `10_000_000` |
| `abbreviateLargeNumbers` | `true` |
| `abbrMinSignificantDigits` | `3` |
| `prefix` | `''` |

`null`, `undefined`, and `NaN` return `''`. `0` returns `0.00` at the default fraction digits.

```ts
NumberUtils.formatNumber(1234.5) // "1,234.50"
NumberUtils.formatNumber(1_000_000) // "1,000,000.00"
NumberUtils.formatNumber(12_345_678) // "12.3M"
NumberUtils.formatNumber(0.0000001234) // "0.0₆123"
NumberUtils.formatNumber(null) // ""
```

Dust smaller than `maxDecimals` places, but not small enough for a subscript, renders as `0` plus `minDecimals` zeros. Values from 1 up to 10,000 use at most 2 fraction digits. Abbreviation starts at `abbrThreshold` when `abbreviateLargeNumbers` is true (10 million by default): `K`, `M`, `B`, `T`, `P`, `E`. An exact tier such as `1,000,000` uses that suffix, and a coefficient that rounds to `1,000` promotes to the next one.

This is the server formatter. The web copy abbreviated from 1 trillion, used 4 fraction digits below 10, and rendered that underflow case as `0.00`.

### Presets

Each preset calls `formatNumber` with fixed options. Pass `options` to override the preset. `formatUsd` does not. It always abbreviates through `abbreviateNumber`.

#### `formatCryptoBalance(value, options?)`

Token amount. Same defaults as `formatNumber`, including subscripts for dust.

```ts
NumberUtils.formatCryptoBalance(1234.5) // "1,234.50"
NumberUtils.formatCryptoBalance(0.0000001234) // "0.0₆123"
```

Atomic units go through `formatBigInt` or `BigIntUtils.toNumber` first. This method formats an already-human amount.

#### `formatUsdBalance(value, options?)`

Cash balance. Replaces `formatCurrencyAmount`.

Preset options: `minDecimals: 2`, `maxDecimals: 2`, `minSignificantDigits: 0`, `showExponents: false`.

The `$` is applied here, with the sign in front. `0`, `null`, `undefined`, and `NaN` return `$0.00`. Amounts at or above 10 million still abbreviate, same as `formatNumber`.

```ts
NumberUtils.formatUsdBalance(1234.5) // "$1,234.50"
NumberUtils.formatUsdBalance(-1.2) // "-$1.20"
NumberUtils.formatUsdBalance(0) // "$0.00"
NumberUtils.formatUsdBalance(12_345_678) // "$12.3M"
```

#### `formatPercentage(value, options?)`

Preset options: `minDecimals: 0`, `maxDecimals: 2`, `minSignificantDigits: 0`, `showExponents: false`.

Does not append `%`.

```ts
NumberUtils.formatPercentage(12.3) // "12.3"
NumberUtils.formatPercentage(12.345) // "12.35"
NumberUtils.formatPercentage(0.0000001234) // "0"
```

#### `formatUsd(value)`

Abbreviated USD. Not a `formatNumber` preset. Two fraction digits, trailing zeros kept, `$` in front.

```ts
NumberUtils.formatUsd(1.5) // "$1.50"
NumberUtils.formatUsd(1234.5) // "$1.23K"
NumberUtils.formatUsd(-12_345_678) // "-$12.35M"
NumberUtils.formatUsd(null) // "$0.00"
```

`formatUsd(1234.5)` is `$1.23K`. `formatUsdBalance(1234.5)` is `$1,234.50`.

#### `formatInteger(value, options?)`

Whole numbers. Preset: `minDecimals: 0`, `maxDecimals: 0`, `minSignificantDigits: 0`, `showExponents: false`.

```ts
NumberUtils.formatInteger(6737233.2323223) // "6,737,233"
```

### Other NumberUtils methods

| Method | Role |
| --- | --- |
| `formatTokenPrice(value)` | Alias of `formatNumber`. No extra preset. |
| `formatBigInt(atomic, decimals, options?)` | Atomic `bigint`, integer string, or `DecimalLike` to a human string, then `formatNumber`. |
| `abbreviateNumber(value, decimals = 2, preserveTrailingZeros = false)` | `K`/`M`/`B`/`T`/`P`/`E`. Negatives abbreviate. |
| `formatLargeNumber(value)` | `abbreviateNumber(value, 2)`. |
| `formatSwapAmount(value)` | Three significant digits after leading zeros. `0.000015045` becomes `0.0000150`. |
| `expToString(value)` | Scientific notation to a plain decimal string. |
| `computePercentile(sorted, percentile)` | Linear interpolation. Empty input returns `null`. |

```ts
NumberUtils.formatBigInt(1_500000n, 6) // "1.50"
NumberUtils.formatSwapAmount(0.000015045814) // "0.0000150"
NumberUtils.expToString(1e23) // "100000000000000000000000"
```

`formatBigInt` on a `DecimalLike` reads `toFixed(0)` and treats that as the atomic integer.

## BigIntUtils

```ts
type BigIntInput = bigint | number | string | DecimalLike
```

A `bigint` passed to `toBigInt` is returned as-is. `decimals` applies to numbers, strings, and `DecimalLike`.

### Conversion

```ts
BigIntUtils.toBigInt('1.5', 6) // 1500000n
BigIntUtils.toBigInt(1e-7, 18) // 100000000000n
BigIntUtils.toBigInt(5n, 6) // 5n
BigIntUtils.toNumber(1_500000n, 6) // 1.5
```

`DecimalLike` uses `toFixed(decimals)`, then the same parser as a string. That keeps precision that `toNumber()` would lose.

### Arithmetic

`scale` on `multiplyByNumber` and `createPercentage` is the float-to-rational precision. Default `18` (server). Pass `10` for the web copy. It is not exported.

```ts
BigIntUtils.multiplyByNumber(1000n, 1.5) // 1500n
BigIntUtils.multiplyByNumber(1000n, 0.5) // 500n
BigIntUtils.multiplyByNumber(amount, multiplier, 10) // web scale

BigIntUtils.createPercentage(10n, 100n) // 0.1
BigIntUtils.createPercentage(0.0000000005, 0.0000000025) // 0.2

BigIntUtils.abs(-3n)
BigIntUtils.min(1n, 2n)
BigIntUtils.max(1n, 2n)
```

When both `createPercentage` inputs are numbers, it divides them directly and ignores `scale`.

`multiplyAsBigInt` and `usdToTokenAmount` take the decimal scale from the caller. There is no `USD_DECIMALS` export.

```ts
const USD_DECIMALS = 18 // app constant, not from this package

BigIntUtils.multiplyAsBigInt(2, 3, 2) // 6
BigIntUtils.usdToTokenAmount(5, 2, 6, USD_DECIMALS) // 2500000n
BigIntUtils.usdToTokenAmount(5, 2500, 18, USD_DECIMALS) // 2000000000000000n
BigIntUtils.usdToTokenAmount(0, 1, 6, USD_DECIMALS) // 0n
```

### Splitting

From the web bigint helpers. Remainder lands on the last bucket. Totals are exact.

```ts
BigIntUtils.splitEvenly(100n, 3) // [33n, 33n, 34n]

BigIntUtils.splitWithVariance(amount, count, 0.2, rng)
// variance <= 0, count === 1, or amount === 0n falls back to splitEvenly

BigIntUtils.clampToCaps([80n, 10n], [50n, 100n]) // [50n, 40n]
```

`splitEvenly` and `splitWithVariance` throw when `count <= 0`. `clampToCaps` throws when the caps are shorter than the amounts, or when the total cannot fit.

## Types

```ts
type DecimalLike = {
  toFixed(digits: number): string
  toNumber(): number
}

type NumberInput = number | DecimalLike | null | undefined
type UsdInput = NumberInput | string
type BigIntInput = bigint | number | string | DecimalLike
```

Prisma's `Decimal` and decimal.js both satisfy `DecimalLike`. Detection is structural (`toFixed` and `toNumber`), not `instanceof`.

## Names that moved

| Wallet today | This package |
| --- | --- |
| `formatNumber` | `formatNumber` |
| `formatCurrencyAmount` | `formatUsdBalance` (adds `$`, sign in front) |
| `formatUSD` | `formatUsd` |
| token balance via `formatNumber` | `formatCryptoBalance` |
| `formatPercentage` | `formatPercentage` |
| `formatInteger` | `formatInteger` |
| `formatTokenPrice` | `formatTokenPrice` (still an alias of `formatNumber`) |
| `USD_DECIMALS` / `PERCENTAGE_DECIMALS` | Not exported. Pass the scale in. |
