import { secp256k1 } from "@noble/curves/secp256k1.js"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { InvoiceRejected } from "../../src/Errors.js"
import { Fatoora } from "../../src/Fatoora.js"
import { parse as parseCertificate } from "../../src/Crypto/Certificate.js"
import { readTlv, readChildren } from "../../src/Crypto/Der.js"
import * as Egs from "../../src/Egs/index.js"
import { INITIAL_PIH } from "../../src/Egs/Record.js"
import { caPublicKey, Control } from "../../src/Testing/index.js"
import { egsInput, onboarded, simplified, standard, withZatca } from "./helpers.js"

const count = (calls: ReadonlyArray<{ readonly endpoint: string }>, endpoint: string) => calls.filter((c) => c.endpoint === endpoint).length

describe("onboarding", () => {
  it.effect("walks CSR, compliance CSID, six compliance checks and production CSID without touching the chain", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* Egs.make(egsInput("egs-1"))
      assert.strictEqual((yield* egs.status).stage, "created")
      const status = yield* egs.onboard({ otp: "123345" })
      assert.strictEqual(status.stage, "production")
      assert.deepStrictEqual(status.chain, { icv: 0, hash: INITIAL_PIH })
      assert.deepStrictEqual(status.warnings, [])
      const calls = yield* (yield* Control).calls
      assert.deepStrictEqual(calls.map((c) => c.endpoint), [
        "complianceCsid",
        ...Array(6).fill("complianceInvoice"),
        "productionCsid"
      ])
      // The certificate is a real X.509 signed by the in-memory test CA.
      const record = yield* egs.record
      const certificate = yield* parseCertificate(record.production!.binarySecurityToken)
      assert.strictEqual(certificate.serialNumber, status.certificate!.serial)
      const tbs = readChildren(readTlv(certificate.der).tlv.value)[0]!.raw
      assert.isTrue(secp256k1.verify(certificate.signature, tbs, caPublicKey, { prehash: true, format: "der" }))
      assert.match(certificate.issuer, /CN=TSTZATCA-TestCA/)
    })))

  it.effect("sends only the compliance samples of the declared kinds", () =>
    withZatca(Effect.gen(function*() {
      yield* onboarded("simplified-only", ["simplified"])
      const calls = yield* (yield* Control).calls
      assert.strictEqual(count(calls, "complianceInvoice"), 3)
    })))

  it.effect("resumes after a failed compliance step and keeps the compliance CSID", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* Egs.make(egsInput("egs-1"))
      const failure = yield* egs.onboard({ otp: "123345" }).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "FatooraUnavailable")
      assert.strictEqual((yield* egs.status).stage, "compliance")
      const status = yield* egs.onboard({ otp: "unused-second-time" })
      assert.strictEqual(status.stage, "production")
      const calls = yield* (yield* Control).calls
      assert.strictEqual(count(calls, "complianceCsid"), 1)
      assert.strictEqual(count(calls, "productionCsid"), 1)
      assert.deepStrictEqual(status.chain, { icv: 0, hash: INITIAL_PIH })
    }), { compliance: ["reported", "reported", "unavailable"] }))

  it.effect("surfaces a rejected compliance sample with its issue", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* Egs.make(egsInput("egs-1"))
      const failure = yield* egs.onboard({ otp: "123345" }).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "InvoiceRejected")
      if (failure._tag === "InvoiceRejected") assert.strictEqual(failure.errors[0]?.code, "BR-KSA-17")
      assert.strictEqual((yield* egs.status).stage, "compliance")
    }), { compliance: ["rejected:BR-KSA-17"] }))

  it.effect("a wrong OTP is Unauthorized and leaves the EGS at created", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* Egs.make(egsInput("egs-1"))
      const failure = yield* egs.onboard({ otp: "000000" }).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "Unauthorized")
      assert.strictEqual((yield* egs.status).stage, "created")
      assert.strictEqual((yield* egs.onboard({ otp: "111111" })).stage, "production")
    }), { otp: "111111" }))

  it.effect("onboarding twice does nothing the second time", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const before = (yield* (yield* Control).calls).length
      yield* egs.onboard({ otp: "123345" })
      assert.strictEqual((yield* (yield* Control).calls).length, before)
    })))

  it.effect("cannot sign before onboarding", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* Egs.make(egsInput("egs-1"))
      const failure = yield* egs.sign(yield* simplified("INV-1")).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "EgsNotReady")
    })))

  it.effect("Egs.make rejects a duplicate id and bad input; load, list and remove work", () =>
    withZatca(Effect.gen(function*() {
      yield* Egs.make(egsInput("a"))
      const duplicate = yield* Egs.make(egsInput("a")).pipe(Effect.flip)
      assert.strictEqual(duplicate._tag, "InvalidInput")
      const bad = yield* Egs.make({ ...egsInput("b"), seller: { ...egsInput("b").seller, vatNumber: "123" } }).pipe(Effect.flip)
      assert.strictEqual(bad._tag, "InvalidInput")
      if (bad._tag === "InvalidInput") assert.strictEqual(bad.issues[0]?.code, "BR-KSA-39")
      yield* Egs.make(egsInput("c"))
      assert.deepStrictEqual((yield* Egs.list()).map((h) => h.id), ["a", "c"])
      assert.strictEqual((yield* Egs.list({ vatNumber: "300000000000003" })).length, 0)
      assert.strictEqual((yield* Egs.load("c")).id, "c")
      yield* Egs.remove("c")
      assert.strictEqual((yield* Egs.load("c").pipe(Effect.flip))._tag, "EgsNotFound")
    })))
})

describe("renewal and expiry", () => {
  it.effect("renew replaces the certificate (optionally the key) and signing continues on the same chain", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const first = yield* egs.sign(yield* simplified("INV-1"))
      const before = yield* egs.record
      const status = yield* egs.renew({ otp: "123345", rotateKey: true })
      const after = yield* egs.record
      assert.notStrictEqual(status.certificate!.serial, (yield* parseCertificate(before.production!.binarySecurityToken)).serialNumber)
      assert.strictEqual(before.key._tag, "Local")
      assert.strictEqual(after.key._tag, "Local")
      if (before.key._tag === "Local" && after.key._tag === "Local") {
        assert.notStrictEqual(Redacted.value(after.key.privateKeyPem), Redacted.value(before.key.privateKeyPem))
      }
      const second = yield* egs.sign(yield* simplified("INV-2"))
      assert.strictEqual(second.invoice.icv, 2)
      assert.strictEqual(second.invoice.pih, first.hash)
      assert.strictEqual((yield* egs.submit(second)).status, "REPORTED")
    })))

  it.effect("a failed renewal changes nothing", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const before = yield* egs.record
      const failure = yield* egs.renew({ otp: "wrong" }).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "Unauthorized")
      const after = yield* egs.record
      assert.deepStrictEqual(after.production?.binarySecurityToken, before.production?.binarySecurityToken)
    }), { otp: "123345" }))

  it.effect("status warns within 30 days of expiry; an expired certificate cannot sign", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const control = yield* Control
      const status = yield* egs.status
      assert.deepStrictEqual(status.warnings, [])
      const expiry = Date.parse(status.certificate!.expiresAt)
      yield* control.setTime(expiry - 10 * 24 * 3600 * 1000)
      const soon = yield* egs.status
      assert.lengthOf(soon.warnings, 1)
      assert.match(soon.warnings[0]!, /expires on .* \(in 10 days\)/)
      yield* control.setTime(expiry + 1000)
      const gone = yield* egs.sign(yield* standard("INV-9", { issueDate: "2026-12-09", issueTime: "10:00:00" })).pipe(Effect.flip)
      assert.strictEqual(gone._tag, "EgsNotReady")
      assert.match((yield* egs.status).warnings[0]!, /expired/)
    })))

  describe("a compliance sample ZATCA already holds", () => {
    const message = "Compliance check already completed for SIMPLIFIED."
    /** Every compliance invoice check is answered with a rejection of this status and the "Submitted before" body. */
    const rejectingWith = (status: number) =>
      Effect.gen(function*() {
        const base = yield* Fatoora
        const egs = yield* Egs.make(egsInput("egs-1"))
        const fatoora = Fatoora.of({
          ...base,
          // The fake records the sample, then answers as ZATCA does when it already holds one.
          complianceInvoice: (request) =>
            Effect.flatMap(base.complianceInvoice(request), () =>
              Effect.fail(
                new InvoiceRejected({
                  message,
                  status,
                  errors: [{ code: "Submitted before", category: "SERVER", severity: "error", message }],
                  warnings: [],
                  retryable: false
                })
              ))
        })
        return yield* egs.onboard({ otp: "123345" }).pipe(Effect.provideService(Fatoora, fatoora), Effect.result)
      })

    it.effect("HTTP 406 \"Submitted before\" counts as done: onboarding continues to the production CSID", () =>
      withZatca(Effect.gen(function*() {
        const result = yield* rejectingWith(406)
        assert.strictEqual(result._tag, "Success")
        if (result._tag === "Success") assert.strictEqual(result.success.stage, "production")
      })))

    it.effect("the same words in a 400 are a real rejection and are not swallowed", () =>
      withZatca(Effect.gen(function*() {
        const result = yield* rejectingWith(400)
        assert.strictEqual(result._tag, "Failure")
        if (result._tag === "Failure") {
          assert.strictEqual(result.failure._tag, "InvoiceRejected")
          if (result.failure._tag === "InvoiceRejected") assert.strictEqual(result.failure.status, 400)
        }
      })))
  })
})
