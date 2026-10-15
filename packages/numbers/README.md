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

`formatNumber` is the general formatter. The named formatters below are presets on top of it, except `formatUsdCompact`, `abbreviateNumber`, `formatLargeNumber`, and `formatSwapAmount`.

Two pairs that look alike:

- `formatUsdBalance` is a cash balance. `$1,234.50` stays written out, and abbreviation starts at 10 million.
- `formatUsdCompact` is a compact dollar headline. Abbreviation starts at one thousand, so the same amount is `$1.23K`.
- `formatCryptoBalance` is a token balance. It uses grouping, two fraction digits, and subscript dust (`0.0₆123`).
- `formatSwapAmount` is a swap size. It keeps three significant digits after leading zeros, with no commas and no subscripts (`0.0000150`).

### `formatNumber(value, options?)`

Use when no preset fits and you need to set the fraction digits, subscript behavior, or abbreviation threshold yourself.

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
| `showNegativeSign` | `true` |
| `showPositiveSign` | `false` |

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

### `formatCryptoBalance(value, options?)`

Use when the value is a token balance already in human units, and a million tokens should still read as `1,000,000.00`.

Atomic units go through `formatBigInt` first.

```ts
// equivalent to -> formatNumber(value)
// Pass options to override.
NumberUtils.formatCryptoBalance(1234.5) // "1,234.50"
NumberUtils.formatCryptoBalance(0.0000001234) // "0.0₆123"
NumberUtils.formatCryptoBalance(0.000015045814) // "0.000015"
```

### `formatUsdBalance(value, options?)`

Use when the value is someone's cash balance, rewards, or fees, and `$1,234.50` should stay fully written.

Replaces `formatCurrencyAmount`. The `$` is applied after formatting, with the sign in front. `showCurrencySymbol` defaults to `true`. `0`, `null`, `undefined`, and `NaN` return `$0.00`. Amounts at or above 10 million still abbreviate. There is no subscript for dust.

```ts
// equivalent to -> formatNumber(value, { minDecimals: 2, maxDecimals: 2, minSignificantDigits: 0, showExponents: false })
// Pass options to override. `$` is applied outside that call.
NumberUtils.formatUsdBalance(1234.5) // "$1,234.50"
NumberUtils.formatUsdBalance(-1.2) // "-$1.20"
NumberUtils.formatUsdBalance(0) // "$0.00"
NumberUtils.formatUsdBalance(12_345_678) // "$12.3M"
NumberUtils.formatUsdBalance(1234.5, { showCurrencySymbol: false }) // "1,234.50"
NumberUtils.formatUsdBalance(1.2, { showPositiveSign: true }) // "+$1.20"
```

### `formatUsdCompact(value, options?)`

Use when the value is a dollar headline in a tight row: market cap, volume, liquidity, or trade size. Abbreviation starts at one thousand, not ten million.

Not a `formatNumber` wrapper. It abbreviates with two fraction digits and keeps trailing zeros, then puts `$` in front. `showCurrencySymbol` defaults to `true`. `0`, `null`, `undefined`, and `NaN` return `$0.00`.

```ts
NumberUtils.formatUsdCompact(1.5) // "$1.50"
NumberUtils.formatUsdCompact(1234.5) // "$1.23K"
NumberUtils.formatUsdCompact(-12_345_678) // "-$12.35M"
NumberUtils.formatUsdCompact(null) // "$0.00"
NumberUtils.formatUsdCompact(1234.5, { showCurrencySymbol: false }) // "1.23K"
```

### `formatPercentage(value, options?)`

Use when the value is already a percent (`12.3` means 12.3%) and the caller will add `%` if the UI needs it.

Does not append `%`. Dust collapses to `0` because subscripts are off.

```ts
// equivalent to -> formatNumber(value, { minDecimals: 0, maxDecimals: 2, minSignificantDigits: 0, showExponents: false })
// Pass options to override.
NumberUtils.formatPercentage(12.3) // "12.3"
NumberUtils.formatPercentage(12.345) // "12.35"
NumberUtils.formatPercentage(0.0000001234) // "0"
```

### `formatInteger(value, options?)`

Use when the value is a count: transactions, holders, or points. The fraction is dropped.

Counts at or above 10 million still abbreviate.

```ts
// equivalent to -> formatNumber(value, { minDecimals: 0, maxDecimals: 0, minSignificantDigits: 0, showExponents: false })
// Pass options to override.
NumberUtils.formatInteger(6737233.2323223) // "6,737,233"
NumberUtils.formatInteger(12_345_678, { abbreviateLargeNumbers: false }) // "12,345,678"
```

### `formatTokenPrice(value)`

Use when the value is a token price in USD and it should follow the general formatter, including subscript dust and the 10 million abbreviation threshold. The caller adds `$`.

```ts
// equivalent to -> formatNumber(value)
// Pass options to override.
NumberUtils.formatTokenPrice(1234.5) // "1,234.50"
NumberUtils.formatTokenPrice(0.0000001234) // "0.0₆123"
```

### `formatBigInt(atomic, decimals, options?)`

Use when the value is still in atomic units (`bigint`, integer string, or `DecimalLike`) and the result should look like `formatNumber`.

`decimals` is the token scale. A `DecimalLike` is read with `toFixed(0)` and treated as the atomic integer.

```ts
// equivalent to -> formatNumber(humanAmount)
// Pass options to override. `humanAmount` is the atomic value divided by 10 ** decimals.
NumberUtils.formatBigInt(1_500000n, 6) // "1.50"
NumberUtils.formatBigInt('1500000', 6) // "1.50"
```

### `abbreviateNumber(value, decimals = 2, preserveTrailingZeros = false)`

Use when you want `K` / `M` / `B` / `T` / `P` / `E` and you are choosing the fraction digits yourself. Abbreviation starts at 1,000. This does not add `$` or grouping commas.

`preserveTrailingZeros` keeps `1.50K` instead of `1.5K`. An exact tier uses that suffix. A coefficient that rounds to `1,000` promotes to the next suffix. Negatives keep the minus.

```ts
NumberUtils.abbreviateNumber(1_000_000, 2) // "1M"
NumberUtils.abbreviateNumber(999_500, 0) // "1M"
NumberUtils.abbreviateNumber(1500, 2) // "1.5K"
NumberUtils.abbreviateNumber(1500, 2, true) // "1.50K"
```

### `formatLargeNumber(value)`

Use when a stat such as market cap, liquidity, or volume should abbreviate from one thousand, with two fraction digits and trailing zeros removed. A `DecimalLike` is read with `toNumber()`. This does not add `$`.

`formatLargeNumber(1500)` is `1.5K`. `formatUsdCompact(1500)` is `$1.50K`.

```ts
NumberUtils.formatLargeNumber(1500) // "1.5K"
NumberUtils.formatLargeNumber(1_000_000) // "1M"
```

### `formatSwapAmount(value)`

Use when the value is a swap input or output and the UI needs the first three significant digits, including a small amount that must not become a subscript or a rounded balance.

No commas, no `$`, no abbreviation, and no `formatNumber` rounding. A negative returns `<0`. `0` returns `0`. Scientific notation is expanded before the split, so `1.5e-7` stays a decimal.

```ts
NumberUtils.formatSwapAmount(0.15045814096) // "0.150"
NumberUtils.formatSwapAmount(0.000015045814) // "0.0000150"
NumberUtils.formatSwapAmount(1.5e-7) // "0.00000015"
NumberUtils.formatSwapAmount(1234.5) // "1234.5"
```

`formatCryptoBalance(0.000015045814)` is `0.000015`. `formatSwapAmount` keeps the third significant digit: `0.0000150`.

### `expToString(value)`

Use when a number or numeric string is in scientific notation and a later step needs the full plain decimal, not a display string. The minus stays on the outside, so `-1e-7` is `-0.0000001`.

```ts
NumberUtils.expToString(1e23) // "100000000000000000000000"
NumberUtils.expToString(-1e-7) // "-0.0000001"
```

### `computePercentile(sorted, percentile)`

Use when you already have an ascending list of numbers and need a linearly interpolated percentile. Empty input returns `null`. `50` on five sorted values is the middle value.

```ts
NumberUtils.computePercentile([10, 20, 30, 40, 50], 50) // 30
NumberUtils.computePercentile([10, 20, 30, 40, 50], 95) // 48
NumberUtils.computePercentile([], 50) // null
```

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
| `formatUSD` | `formatUsdCompact` |
| token balance via `formatNumber` | `formatCryptoBalance` |
| `formatPercentage` | `formatPercentage` |
| `formatInteger` | `formatInteger` |
| `formatTokenPrice` | `formatTokenPrice` (still an alias of `formatNumber`) |
| `USD_DECIMALS` / `PERCENTAGE_DECIMALS` | Not exported. Pass the scale in. |
