import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import * as Egs from "../../src/Egs/index.js"
import { INITIAL_PIH } from "../../src/Egs/Record.js"
import { parse as parseCertificate } from "../../src/Crypto/Certificate.js"
import * as Invoice from "../../src/Invoice/index.js"
import { Outbox } from "../../src/Egs/Services.js"
import * as Qr from "../../src/Qr/index.js"
import * as Signature from "../../src/Signature.js"
import { type Call, Control, layer as testLayer } from "../../src/Testing/index.js"
import { tamperedAmount } from "../crypto/samples.js"
import { egsInput, onboarded, simplified, standard, withZatca } from "./helpers.js"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeFileSystem } from "@effect/platform-node"
import * as Stores from "../../src/EgsStore/index.js"

const submissions = (calls: ReadonlyArray<Call>) => calls.filter((c) => c.endpoint === "report" || c.endpoint === "clear")

describe("ZATCA answers", () => {
  it.effect("rejected: InvoiceRejected carries the rule id and is not retryable", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* simplified("INV-1"))
      const failure = yield* egs.submit(signed).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "InvoiceRejected")
      if (failure._tag === "InvoiceRejected") {
        assert.strictEqual(failure.errors[0]?.code, "BR-KSA-17")
        assert.strictEqual(failure.retryable, false)
        assert.strictEqual(failure.status, 400)
      }
      // The invoice stays signed and in the chain.
      assert.strictEqual((yield* egs.status).chain.icv, 1)
    }), { fatoora: ["rejected:BR-KSA-17"] }))

  it.effect("already submitted (409 reporting, 208 clearance) is a success", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const reported = yield* egs.submit(yield* egs.sign(yield* simplified("INV-1")))
      assert.strictEqual(reported.status, "ALREADY_SUBMITTED")
      if (reported.status !== "QUEUED") assert.strictEqual(reported.httpStatus, 409)
      const cleared = yield* egs.submit(yield* egs.sign(yield* standard("INV-2")))
      assert.strictEqual(cleared.status, "ALREADY_SUBMITTED")
      if (cleared.status !== "QUEUED") {
        assert.strictEqual(cleared.httpStatus, 208)
        assert.isDefined(cleared.clearedXml)
      }
    }), { fatoora: ["already-submitted", "already-submitted"] }))

  it.effect("submitting the same signed invoice twice is ALREADY_SUBMITTED the second time", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* simplified("INV-1"))
      assert.strictEqual((yield* egs.submit(signed)).status, "REPORTED")
      assert.strictEqual((yield* egs.submit(signed)).status, "ALREADY_SUBMITTED")
    })))

  it.effect("warnings: accepted with warnings (202) keeps them", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const result = yield* egs.submit(yield* egs.sign(yield* simplified("INV-1")))
      assert.strictEqual(result.status, "ACCEPTED_WITH_WARNINGS")
      if (result.status !== "QUEUED") {
        assert.strictEqual(result.httpStatus, 202)
        assert.strictEqual(result.warnings[0]?.code, "BR-KSA-98")
      }
    }), { fatoora: ["warning:BR-KSA-98"] }))

  it.effect("unauthorized (401) is Unauthorized with a fix", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const failure = yield* egs.submit(yield* egs.sign(yield* simplified("INV-1"))).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "Unauthorized")
    }), { fatoora: ["unauthorized"] }))

  it.effect("unavailable without an Outbox fails with FatooraUnavailable (retryable)", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const failure = yield* egs.submit(yield* egs.sign(yield* simplified("INV-1"))).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "FatooraUnavailable")
      if (failure._tag === "FatooraUnavailable") assert.isTrue(failure.retryable)
    }), { fatoora: ["unavailable"] }))

  it.effect("unavailable with an Outbox queues the simplified invoice; drain reports it later", () =>
    Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* simplified("INV-1"))
      const queued = yield* egs.submit(signed)
      assert.strictEqual(queued.status, "QUEUED")
      if (queued.status === "QUEUED") assert.strictEqual(queued.invoiceUuid, signed.invoice.uuid)
      const outbox = yield* Outbox
      assert.lengthOf(yield* outbox.pending(), 1)
      const drained = yield* outbox.drain({ submit: (item) => egs.report(item) })
      assert.deepStrictEqual(drained, { submitted: 1, failed: 0, rejected: 0, remaining: 0, stoppedEarly: false })
      const calls = yield* (yield* Control).calls
      assert.deepStrictEqual(submissions(calls).map((c) => c.result), ["FatooraUnavailable", "ok"])
    }).pipe(Effect.provide(testLayer({ fatoora: ["unavailable"], outbox: true }))))

  it.effect("a standard invoice is never queued: clearance must succeed before it is handed out", () =>
    Effect.gen(function*() {
      const egs = yield* onboarded()
      const failure = yield* egs.submit(yield* egs.sign(yield* standard("INV-2"))).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "FatooraUnavailable")
      assert.lengthOf(yield* (yield* Outbox).pending(), 0)
    }).pipe(Effect.provide(testLayer({ fatoora: ["unavailable"], outbox: true }))))
})

describe("check runs before ZATCA is called", () => {
  it.effect("a tampered amount fails SIGNATURE, QR and the hash field, and nothing is sent", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* simplified("INV-1"))
      const tampered = new Invoice.Signed({ ...signed, xml: tamperedAmount(signed.xml) })
      const report = yield* egs.check(tampered)
      assert.isFalse(report.valid)
      const codes = report.errors.map((e) => e.code)
      assert.include(codes, "SIGNATURE-INVOICE-DIGEST")
      assert.include(codes, "SIGNATURE-HASH-FIELD")
      const failure = yield* egs.submit(tampered).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "ValidationFailed")
      assert.lengthOf(submissions(yield* (yield* Control).calls), 0)
    })))

  it.effect("a wrong QR is caught", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const a = yield* egs.sign(yield* simplified("INV-1"))
      const b = yield* egs.sign(yield* simplified("INV-2", { lines: [{ name: "Cake", quantity: 1, unitPrice: "50.00" }] }))
      const swapped = new Invoice.Signed({ ...a, xml: a.xml.replace(a.qr, b.qr) })
      const report = yield* egs.check(swapped)
      const codes = report.errors.map((e) => e.code)
      assert.include(codes, "QR-MISMATCH")
      assert.isTrue(codes.some((c) => c.startsWith("QR-TAG-")))
      const failure = yield* egs.submit(swapped).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "ValidationFailed")
      assert.lengthOf(submissions(yield* (yield* Control).calls), 0)
    })))

  it.effect("a wrong PIH is caught (ICV 1 against the initial PIH, later ICVs against previousHash)", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const record = yield* egs.record
      const certificate = yield* parseCertificate(record.production!.binarySecurityToken)
      const info = yield* simplified("INV-1")
      // Properly signed (valid signature and QR) but chained onto the wrong hash.
      const forge = (icv: number, pih: string) =>
        Effect.gen(function*() {
          const chained = new Invoice.Info({ ...info, seller: record.seller, icv, pih })
          const result = yield* Signature.sign({ xml: Invoice.toXml(chained), certificate, key: record.key })
          return new Invoice.Signed({ invoice: chained, xml: result.xml, hash: result.hash, qr: result.qr, egsId: egs.id })
        })
      const wrong = yield* forge(1, "d3JvbmcgaGFzaA==")
      const report = yield* egs.check(wrong)
      assert.deepStrictEqual(report.errors.map((e) => e.code).filter((c) => c.startsWith("PIH") || c.startsWith("ICV")), ["PIH-MISMATCH", "ICV-AHEAD"])
      // Signature and QR themselves are fine.
      assert.deepStrictEqual(report.errors.filter((e) => e.category === "SIGNATURE" || e.category === "QR"), [])
      // A correct chain with ICV 1 passes the PIH check.
      const good = yield* forge(1, INITIAL_PIH)
      assert.notInclude((yield* egs.check(good)).errors.map((e) => e.code), "PIH-MISMATCH")
      // Later ICVs are checked against an explicit previousHash.
      const second = yield* forge(2, "bm90IHRoZSBwcmV2aW91cw==")
      assert.include((yield* egs.check(second, { previousHash: good.hash })).errors.map((e) => e.code), "PIH-MISMATCH")
      assert.notInclude((yield* egs.check(yield* forge(2, good.hash), { previousHash: good.hash })).errors.map((e) => e.code), "PIH-MISMATCH")
      const failure = yield* egs.submit(wrong).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "ValidationFailed")
      assert.lengthOf(submissions(yield* (yield* Control).calls), 0)
    })))

  it.effect("a correctly signed invoice that breaks an EN 16931 rule is blocked before ZATCA (BR-CO-15)", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const record = yield* egs.record
      const certificate = yield* parseCertificate(record.production!.binarySecurityToken)
      const info = yield* simplified("INV-1")
      // Tax inclusive no longer equals tax exclusive + VAT; signature and QR stay valid.
      const broken = new Invoice.Info({ ...info, seller: record.seller, icv: 1, pih: INITIAL_PIH, totals: { ...info.totals, taxInclusive: "999.99" } })
      const result = yield* Signature.sign({ xml: Invoice.toXml(broken), certificate, key: record.key })
      const signed = new Invoice.Signed({ invoice: broken, xml: result.xml, hash: result.hash, qr: result.qr, egsId: egs.id })
      const report = yield* egs.check(signed)
      assert.include(report.errors.map((e) => e.code), "BR-CO-15")
      assert.deepStrictEqual(report.errors.filter((e) => e.category === "SIGNATURE"), [])
      const failure = yield* egs.submit(signed).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "ValidationFailed")
      if (failure._tag === "ValidationFailed") assert.include(failure.report.errors.map((e) => e.code), "BR-CO-15")
      assert.lengthOf(submissions(yield* (yield* Control).calls), 0)
    })))

  it.effect("an invoice signed by another EGS is refused", () =>
    withZatca(Effect.gen(function*() {
      const a = yield* onboarded("a")
      const b = yield* onboarded("b")
      const signed = yield* a.sign(yield* simplified("INV-1"))
      assert.include((yield* b.check(signed)).errors.map((e) => e.code), "EGS-MISMATCH")
      assert.strictEqual((yield* b.submit(signed).pipe(Effect.flip))._tag, "ValidationFailed")
    })))

  it.effect("QR decodes to the invoice (QR is verified against the XML)", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* simplified("INV-1"))
      const tags = yield* Qr.decode(signed.qr)
      assert.strictEqual(tags.vatNumber, "399999999900003")
      assert.strictEqual(tags.total, "32.20")
      assert.strictEqual(tags.hash, signed.hash)
      assert.deepStrictEqual(yield* Qr.verify(signed.qr, signed.xml), [])
    })))
})

describe("environment safety", () => {
  it.effect("an EGS created in sandbox refuses to sign, report or onboard under simulation", () =>
    Effect.gen(function*() {
      const dir = mkdtempSync(join(tmpdir(), "zatca-env-"))
      const store = () => Stores.layerFile({ dir }).pipe(Layer.provide(NodeFileSystem.layer))
      const signed = yield* Effect.gen(function*() {
        const egs = yield* onboarded("egs-1")
        return yield* egs.sign(yield* simplified("INV-1"))
      }).pipe(Effect.provide(testLayer({ store: store(), env: "sandbox" })))
      yield* Effect.gen(function*() {
        const egs = yield* Egs.load("egs-1")
        for (const failure of [
          yield* egs.sign(yield* simplified("INV-2")).pipe(Effect.flip),
          yield* egs.report(signed).pipe(Effect.flip),
          yield* egs.submit(signed).pipe(Effect.flip),
          yield* egs.onboard({ otp: "123345" }).pipe(Effect.flip)
        ]) {
          assert.strictEqual(failure._tag, "EgsNotReady")
          if (failure._tag === "EgsNotReady") {
            assert.match(failure.message, /created in sandbox .* simulation/)
            assert.match(failure.fix, /ZatcaEnv\.Sandbox/)
          }
        }
        // status still works: it only reads.
        assert.strictEqual((yield* egs.status).env, "sandbox")
        assert.lengthOf(submissions(yield* (yield* Control).calls), 0)
      }).pipe(Effect.provide(testLayer({ store: store(), env: "simulation" })))
    }))

  it.effect("Egs.make records the environment of the layer", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* Egs.make(egsInput("egs-1"))
      assert.strictEqual((yield* egs.record).env, "production")
    }), { env: "production" }))
})
