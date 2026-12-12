import { readFileSync } from "node:fs"
import { it } from "@effect/vitest"
import { Effect, Random } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect } from "vitest"
import * as Invoice from "../../src/Invoice/index.js"
import { cases, PIH_SEED } from "./cases.js"
import { fixed, simple, standardInvoice } from "./helpers.js"

describe("parse(toXml(info)) gives back the same Info", () => {
  for (const entry of cases) {
    it.effect(entry.name, () =>
      Effect.gen(function*() {
        const base = yield* Invoice.make({ kind: entry.kind, ...entry.input } as Invoice.MakeInput)
        const info = new Invoice.Info({ ...base, icv: entry.icv, pih: PIH_SEED })
        const parsed = yield* Invoice.parse(Invoice.toXml(info))
        // The exchange rate is not in the XML (the SDK samples have no TaxExchangeRate); the parser
        // derives it from the two VAT totals, or 1 when VAT is 0.
        expect({ ...parsed, exchangeRate: "" }).toEqual({ ...info, exchangeRate: "" })
        expect(Invoice.toXml(parsed)).toBe(Invoice.toXml(info))
      }))
  }
})

describe("parse", () => {
  it.effect("reads a historical invoice whose IssueTime ends in Z and keeps the time as written", () =>
    Effect.gen(function*() {
      const xml = readFileSync(new URL("../fixtures/e2e/01-simplified-invoice.xml", import.meta.url), "utf8").replace("<cbc:IssueTime>10:01:00</cbc:IssueTime>", "<cbc:IssueTime>12:34:56Z</cbc:IssueTime>")
      expect(xml).toContain("12:34:56Z")
      const parsed = yield* Invoice.parse(xml)
      expect(parsed.issueTime).toBe("12:34:56Z")
      expect(Invoice.toXml(parsed)).toContain("<cbc:IssueTime>12:34:56Z</cbc:IssueTime>")
    }))

  it.effect("derives the exchange rate from the two VAT totals", () =>
    Effect.gen(function*() {
      const info = yield* standardInvoice({ currency: { code: "USD", rate: "3.75" }, lines: [{ name: "x", quantity: 1, unitPrice: 100 }] })
      expect((yield* Invoice.parse(Invoice.toXml(info))).exchangeRate).toBe("3.75")
    }))

  const failure = (xml: string) => Invoice.parse(xml).pipe(Effect.flip, Effect.map((error) => error))

  it.effect("rejects text that is not XML", () =>
    Effect.gen(function*() {
      const error = yield* failure("this is not xml <<<")
      expect(error._tag).toBe("XmlError")
      expect(error.message).toContain("not well-formed")
    }))

  it.effect("rejects another root element", () =>
    Effect.gen(function*() {
      expect((yield* failure("<Order/>")).message).toContain("not a UBL Invoice")
      expect((yield* failure('<Invoice xmlns="urn:other"/>')).message).toContain("not a UBL Invoice")
    }))

  it.effect("names what is missing or wrong", () =>
    Effect.gen(function*() {
      const info = yield* simple({ lines: [{ name: "x", quantity: 1, unitPrice: 10 }] })
      const xml = Invoice.toXml(info)
      expect((yield* failure(xml.replace('name="0200000"', 'name="9900000"'))).message).toContain("NNPNESB")
      expect((yield* failure(xml.replace(">388<", ">999<"))).message).toContain("unsupported InvoiceTypeCode 999")
      expect((yield* failure(xml.replace("<cbc:PayableAmount currencyID=\"SAR\">11.50", "<cbc:PayableAmount currencyID=\"SAR\">abc"))).message).toContain("PayableAmount is not a number")
      expect((yield* failure(xml.replace(/<cac:InvoiceLine>[\s\S]*<\/cac:InvoiceLine>/, ""))).message).toContain("no lines")
      expect((yield* failure(xml.replace(/<cac:LegalMonetaryTotal>[\s\S]*<\/cac:LegalMonetaryTotal>/, ""))).message).toContain("LegalMonetaryTotal")
    }))
})

describe("toXml", () => {
  it.effect("is unsigned: no extensions, signature or QR, and ICV and PIH only when set", () =>
    Effect.gen(function*() {
      const info = yield* simple({ lines: [{ name: "x", quantity: 1, unitPrice: 10 }] })
      const plain = Invoice.toXml(info)
      for (const absent of ["UBLExtensions", "cac:Signature", "<cbc:ID>QR</cbc:ID>", "ICV", "PIH"]) expect(plain).not.toContain(absent)
      const chained = Invoice.toXml(new Invoice.Info({ ...info, icv: 7, pih: PIH_SEED }))
      expect(chained).toContain("<cbc:ID>ICV</cbc:ID>")
      expect(chained).toContain("<cbc:UUID>7</cbc:UUID>")
      expect(chained.indexOf("ICV")).toBeLessThan(chained.indexOf("PIH"))
      // the signer inserts the QR reference after PIH and the signature before the supplier
      expect(chained.indexOf("PIH")).toBeLessThan(chained.indexOf("AccountingSupplierParty"))
    }))

  it.effect("writes the NNPNESB flags and the document type code", () =>
    Effect.gen(function*() {
      const flags = { thirdParty: true, nominal: false, summary: true } as const
      const info = yield* simple({
        flags,
        buyer: { name: "Acme" },
        supplyPeriod: { start: "2026-11-01", end: "2026-11-30" },
        type: "debit-note",
        original: { number: "INV-0" },
        reason: "Price",
        lines: [{ name: "x", quantity: 1, unitPrice: 10 }]
      })
      expect(Invoice.toXml(info)).toContain('<cbc:InvoiceTypeCode name="0210010">383</cbc:InvoiceTypeCode>')
    }))

  it.effect("escapes markup in names and notes, and parses it back", () =>
    Effect.gen(function*() {
      const name = `Tom & Jerry <"cats"> 'n' mice`
      const info = yield* simple({ notes: ["a < b & c"], lines: [{ name, quantity: 1, unitPrice: 1 }] })
      const xml = Invoice.toXml(info)
      expect(xml).toContain("Tom &amp; Jerry &lt;&quot;cats&quot;&gt;".replace("&quot;", '"').replace("&quot;", '"'))
      const parsed = yield* Invoice.parse(xml)
      expect(parsed.lines[0]?.name).toBe(name)
      expect(parsed.notes).toEqual(["a < b & c"])
    }))

  it.effect("writes an empty supplier party when the seller is not set yet", () =>
    Effect.gen(function*() {
      const info = yield* simple({ lines: [{ name: "x", quantity: 1, unitPrice: 1 }] })
      expect(info.seller).toBeUndefined()
      expect(Invoice.toXml(info)).toContain("<cac:AccountingSupplierParty/>")
      expect(Invoice.toXml(info)).toContain("<cac:AccountingCustomerParty/>")
    }))

  it.effect("writes the SAR VAT total first, then the breakdown, and sets non-SAR amounts in the document currency", () =>
    Effect.gen(function*() {
      const info = yield* standardInvoice({ currency: { code: "USD", rate: "3.75" }, lines: [{ name: "x", quantity: 1, unitPrice: 100 }] })
      const xml = Invoice.toXml(info)
      expect(xml.indexOf('<cbc:TaxAmount currencyID="SAR">56.25</cbc:TaxAmount>')).toBeLessThan(xml.indexOf("<cac:TaxSubtotal>"))
      expect(xml).toContain('<cbc:TaxAmount currencyID="USD">15.00</cbc:TaxAmount>')
      expect(xml).toContain('<cbc:PayableAmount currencyID="USD">115.00</cbc:PayableAmount>')
      expect(xml).toContain("<cbc:TaxCurrencyCode>SAR</cbc:TaxCurrencyCode>")
    }))
})

describe("defaults from Clock and Random", () => {
  const input = { lines: [{ name: "x", quantity: 1, unitPrice: 1 }] } as const

  it.effect("issue date and time are now in Asia/Riyadh (UTC+3), across midnight", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.UTC(2026, 11, 9, 21, 30, 5)) // 00:30:05 on 10 December in Riyadh
      const info = yield* Invoice.simplified({ number: "A", ...input })
      expect([info.issueDate, info.issueTime]).toEqual(["2026-12-10", "00:30:05"])
    }))

  it.effect("only the missing half is defaulted", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.UTC(2026, 11, 9, 10, 0, 0))
      const date = yield* Invoice.simplified({ number: "A", issueDate: "2025-01-02", ...input })
      expect([date.issueDate, date.issueTime]).toEqual(["2025-01-02", "13:00:00"])
      const time = yield* Invoice.simplified({ number: "A", issueTime: "08:00:00", ...input })
      expect([time.issueDate, time.issueTime]).toEqual(["2026-12-09", "08:00:00"])
    }))

  it.effect("uuid is a random v4, repeatable under a seeded Random, and never replaces a given one", () =>
    Effect.gen(function*() {
      const make = Invoice.simplified({ number: "A", ...input }).pipe(Effect.map((info) => info.uuid))
      const a = yield* make.pipe(Random.withSeed("seed-1"))
      const b = yield* make.pipe(Random.withSeed("seed-1"))
      const c = yield* make.pipe(Random.withSeed("seed-2"))
      expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(a).toBe(b)
      expect(a).not.toBe(c)
      expect((yield* Invoice.simplified({ number: "A", uuid: fixed.uuid, ...input })).uuid).toBe(fixed.uuid)
    }))
})
