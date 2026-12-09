import { describe, expect, it } from "vitest"
import * as D from "../../src/internal/decimal.js"

const fixed = (value: string, scale: number): string => D.toFixed(D.parse(value), scale)

describe("decimal", () => {
  it("parses strings, numbers through their shortest string, and exponents", () => {
    expect(D.format(D.parse("14"))).toBe("14")
    expect(D.format(D.parse(1.005))).toBe("1.005") // a float would be 1.00499999999999989...
    expect(D.format(D.parse(0.1 + 0.2), 0)).toBe("0.30000000000000004")
    expect(D.format(D.parse(1e-7))).toBe("0.0000001")
    expect(D.format(D.parse(1e21))).toBe("1000000000000000000000")
    expect(D.format(D.parse("-0.50"), 1)).toBe("-0.5")
    expect(() => D.parse("abc")).toThrow(RangeError)
    expect(() => D.parse("1,5")).toThrow(RangeError)
  })

  it("rounds half-up on the digit after the target scale (spec §10)", () => {
    expect(fixed("123.4949", 2)).toBe("123.49")
    expect(fixed("123.4951", 2)).toBe("123.50")
    expect(fixed("123.4949499", 4)).toBe("123.4949")
    expect(fixed("123.49495001", 4)).toBe("123.4950")
    expect(fixed("0.005", 2)).toBe("0.01")
    expect(fixed("0.004999999999999999999", 2)).toBe("0.00")
    expect(fixed("2.675", 2)).toBe("2.68") // floats give 2.67
  })

  it("rounds negative halves away from zero", () => {
    expect(fixed("-0.005", 2)).toBe("-0.01")
    expect(fixed("-0.004", 2)).toBe("0.00")
    expect(fixed("-1.005", 2)).toBe("-1.01")
  })

  it("keeps exact arithmetic", () => {
    expect(D.format(D.add(D.parse("0.1"), D.parse("0.2")))).toBe("0.3")
    expect(D.format(D.mul(D.parse("1.1"), D.parse("1.1")))).toBe("1.21")
    expect(D.format(D.sub(D.parse("1"), D.parse("0.9")))).toBe("0.1")
    expect(D.compare(D.parse("1.0"), D.parse("1"))).toBe(0)
    expect(D.equals(D.parse("15.00"), D.parse("15"))).toBe(true)
  })

  it("divides with half-up rounding", () => {
    expect(D.toFixed(D.divRound(D.parse("10"), D.parse("3"), 2), 2)).toBe("3.33")
    expect(D.toFixed(D.divRound(D.parse("20"), D.parse("3"), 2), 2)).toBe("6.67")
    expect(D.toFixed(D.divRound(D.parse("1"), D.parse("8"), 2), 2)).toBe("0.13") // 0.125
    expect(D.toFixed(D.divRound(D.parse("-1"), D.parse("8"), 2), 2)).toBe("-0.13")
    expect(() => D.divRound(D.parse("1"), D.parse("0"), 2)).toThrow(RangeError)
  })

  it("formats with a minimum number of fraction digits", () => {
    expect(D.format(D.parse("2.500000"), 2)).toBe("2.50")
    expect(D.format(D.parse("2"), 2)).toBe("2.00")
    expect(D.format(D.parse("2.123456"), 2)).toBe("2.123456")
    expect(D.canonical("00.00")).toBe("0")
    expect(D.canonical("-0.00")).toBe("0")
    expect(D.canonical("15.00")).toBe("15")
  })

  it("percentOf rounds the final result once", () => {
    expect(D.toFixed(D.percentOf(D.parse("869.57"), D.parse("15")), 2)).toBe("130.44") // 130.4355
    expect(D.toFixed(D.percentOf(D.parse("86.96"), D.parse("15")), 2)).toBe("13.04") // 13.044
  })
})
