/** The POS flow: build and preview on the device, send JSON, sign on the server. */
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Invoice, Qr } from "../../src/invoice.js"
import { onboarded, seller, withZatca } from "../e2e/helpers.js"

const build = Invoice.simplified({
  number: "POS-1",
  lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
  payment: { means: "cash" }
})

describe("POS: build on the device, sign on the server", () => {
  it.effect("previewQr carries tags 1-5 only, matching the signed QR", () =>
    withZatca(Effect.gen(function*() {
      const info = yield* build
      const preview = yield* Qr.decode(yield* Invoice.previewQr(info, seller))
      assert.strictEqual(preview.sellerName, seller.name)
      assert.strictEqual(preview.vatNumber, seller.vatNumber)
      assert.strictEqual(preview.total, "32.20")
      assert.strictEqual(preview.vatTotal, "4.20")
      assert.strictEqual(preview.hash, undefined)

      // The server signs the same invoice: tags 1-5 agree, tags 6-9 appear.
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* Invoice.fromJson(JSON.parse(JSON.stringify(Invoice.toJson(info)))))
      const final = yield* Qr.decode(signed.qr)
      assert.deepStrictEqual(
        [final.sellerName, final.vatNumber, final.timestamp, final.total, final.vatTotal],
        [preview.sellerName, preview.vatNumber, preview.timestamp, preview.total, preview.vatTotal]
      )
      assert.isDefined(final.hash)
      assert.strictEqual(signed.invoice.uuid, info.uuid)
    })))

  it.effect("fromJson rejects what is not an invoice", () =>
    Effect.gen(function*() {
      const error = yield* Invoice.fromJson({ kind: "simplified" }).pipe(Effect.flip)
      assert.strictEqual(error._tag, "InvalidInput")
    }))
})
