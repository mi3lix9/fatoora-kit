import { it } from "@effect/vitest"
import { Effect } from "effect"
import { describe, expect } from "vitest"
import { InvalidInput, type Issue } from "../../src/Errors.js"
import * as Invoice from "../../src/Invoice/index.js"
import * as Vat from "../../src/Vat.js"
import { fixed, sellerAndBuyer } from "./helpers.js"
import { buyer, seller } from "./samples.js"

const line = { name: "x", quantity: 1, unitPrice: 10 } as const
const note = { type: "credit-note", original: { number: "INV-0" }, reason: "Returned" } as const

type Row = readonly [
  description: string,
  kind: "standard" | "simplified",
  input: Record<string, unknown>,
  code: string,
  path: ReadonlyArray<string | number>
]

const std = { ...fixed, ...sellerAndBuyer, lines: [line] }
const sim = { ...fixed, seller, lines: [line] }

const rows: ReadonlyArray<Row> = [
  // flags
  ["export flag on simplified", "simplified", { ...sim, flags: { export: true } }, "BR-KSA-31", ["flags", "export"]],
  ["selfBilled flag on simplified", "simplified", { ...sim, flags: { selfBilled: true } }, "BR-KSA-31", ["flags", "selfBilled"]],
  ["export together with selfBilled", "standard", { ...std, flags: { export: true, selfBilled: true }, buyer: { ...buyer, vatNumber: undefined } }, "BR-KSA-07", ["flags", "selfBilled"]],
  // buyer
  ["standard without buyer", "standard", { ...std, buyer: undefined }, "BR-KSA-42", ["buyer"]],
  ["standard buyer without name", "standard", { ...std, buyer: { ...buyer, name: undefined } }, "BR-KSA-42", ["buyer", "name"]],
  ["standard buyer without any id", "standard", { ...std, buyer: { ...buyer, vatNumber: undefined } }, "BR-KSA-81", ["buyer", "vatNumber"]],
  ["standard buyer without address", "standard", { ...std, buyer: { ...buyer, address: undefined } }, "BR-KSA-10", ["buyer", "address"]],
  ["Saudi buyer without building", "standard", { ...std, buyer: { ...buyer, address: { ...buyer.address, building: undefined } } }, "BR-KSA-63", ["buyer", "address", "building"]],
  ["Saudi buyer with 4 digit postal code", "standard", { ...std, buyer: { ...buyer, address: { ...buyer.address, postalCode: "1234" } } }, "BR-KSA-67", ["buyer", "address", "postalCode"]],
  ["export with a buyer VAT number", "standard", { ...std, flags: { export: true } }, "BR-KSA-46", ["buyer", "vatNumber"]],
  // supply
  ["standard invoice without supply date", "standard", { ...std, supplyDate: undefined }, "BR-KSA-15", ["supplyDate"]],
  ["summary without supply period", "simplified", { ...sim, flags: { summary: true }, buyer: { name: "Acme" } }, "BR-KSA-72", ["supplyPeriod"]],
  ["summary without buyer name", "simplified", { ...sim, flags: { summary: true }, supplyPeriod: { start: "2026-11-01", end: "2026-11-30" } }, "BR-KSA-71", ["buyer", "name"]],
  ["supply period reversed", "simplified", { ...sim, supplyPeriod: { start: "2026-11-30", end: "2026-11-01" } }, "BR-KSA-72", ["supplyPeriod"]],
  // notes
  ["credit note without reason", "simplified", { ...sim, ...note, reason: undefined }, "BR-KSA-17", ["reason"]],
  ["debit note with blank reason", "standard", { ...std, ...note, type: "debit-note", reason: "  " }, "BR-KSA-17", ["reason"]],
  ["credit note without original", "simplified", { ...sim, ...note, original: undefined }, "BR-KSA-56", ["original"]],
  ["credit note with empty original number", "simplified", { ...sim, ...note, original: [{ number: "" }] }, "BR-KSA-56", ["original", 0, "number"]],
  // currency
  ["foreign currency without a rate", "standard", { ...std, currency: "USD" }, "INPUT-EXCHANGE-RATE", ["currency"]],
  ["exchange rate zero", "standard", { ...std, currency: { code: "USD", rate: "0" } }, "INPUT-EXCHANGE-RATE", ["currency", "rate"]],
  ["currency that is not ISO 4217", "standard", { ...std, currency: "usd" }, "BR-KSA-CL-01", ["currency"]],
  // seller
  ["seller without an id", "standard", { ...std, seller: { ...seller, crn: undefined } }, "BR-KSA-08", ["seller", "crn"]],
  ["seller with two ids", "standard", { ...std, seller: { ...seller, otherId: { scheme: "MOM", value: "1" } } }, "BR-KSA-08", ["seller", "otherId"]],
  ["seller building with 3 digits", "standard", { ...std, seller: { ...seller, address: { ...seller.address, building: "123" } } }, "BR-KSA-37", ["seller", "address", "building"]],
  ["seller postal code with 4 digits", "standard", { ...std, seller: { ...seller, address: { ...seller.address, postalCode: "2333" } } }, "BR-KSA-66", ["seller", "address", "postalCode"]],
  ["seller VAT number not starting with 3", "standard", { ...std, seller: { ...seller, vatNumber: "199999999900003" } }, "BR-KSA-39", ["seller", "vatNumber"]],
  ["buyer VAT number not ending with 3", "standard", { ...std, buyer: { ...buyer, vatNumber: "399999999800001" } }, "BR-KSA-44", ["buyer", "vatNumber"]],
  // VAT
  ["standard rate 7", "simplified", { ...sim, lines: [{ ...line, vat: { category: "S", rate: "7" } }] }, "BR-KSA-84", ["lines", 0, "vat", "rate"]],
  ["zero rated with rate 5", "simplified", { ...sim, lines: [{ ...line, vat: { ...Vat.zero("VATEX-SA-35"), rate: "5" } }] }, "BR-Z-05", ["lines", 0, "vat", "rate"]],
  ["out of scope line with a rate", "simplified", { ...sim, lines: [{ ...line, vat: { ...Vat.outOfScope("x"), rate: "15" } }] }, "BR-KSA-11", ["lines", 0, "vat", "rate"]],
  ["out of scope allowance with a rate", "simplified", { ...sim, allowances: [{ amount: "1", vat: { ...Vat.outOfScope("x"), rate: "15" } }] }, "BR-KSA-12", ["allowances", 0, "vat", "rate"]],
  ["out of scope charge with a rate", "simplified", { ...sim, charges: [{ amount: "1", reasonCode: "CG", reason: "x", vat: { ...Vat.outOfScope("x"), rate: "15" } }] }, "BR-KSA-13", ["charges", 0, "vat", "rate"]],
  ["exempt without a code", "simplified", { ...sim, lines: [{ ...line, vat: { category: "E", rate: "0" } }] }, "BR-KSA-23", ["lines", 0, "vat", "exemptionCode"]],
  ["out of scope without a code", "simplified", { ...sim, lines: [{ ...line, vat: { category: "O", rate: "0", exemptionReason: "x" } }] }, "BR-KSA-24", ["lines", 0, "vat", "exemptionCode"]],
  ["zero rated without a code", "simplified", { ...sim, lines: [{ ...line, vat: { category: "Z", rate: "0" } }] }, "BR-KSA-CL-04", ["lines", 0, "vat", "exemptionCode"]],
  ["export code on an exempt line", "simplified", { ...sim, lines: [{ ...line, vat: { category: "E", rate: "0", exemptionCode: "VATEX-SA-32" } }] }, "BR-KSA-CL-04", ["lines", 0, "vat", "exemptionCode"]],
  ["out of scope without a reason", "simplified", { ...sim, lines: [{ ...line, vat: Vat.outOfScope(" ") }] }, "BR-O-10", ["lines", 0, "vat", "exemptionReason"]],
  [
    "two exemption codes in one category",
    "simplified",
    { ...sim, lines: [{ ...line, vat: Vat.zero("VATEX-SA-35") }, { ...line, vat: Vat.zero("VATEX-SA-36") }] },
    "BR-Z-08",
    ["lines", 1, "vat", "exemptionCode"]
  ],
  // adjustments
  ["line charge without reason code", "simplified", { ...sim, lines: [{ ...line, charge: { amount: "1", reason: "x" } }] }, "BR-KSA-20", ["lines", 0, "charge", "reasonCode"]],
  ["line charge without reason", "simplified", { ...sim, lines: [{ ...line, charge: { amount: "1", reasonCode: "CG" } }] }, "BR-KSA-22", ["lines", 0, "charge", "reason"]],
  ["document charge without reason code", "simplified", { ...sim, charges: [{ amount: "1", reason: "x" }] }, "BR-KSA-19", ["charges", 0, "reasonCode"]],
  ["document charge without reason", "simplified", { ...sim, charges: [{ amount: "1", reasonCode: "CG" }] }, "BR-KSA-21", ["charges", 0, "reason"]],
  ["negative allowance", "simplified", { ...sim, allowances: [{ amount: "-5" }] }, "BR-KSA-DEC-01", ["allowances", 0, "amount"]],
  // lines
  ["negative unit price", "simplified", { ...sim, lines: [{ ...line, unitPrice: "-1" }] }, "BR-27", ["lines", 0, "unitPrice"]],
  ["base quantity zero", "simplified", { ...sim, lines: [{ ...line, baseQuantity: 0 }] }, "INPUT-BASE-QUANTITY", ["lines", 0, "baseQuantity"]],
  ["quantity that is not a number", "simplified", { ...sim, lines: [{ ...line, quantity: "two" }] }, "INPUT-SCHEMA", ["lines", 0, "quantity"]],
  ["no lines", "simplified", { ...sim, lines: [] }, "INPUT-SCHEMA", ["lines", 0]],
  // prepayments
  ["prepayment without issue date", "standard", { ...std, prepayments: [{ invoice: { number: "P1", issueTime: "10:00:00" }, amount: "5" }] }, "BR-KSA-73", ["prepayments", 0, "invoice", "issueDate"]],
  ["prepayment without issue time", "standard", { ...std, prepayments: [{ invoice: { number: "P1", issueDate: "2026-11-01" }, amount: "5" }] }, "BR-KSA-73", ["prepayments", 0, "invoice", "issueTime"]],
  ["prepayment with negative amount", "standard", { ...std, prepayments: [{ invoice: { number: "P1", issueDate: "2026-11-01", issueTime: "10:00:00" }, amount: "-5" }] }, "BR-KSA-79", ["prepayments", 0, "amount"]],
  // education and healthcare
  ["education supply without a national id", "standard", { ...std, lines: [{ ...line, vat: Vat.zero("VATEX-SA-EDU") }] }, "BR-KSA-49", ["buyer", "otherId"]],
  ["simplified healthcare supply without buyer name", "simplified", { ...sim, lines: [{ ...line, vat: Vat.zero("VATEX-SA-HEA") }] }, "BR-KSA-25", ["buyer", "name"]],
  // header
  ["empty number", "simplified", { ...sim, number: " " }, "BR-02", ["number"]],
  ["uuid with illegal characters", "simplified", { ...sim, uuid: "not a uuid!" }, "BR-KSA-03", ["uuid"]],
  ["issue date that does not exist", "simplified", { ...sim, issueDate: "2026-02-30" }, "BR-KSA-F-01", ["issueDate"]],
  ["issue date in the wrong format", "simplified", { ...sim, issueDate: "01/12/2026" }, "BR-KSA-F-01", ["issueDate"]],
  ["issue time past 24h", "simplified", { ...sim, issueTime: "25:00:00" }, "BR-KSA-F-02", ["issueTime"]],
  ["supply date that does not exist", "standard", { ...std, supplyDate: "2026-13-01" }, "BR-KSA-F-01", ["supplyDate"]]
]

const issuesOf = (kind: "standard" | "simplified", input: Record<string, unknown>) =>
  Invoice.make({ kind, ...input } as Invoice.MakeInput).pipe(
    Effect.flip,
    Effect.map((error) => {
      expect(error).toBeInstanceOf(InvalidInput)
      return error.issues
    })
  )

describe("Invoice constructors reject invalid input with InvalidInput", () => {
  for (const [description, kind, input, code, path] of rows) {
    it.effect(`${description} -> ${code}`, () =>
      Effect.gen(function*() {
        const issues = yield* issuesOf(kind, input)
        const found = issues.find((issue) => issue.code === code && JSON.stringify(issue.path) === JSON.stringify(path))
        expect(found, JSON.stringify(issues)).toBeDefined()
        expect(found).toMatchObject({ category: "INPUT", severity: "error" })
        expect(found?.message.length).toBeGreaterThan(0)
        expect(found?.fix?.length).toBeGreaterThan(0)
      }))
  }

  it.effect("reports every problem at once, not only the first", () =>
    Effect.gen(function*() {
      const issues = yield* issuesOf("standard", { ...fixed, seller, lines: [{ ...line, unitPrice: -1 }], type: "credit-note" })
      // BR-KSA-15 (supply date) applies to invoices only, not to credit notes
      expect(issues.map((issue: Issue) => issue.code).sort()).toEqual(["BR-27", "BR-KSA-17", "BR-KSA-42", "BR-KSA-56"])
    }))

  it.effect("the error message names the problem", () =>
    Effect.gen(function*() {
      const error = yield* Invoice.simplified({ ...fixed, seller, lines: [line], flags: { export: true } } as never).pipe(Effect.flip)
      expect(error._tag).toBe("InvalidInput")
      expect(error.message).toContain("export")
    }))

  it.effect("kind must be standard or simplified", () =>
    Effect.gen(function*() {
      const error = yield* Invoice.make({ ...fixed, lines: [line] } as never).pipe(Effect.flip)
      expect(error.issues[0]).toMatchObject({ code: "BR-KSA-06", path: ["kind"] })
    }))

  it.effect("input that is not an object is rejected, not thrown", () =>
    Effect.gen(function*() {
      const error = yield* Invoice.standard(null as never).pipe(Effect.flip)
      expect(error._tag).toBe("InvalidInput")
    }))

  it.effect("undefined optional values count as absent", () =>
    Effect.gen(function*() {
      const info = yield* Invoice.simplified({ ...fixed, seller, lines: [line], buyer: undefined, notes: undefined } as never)
      expect(info.buyer).toBeUndefined()
    }))

  it.effect("valid input passes the same checks", () =>
    Effect.gen(function*() {
      const info = yield* Invoice.standard({ ...fixed, ...sellerAndBuyer, lines: [line] })
      expect(info.kind).toBe("standard")
    }))
})
