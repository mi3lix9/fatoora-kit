import { it } from "@effect/vitest"
import { Effect } from "effect"
import { describe, expect } from "vitest"
import * as Vat from "../../src/Vat.js"
import { simple, standardInvoice } from "./helpers.js"

const net = (unitPrice: string | number, quantity: string | number = 1, extra: object = {}) =>
  simple({ lines: [{ name: "x", quantity, unitPrice, ...extra }] }).pipe(Effect.map((info) => info.lines[0]))

describe("line net amount (BT-131, spec §9.3)", () => {
  it.effect("rounds the product half-up to two decimals", () =>
    Effect.gen(function*() {
      expect((yield* net("0.005")).netAmount).toBe("0.01")
      expect((yield* net("0.004")).netAmount).toBe("0.00")
      expect((yield* net("123.4949")).netAmount).toBe("123.49")
      expect((yield* net("123.4951")).netAmount).toBe("123.50")
      expect((yield* net("0.7143", 7)).netAmount).toBe("5.00") // 5.0001
      expect((yield* net("0.335", 3)).netAmount).toBe("1.01") // 1.005
    }))

  it.effect("converts numbers without float error", () =>
    Effect.gen(function*() {
      expect((yield* net(1.005)).netAmount).toBe("1.01")
      expect((yield* net(0.1, 3)).netAmount).toBe("0.30")
      expect((yield* net(1.1, 1.1)).netAmount).toBe("1.21")
      expect((yield* net(0.07, 100)).netAmount).toBe("7.00")
      expect((yield* net(1e-7)).netAmount).toBe("0.00")
    }))

  it.effect("divides by the base quantity before rounding", () =>
    Effect.gen(function*() {
      expect((yield* net(400, 10, { baseQuantity: 2 })).netAmount).toBe("2000.00") // spec example
      expect((yield* net(10, 1, { baseQuantity: 3 })).netAmount).toBe("3.33")
      expect((yield* net(10, 2, { baseQuantity: 3 })).netAmount).toBe("6.67")
      expect((yield* net("37.5", 250, { baseQuantity: 100 })).netAmount).toBe("93.75")
    }))

  it.effect("subtracts the allowance and adds the charge, each rounded separately", () =>
    Effect.gen(function*() {
      const spec = yield* net(100, 10, {
        discount: { amount: "100", reasonCode: "95", reason: "Discount" },
        charge: { amount: "25", reasonCode: "CG", reason: "Cleaning" }
      })
      expect(spec.netAmount).toBe("925.00") // spec example
      const rounded = yield* net("10.004", 1, {
        discount: { amount: "0.005", reason: "x" },
        charge: { amount: "0.005", reasonCode: "CG", reason: "y" }
      })
      // 10.00 - 0.01 + 0.01
      expect(rounded.netAmount).toBe("10.00")
      expect(rounded.allowance?.amount).toBe("0.01")
      expect(rounded.charge?.amount).toBe("0.01")
    }))

  it.effect("computes line VAT (KSA-11) and the amount with VAT (KSA-12)", () =>
    Effect.gen(function*() {
      const line = yield* net("869.57")
      expect(line.vatAmount).toBe("130.44")
      expect(line.totalAmount).toBe("1000.01")
      const zero = yield* net(50, 1, { vat: Vat.zero("VATEX-SA-35") })
      expect([zero.vatAmount, zero.totalAmount]).toEqual(["0.00", "50.00"])
    }))

  it.effect("formats quantity and price with at least two decimals and keeps more", () =>
    Effect.gen(function*() {
      const line = yield* net("2.5", "1.250000", { unitCode: "KGM" })
      expect(line.quantity).toBe("1.25")
      expect(line.unitPrice).toBe("2.50")
      expect(line.unitCode).toBe("KGM")
      expect((yield* net("33.333", 3)).unitPrice).toBe("33.333")
    }))
})

describe("document totals (spec §9.2, §9.6, §10)", () => {
  it.effect("rounds VAT once per category, not as a sum of rounded line VAT", () =>
    Effect.gen(function*() {
      const info = yield* simple({ lines: Array.from({ length: 10 }, () => ({ name: "x", quantity: 1, unitPrice: "0.10" })) as never })
      // each line: 0.015 -> 0.02, so the lines sum to 0.20; the document is 1.00 x 15% = 0.15
      expect(info.lines.map((line) => line.vatAmount)).toEqual(Array(10).fill("0.02"))
      expect(info.totals.vat).toBe("0.15")
      expect(info.totals.taxInclusive).toBe("1.15")
    }))

  it.effect("spec §9.6 example: S lines + charge - allowance, and an exempt line", () =>
    Effect.gen(function*() {
      const info = yield* standardInvoice({
        lines: [
          { name: "a", quantity: 10, unitPrice: 500 },
          { name: "b", quantity: 10, unitPrice: 300, vat: Vat.exempt("VATEX-SA-30") },
          { name: "c", quantity: 10, unitPrice: 80 }
        ],
        charges: [{ amount: "200", reasonCode: "CG", reason: "Cleaning" }],
        allowances: [{ amount: "100", reasonCode: "95", reason: "Discount" }]
      })
      expect(info.vatBreakdown.map((row) => [row.vat.category, row.taxableAmount, row.taxAmount])).toEqual([
        ["S", "5900.00", "885.00"],
        ["E", "3000.00", "0.00"]
      ])
      expect(info.totals).toMatchObject({
        lineExtension: "8800.00",
        allowances: "100.00",
        charges: "200.00",
        taxExclusive: "8900.00",
        vat: "885.00",
        taxInclusive: "9785.00",
        payable: "9785.00"
      })
    }))

  it.effect("applies the payable rounding amount (BT-114) and keeps its sign", () =>
    Effect.gen(function*() {
      const info = yield* simple({ lines: [{ name: "x", quantity: 1, unitPrice: "869.57" }], rounding: "-0.01" })
      expect(info.totals).toMatchObject({ taxInclusive: "1000.01", rounding: "-0.01", payable: "1000.00" })
    }))

  it.effect("category O never carries VAT", () =>
    Effect.gen(function*() {
      const info = yield* simple({ lines: [{ name: "fee", quantity: 1, unitPrice: "500", vat: Vat.outOfScope("Government fee") }] })
      expect(info.totals.vat).toBe("0.00")
      expect(info.vatBreakdown[0]?.vat).toMatchObject({ category: "O", exemptionCode: "VATEX-SA-OOS", exemptionReason: "Government fee" })
    }))

  it.effect("keeps one breakdown row per category and rate, in order of first use", () =>
    Effect.gen(function*() {
      const info = yield* simple({
        lines: [
          { name: "z", quantity: 1, unitPrice: 10, vat: Vat.zero("VATEX-SA-35") },
          { name: "s5", quantity: 1, unitPrice: 100, vat: { category: "S", rate: "5" } },
          { name: "s15", quantity: 1, unitPrice: 100 },
          { name: "z2", quantity: 2, unitPrice: 5, vat: Vat.zero("VATEX-SA-35") }
        ]
      })
      expect(info.vatBreakdown.map((row) => `${row.vat.category}${row.vat.rate}:${row.taxableAmount}:${row.taxAmount}`)).toEqual([
        "Z0:20.00:0.00",
        "S5:100.00:5.00",
        "S15:100.00:15.00"
      ])
      expect(info.totals.vat).toBe("20.00")
    }))
})

describe("foreign currency", () => {
  it.effect("converts the VAT total to SAR half-up (BT-111), once, from the document total", () =>
    Effect.gen(function*() {
      const info = yield* standardInvoice({
        currency: { code: "EUR", rate: "4.0832" },
        lines: [{ name: "x", quantity: 1, unitPrice: "82.33" }]
      })
      // VAT 12.3495 -> 12.35 EUR; 12.35 x 4.0832 = 50.43 SAR (50.42752)
      expect(info.totals.vat).toBe("12.35")
      expect(info.totals.vatInSar).toBe("50.43")
      expect(info.currency).toBe("EUR")
      expect(info.exchangeRate).toBe("4.0832")
    }))

  it.effect("SAR documents have rate 1 and the same VAT in SAR", () =>
    Effect.gen(function*() {
      const info = yield* simple({ lines: [{ name: "x", quantity: 1, unitPrice: 10 }] })
      expect([info.currency, info.exchangeRate, info.totals.vatInSar]).toEqual(["SAR", "1", "1.50"])
    }))
})

describe("prepayments (spec §9.5)", () => {
  const advance = { number: "46531", issueDate: "2021-07-31", issueTime: "12:28:17" }

  it.effect("spec example 1: prepaid 100 = 86.96 + 13.04, payable 130", () =>
    Effect.gen(function*() {
      const info = yield* standardInvoice({
        lines: [{ name: "x", quantity: 1, unitPrice: 200 }],
        prepayments: [{ invoice: advance, amount: "86.96" }]
      })
      const deduction = info.lines[1]
      expect(deduction).toMatchObject({
        id: "2",
        name: "Prepayment adjustment",
        quantity: "0.00",
        netAmount: "0.00",
        vatAmount: "0.00",
        totalAmount: "0.00",
        prepayment: { number: "46531", taxableAmount: "86.96", taxAmount: "13.04" }
      })
      expect(info.totals).toMatchObject({ lineExtension: "200.00", taxInclusive: "230.00", prepaid: "100.00", payable: "130.00" })
      // deduction lines add nothing to the VAT breakdown
      expect(info.vatBreakdown).toHaveLength(1)
    }))

  it.effect("spec example 2: E 40 + S15 10 + S5 50 -> prepaid 104, payable 126", () =>
    Effect.gen(function*() {
      const info = yield* standardInvoice({
        lines: [{ name: "x", quantity: 1, unitPrice: 200 }],
        prepayments: [
          { invoice: { ...advance, number: "1" }, amount: "40", vat: Vat.exempt("VATEX-SA-30") },
          { invoice: { ...advance, number: "2" }, amount: "10" },
          { invoice: { ...advance, number: "3" }, amount: "50", vat: { category: "S", rate: "5" } }
        ]
      })
      expect(info.lines.slice(1).map((line) => line.prepayment?.taxAmount)).toEqual(["0.00", "1.50", "2.50"])
      expect(info.totals).toMatchObject({ taxInclusive: "230.00", prepaid: "104.00", payable: "126.00" })
    }))

  it.effect("deduction lines continue the line ids and keep a custom name", () =>
    Effect.gen(function*() {
      const info = yield* standardInvoice({
        lines: [{ name: "a", quantity: 1, unitPrice: 10 }, { id: "x-2", name: "b", quantity: 1, unitPrice: 10 }],
        prepayments: [{ invoice: advance, amount: "5", name: "Advance for order 77" }]
      })
      expect(info.lines.map((line) => line.id)).toEqual(["1", "x-2", "3"])
      expect(info.lines[2]?.name).toBe("Advance for order 77")
    }))

  it.effect("a paid amount (BT-113) is added to the prepayments", () =>
    Effect.gen(function*() {
      const info = yield* simple({ lines: [{ name: "x", quantity: 1, unitPrice: 100 }], paid: "20" })
      expect(info.totals).toMatchObject({ prepaid: "20.00", taxInclusive: "115.00", payable: "95.00" })
    }))
})

describe("price discount and normalisation", () => {
  it.effect("keeps the net price and the discount; the gross price is their sum", () =>
    Effect.gen(function*() {
      const line = yield* net(450, 4, { priceDiscount: 50 })
      expect(line).toMatchObject({ unitPrice: "450.00", priceDiscount: "50.00", netAmount: "1800.00" })
    }))

  it.effect("credit and debit notes default the payment means to cash", () =>
    Effect.gen(function*() {
      const info = yield* simple({ type: "credit-note", original: { number: "INV-0" }, reason: "Returned", lines: [{ name: "x", quantity: 1, unitPrice: 1 }] })
      expect(info.payments).toEqual([{ means: "cash" }])
      expect(info.original).toEqual([{ number: "INV-0" }])
    }))

  it.effect("defaults country to SA and writes CRN scheme otherId as crn", () =>
    Effect.gen(function*() {
      const info = yield* standardInvoice({
        seller: { name: "S", vatNumber: "399999999900003", otherId: { scheme: "CRN", value: "1010010000" }, address: { street: "s", building: "1234", district: "d", city: "c", postalCode: "12345" } },
        lines: [{ name: "x", quantity: 1, unitPrice: 1 }]
      })
      expect(info.seller?.crn).toBe("1010010000")
      expect(info.seller?.otherId).toBeUndefined()
      expect(info.seller?.address.country).toBe("SA")
    }))
})
