/**
 * Exact decimal arithmetic on bigint fixed point. No floats anywhere: numbers
 * from user input are converted from their shortest string form.
 *
 * A `Dec` is `units / 10^scale`. Rounding is "half-up" as in the ZATCA XML
 * standard §10 (half-way values go away from zero, like decimal.js
 * `ROUND_HALF_UP`).
 *
 * @internal
 */

/** A decimal value: `units / 10^scale`. */
export interface Dec {
  readonly units: bigint
  readonly scale: number
}

const POW10_CACHE = new Map<number, bigint>()

const pow10 = (n: number): bigint => {
  let cached = POW10_CACHE.get(n)
  if (cached === undefined) {
    cached = 10n ** BigInt(n)
    POW10_CACHE.set(n, cached)
  }
  return cached
}

const make = (units: bigint, scale: number): Dec => ({ units, scale })

/** Zero. */
export const ZERO: Dec = make(0n, 0)

const DECIMAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/

/**
 * Parse a decimal string (`"14"`, `"-0.5"`, `"1e-7"`) or a finite number
 * (through its shortest round-trip string, `String(n)`).
 *
 * @throws RangeError when the input is not a finite decimal.
 */
export const parse = (input: string | number): Dec => {
  const text = typeof input === "number" ? String(input) : input.trim()
  const match = DECIMAL_PATTERN.exec(text)
  if (match === null) throw new RangeError(`not a decimal number: ${String(input)}`)
  const [, sign = "", int = "0", frac = "", exp = "0"] = match
  let units = BigInt(int + frac)
  let scale = frac.length - Number(exp)
  if (scale < 0) {
    units *= pow10(-scale)
    scale = 0
  }
  return make(sign === "-" ? -units : units, scale)
}

const rescaleUp = (a: Dec, scale: number): bigint => (scale === a.scale ? a.units : a.units * pow10(scale - a.scale))

/** `a + b`, exact. */
export const add = (a: Dec, b: Dec): Dec => {
  const scale = Math.max(a.scale, b.scale)
  return make(rescaleUp(a, scale) + rescaleUp(b, scale), scale)
}

/** `a - b`, exact. */
export const sub = (a: Dec, b: Dec): Dec => {
  const scale = Math.max(a.scale, b.scale)
  return make(rescaleUp(a, scale) - rescaleUp(b, scale), scale)
}

/** `a * b`, exact. */
export const mul = (a: Dec, b: Dec): Dec => make(a.units * b.units, a.scale + b.scale)

/** `-a`. */
export const neg = (a: Dec): Dec => make(-a.units, a.scale)

/** Sum of many values. */
export const sum = (values: Iterable<Dec>): Dec => {
  let total = ZERO
  for (const value of values) total = add(total, value)
  return total
}

/** Compare: negative, zero or positive. */
export const compare = (a: Dec, b: Dec): number => {
  const scale = Math.max(a.scale, b.scale)
  const x = rescaleUp(a, scale)
  const y = rescaleUp(b, scale)
  return x < y ? -1 : x > y ? 1 : 0
}

/** `a == b` as numbers (`1.0` equals `1`). */
export const equals = (a: Dec, b: Dec): boolean => compare(a, b) === 0

/** True for zero at any scale. */
export const isZero = (a: Dec): boolean => a.units === 0n

/** True when below zero. */
export const isNegative = (a: Dec): boolean => a.units < 0n

/** Integer division of `num / den` rounded half away from zero. `den` must not be zero. */
const roundDiv = (num: bigint, den: bigint): bigint => {
  const negative = num < 0n !== den < 0n
  const n = num < 0n ? -num : num
  const d = den < 0n ? -den : den
  const quotient = n / d
  const remainder = n % d
  const rounded = remainder * 2n >= d ? quotient + 1n : quotient
  return negative ? -rounded : rounded
}

/** Round to `scale` fraction digits, half-up. A value with fewer digits is only widened. */
export const round = (a: Dec, scale: number): Dec => {
  if (a.scale <= scale) return make(a.units * pow10(scale - a.scale), scale)
  return make(roundDiv(a.units, pow10(a.scale - scale)), scale)
}

/** `a / b` rounded half-up to `scale` fraction digits. `b` must not be zero. */
export const divRound = (a: Dec, b: Dec, scale: number): Dec => {
  if (b.units === 0n) throw new RangeError("division by zero")
  // (a.units / 10^a.s) / (b.units / 10^b.s) * 10^scale
  const num = a.units * pow10(scale + b.scale)
  const den = b.units * pow10(a.scale)
  return make(roundDiv(num, den), scale)
}

/** `a * rate / 100`, rounded half-up to `scale` (default 2). */
export const percentOf = (a: Dec, rate: Dec, scale = 2): Dec => round(mul(mul(a, rate), make(1n, 2)), scale)

/** Exactly `scale` fraction digits (rounds half-up when needed), e.g. `"14.00"`. */
export const toFixed = (a: Dec, scale: number): string => {
  const r = round(a, scale)
  const negative = r.units < 0n
  const digits = (negative ? -r.units : r.units).toString().padStart(scale + 1, "0")
  const int = digits.slice(0, digits.length - scale)
  const frac = digits.slice(digits.length - scale)
  const body = scale === 0 ? int : `${int}.${frac}`
  return negative && r.units !== 0n ? `-${body}` : body
}

/**
 * Decimal text with trailing zeros trimmed down to `minScale` fraction digits,
 * e.g. `format(parse("2.500000"), 2)` is `"2.50"` and `format(parse("2"), 0)` is `"2"`.
 */
export const format = (a: Dec, minScale = 0): string => {
  let scale = a.scale
  let units = a.units
  while (scale > minScale && units % 10n === 0n) {
    units /= 10n
    scale -= 1
  }
  if (scale < minScale) {
    units *= pow10(minScale - scale)
    scale = minScale
  }
  return toFixed(make(units, scale), scale)
}

/** Canonical comparison key: no trailing zeros, no exponent, `-0` is `0`. */
export const canonical = (input: string | number): string => format(parse(input), 0)
