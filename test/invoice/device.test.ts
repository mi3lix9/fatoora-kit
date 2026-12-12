/** A device that holds its own key, certificate and chain signs offline; the result passes the pre-submit checks (XSD, KSA rules, QR, signature, hash chain). */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { Device, Invoice, Qr } from "../../src/device.js"
import { INITIAL_PIH } from "../../src/Egs/Record.js"
import { carriedStage, qrStage, signatureStage } from "../../src/Egs/Checks.js"
import { validate } from "../../src/Egs/Validate.js"
import { onboarded, seller, withZatca } from "../e2e/helpers.js"

describe("Device.sign", () => {
  it.effect("signs two chained invoices that pass the pre-submit checks, QR tags 1-9", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const record = yield* egs.record
      const key = record.key._tag === "Local" ? Redacted.value(record.key.privateKeyPem) : ""
      const certificate = record.production!.binarySecurityToken
      const build = (number: string) =>
        Invoice.simplified({ number, lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }], payment: { means: "cash" } })

      const first = yield* Device.sign(yield* build("D-1"), { privateKey: key, certificate, counter: 1, previousHash: INITIAL_PIH, seller })
      const second = yield* Device.sign(yield* build("D-2"), { privateKey: key, certificate, counter: 2, previousHash: first.hash, seller })

      const tags = yield* Qr.decode(first.qr)
      assert.isDefined(tags.hash)
      assert.isDefined(tags.signature)
      assert.isDefined(tags.publicKey)
      assert.isDefined(tags.certificateSignature)
      assert.strictEqual(second.invoice.icv, 2)
      assert.strictEqual(second.invoice.pih, first.hash)

      const check = (signed: Device.Signed, previousHash: string) =>
        validate(signed.xml, { extraStages: [qrStage, signatureStage, carriedStage(signed)], previousHash })
      assert.deepStrictEqual((yield* check(first, INITIAL_PIH)).errors, [])
      assert.deepStrictEqual((yield* check(second, first.hash)).errors, [])
      assert.isAbove((yield* check(second, INITIAL_PIH)).errors.length, 0)
    })))
})
