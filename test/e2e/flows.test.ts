import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import * as Invoice from "../../src/Invoice/index.js"
import * as Vat from "../../src/Vat.js"
import { buyer, onboarded, simplified, standard, withZatca } from "./helpers.js"

/** Sign, check locally and submit; the report must be clean and ZATCA must answer. */
const through = (egs: Awaited<ReturnType<typeof onboarded> extends Effect.Effect<infer A, any, any> ? Promise<A> : never>, info: Invoice.Info) =>
  Effect.gen(function*() {
    const signed = yield* egs.sign(info)
    const report = yield* egs.check(signed)
    assert.deepStrictEqual(report.errors, [])
    const result = yield* egs.submit(signed)
    assert.strictEqual(result.status === "QUEUED", false)
    return { signed, result: result as Exclude<typeof result, { readonly status: "QUEUED" }> }
  })

describe("invoice flows", () => {
  it.effect("simplified invoice: sign, report, QR on the receipt", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const { signed, result } = yield* through(egs, yield* simplified("INV-1001", {
        lines: [
          { name: "Latte", quantity: 2, unitPrice: "14.00" },
          { name: "Paracetamol", quantity: 1, unitPrice: "9.50", vat: Vat.zero("VATEX-SA-35") }
        ]
      }))
      assert.strictEqual(result.status, "REPORTED")
      assert.strictEqual(result.httpStatus, 200)
      assert.match(signed.xml, /<cbc:InvoiceTypeCode name="0200000">388</)
      assert.strictEqual(signed.invoice.seller?.vatNumber, "399999999900003")
      assert.isAbove(signed.qr.length, 100)
    })))

  it.effect("standard invoice: sign, clear, the cleared XML and QR come back", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const { signed, result } = yield* through(egs, yield* standard("INV-2001"))
      assert.strictEqual(result.status, "CLEARED")
      assert.strictEqual(result.clearedXml, signed.xml)
      assert.strictEqual(result.clearedQr, signed.qr)
      assert.match(signed.xml, /<cbc:InvoiceTypeCode name="0100000">388</)
    })))

  for (const kind of ["standard", "simplified"] as const) {
    for (const type of ["credit-note", "debit-note"] as const) {
      it.effect(`${type} on a ${kind} invoice`, () =>
        withZatca(Effect.gen(function*() {
          const egs = yield* onboarded()
          const build = kind === "standard" ? standard : simplified
          const original = yield* through(egs, yield* build("INV-100"))
          const note = yield* build(type === "credit-note" ? "CN-42" : "DN-42", {
            type,
            original: original.signed.invoice,
            reason: "Goods returned by customer",
            lines: [{ name: "Latte", quantity: 1, unitPrice: "14.00" }]
          })
          const { signed, result } = yield* through(egs, note)
          assert.strictEqual(result.status, kind === "standard" ? "CLEARED" : "REPORTED")
          assert.match(signed.xml, type === "credit-note" ? />381</ : />383</)
          assert.include(signed.xml, "Goods returned by customer")
          assert.include(signed.xml, "INV-100")
          assert.strictEqual(signed.invoice.icv, 2)
          assert.strictEqual(signed.invoice.pih, original.signed.hash)
        })))
    }
  }

  for (const kind of ["standard", "simplified"] as const) {
    it.effect(`prepayment and final invoice (${kind})`, () =>
      withZatca(Effect.gen(function*() {
        const egs = yield* onboarded()
        const build = kind === "standard" ? standard : simplified
        const advance = yield* through(egs, yield* build("PP-0007", {
          type: "prepayment",
          lines: [{ name: "Advance, order 77", quantity: 1, unitPrice: "1000.00" }]
        }))
        const { signed } = yield* through(egs, yield* build("INV-2077", {
          lines: [{ name: "Order 77", quantity: 1, unitPrice: "4000.00" }],
          prepayments: [{ invoice: advance.signed.invoice, amount: "1000.00" }]
        }))
        assert.strictEqual(signed.invoice.totals.prepaid, "1150.00")
        assert.strictEqual(signed.invoice.totals.payable, "3450.00")
        assert.include(signed.xml, "PP-0007")
      })))
  }

  it.effect("export invoice in a foreign currency, VAT also in SAR", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const { signed, result } = yield* through(egs, yield* standard("EXP-0003", {
        flags: { export: true },
        currency: { code: "USD", rate: "3.75" },
        buyer: {
          name: "Gulf Imports FZE",
          otherId: { scheme: "OTH", value: "AE12345678" },
          address: { street: "Sheikh Zayed Rd", city: "Dubai", postalCode: "12345", country: "AE" }
        },
        lines: [{ name: "Steel pipes", quantity: 40, unitPrice: "120.00", vat: Vat.zero("VATEX-SA-32") }]
      }))
      assert.strictEqual(result.status, "CLEARED")
      assert.match(signed.xml, /currencyID="USD"/)
      assert.match(signed.xml, /<cbc:InvoiceTypeCode name="0100100">/)
      assert.strictEqual(signed.invoice.exchangeRate, "3.75")
    })))

  it.effect("summary, third-party and nominal flags; self-billed standard", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const summary = yield* through(egs, yield* simplified("SUM-2026-11", {
        flags: { summary: true, thirdParty: true },
        buyer: { name: "Walk-in account 88" },
        supplyPeriod: { start: "2026-11-01", end: "2026-11-30" }
      }))
      assert.match(summary.signed.xml, /<cbc:InvoiceTypeCode name="0210010">/)
      const nominal = yield* through(egs, yield* simplified("NOM-1", { flags: { nominal: true } }))
      assert.match(nominal.signed.xml, /<cbc:InvoiceTypeCode name="0201000">/)
      const selfBilled = yield* through(egs, yield* standard("SB-1", { flags: { selfBilled: true } }))
      assert.match(selfBilled.signed.xml, /<cbc:InvoiceTypeCode name="0100001">/)
    })))

  for (const kind of ["standard", "simplified"] as const) {
    it.effect(`every VAT category with line and document allowances and charges (${kind})`, () =>
      withZatca(Effect.gen(function*() {
        const egs = yield* onboarded()
        const build = kind === "standard" ? standard : simplified
        const { signed } = yield* through(egs, yield* build("MIX-1", {
          lines: [
            { name: "Phone", quantity: 1, unitPrice: "2000", discount: { amount: "100", reason: "Promo" } },
            { name: "Medicine", quantity: 3, unitPrice: "9.50", vat: Vat.zero("VATEX-SA-35") },
            { name: "Rent", quantity: 1, unitPrice: "5000", vat: Vat.exempt("VATEX-SA-30") },
            { name: "Fine", quantity: 1, unitPrice: "50", vat: Vat.outOfScope("Government fee") }
          ],
          allowances: [{ amount: "20", reason: "Loyalty", vat: Vat.standard }],
          charges: [{ amount: "15", reasonCode: "CG", reason: "Delivery", vat: Vat.standard }]
        }))
        const categories = signed.invoice.vatBreakdown.map((row) => row.vat.category).sort()
        assert.deepStrictEqual(categories, ["E", "O", "S", "Z"])
      })))
  }

  it.effect("input seller must match the EGS or be absent", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const other = yield* simplified("INV-X", { seller: { ...(yield* egs.record).seller, name: "Someone Else" } })
      const failure = yield* egs.sign(other).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "InvalidInput")
      const same = yield* simplified("INV-Y", { seller: (yield* egs.record).seller })
      assert.strictEqual((yield* egs.sign(same)).invoice.icv, 1)
    })))

  it.effect("report and clear refuse the wrong kind", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const s = yield* egs.sign(yield* simplified("INV-S"))
      const t = yield* egs.sign(yield* standard("INV-T"))
      assert.strictEqual((yield* egs.clear(s).pipe(Effect.flip))._tag, "InvalidInput")
      assert.strictEqual((yield* egs.report(t).pipe(Effect.flip))._tag, "InvalidInput")
    })))

  it.effect("buyer is used as given", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* standard("INV-B", { buyer }))
      assert.include(signed.xml, buyer.vatNumber)
    })))
})
