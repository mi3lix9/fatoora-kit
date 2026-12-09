/** The POS flow: build and preview on the device, rebuild and sign on the server from the same input. */
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Invoice, Qr } from "../../src/invoice.js"
import { onboarded, seller, withZatca } from "../e2e/helpers.js"

const input: Invoice.SimplifiedInput = {
  number: "POS-1",
  lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
  payment: { means: "cash" }
}

describe("POS: preview on the device, sign on the server", () => {
  it.effect("previewQr carries tags 1-5 only, and the server's signed QR agrees", () =>
    withZatca(Effect.gen(function*() {
      // Device.
      const info = yield* Invoice.simplified(input)
      const preview = yield* Qr.decode(yield* Invoice.previewQr(info, seller))
      assert.strictEqual(preview.sellerName, seller.name)
      assert.strictEqual(preview.vatNumber, seller.vatNumber)
      assert.strictEqual(preview.total, "32.20")
      assert.strictEqual(preview.vatTotal, "4.20")
      assert.strictEqual(preview.hash, undefined)
      const body = JSON.parse(JSON.stringify({ ...input, uuid: info.uuid, issueDate: info.issueDate, issueTime: info.issueTime }))

      // Server: rebuilds (so the totals are its own), signs.
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* Invoice.simplified(body))
      const final = yield* Qr.decode(signed.qr)
      assert.deepStrictEqual(
        [final.sellerName, final.vatNumber, final.timestamp, final.total, final.vatTotal],
        [preview.sellerName, preview.vatNumber, preview.timestamp, preview.total, preview.vatTotal]
      )
      assert.isDefined(final.hash)
      assert.strictEqual(signed.invoice.uuid, info.uuid)
    })))

  it.effect("previewQr fails with InvalidInput for a bad seller, instead of throwing", () =>
    Effect.gen(function*() {
      const info = yield* Invoice.simplified(input)
      const error = yield* Invoice.previewQr(info, { name: "A" } as unknown as Invoice.Seller).pipe(Effect.flip)
      assert.strictEqual(error._tag, "InvalidInput")
    }))
})
