import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import * as Pdf from "../../src/Pdf/index.js"
import * as Invoice from "../../src/Invoice/index.js"
import * as Qr from "../../src/Qr/index.js"
import * as Xml from "../../src/Xml/index.js"
import { layer as testLayer } from "../../src/Testing/index.js"
import { onboarded, simplified, standard, withZatca } from "./helpers.js"

describe("exports", () => {
  it.effect("XML (signed, parseable back), QR base64 + PNG + SVG", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* simplified("INV-1"))
      assert.match(signed.xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/)
      yield* Xml.parse(signed.xml)
      const parsed = yield* Invoice.parse(signed.xml)
      assert.strictEqual(parsed.number, "INV-1")
      assert.strictEqual(parsed.icv, 1)
      assert.match(signed.qr, /^[A-Za-z0-9+/]+=*$/)
      const png = Qr.png(signed.qr)
      assert.deepStrictEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      assert.match(Qr.svg(signed.qr), /^<svg[\s>]/)
    })))

  it.effect("PDF/A-3 of a simplified invoice embeds the signed XML", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* simplified("INV-1"))
      const pdf = yield* Pdf.make(signed)
      assert.strictEqual(new TextDecoder().decode(pdf.subarray(0, 5)), "%PDF-")
      assert.strictEqual(yield* Pdf.extract(pdf), signed.xml)
      assert.isTrue((yield* Pdf.verify(pdf)).ok)
      const receipt = yield* Pdf.receipt(signed, { width: "80mm" })
      assert.strictEqual(yield* Pdf.extract(receipt), signed.xml)
    })))

  it.effect("PDF/A-3 of a cleared standard invoice embeds the cleared XML", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* standard("INV-2"))
      const submitted = yield* egs.clear(signed)
      assert.strictEqual(submitted.status, "CLEARED")
      const pdf = yield* Pdf.make({ signed, submitted })
      assert.strictEqual(yield* Pdf.extract(pdf), submitted.clearedXml)
      // Without the clearance answer a standard invoice cannot be turned into a PDF.
      const refused = yield* Pdf.make(signed).pipe(Effect.flip)
      assert.strictEqual(refused.reason, "NotSigned")
    })))
})

describe("ZatcaTest determinism", () => {
  const run = Effect.gen(function*() {
    const egs = yield* onboarded()
    const info = yield* simplified("INV-1")
    return (yield* egs.sign(info)).xml
  })

  it.effect("two fresh runs produce byte-identical signed XML", () =>
    Effect.gen(function*() {
      const a = yield* run.pipe(Effect.provide(testLayer()))
      const b = yield* run.pipe(Effect.provide(testLayer()))
      assert.strictEqual(a, b)
    }))

  it.effect("the seed changes the UUIDs, the clock changes the time", () =>
    Effect.gen(function*() {
      const a = yield* run.pipe(Effect.provide(testLayer({ seed: "other" })))
      const b = yield* run.pipe(Effect.provide(testLayer()))
      assert.notStrictEqual(a, b)
      const c = yield* run.pipe(Effect.provide(testLayer({ now: "2027-02-03T10:20:30Z" })))
      assert.include(c, "<cbc:IssueDate>2027-02-03</cbc:IssueDate>")
      assert.include(c, "<cbc:IssueTime>13:20:30</cbc:IssueTime>")
    }))
})
