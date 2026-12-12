/** A device that holds its own key, certificate and chain signs offline; the result passes the pre-submit checks (XSD, KSA rules, QR, signature, hash chain). */
import { assert, describe, it } from "@effect/vitest"
import { p256 } from "@noble/curves/nist.js"
import { Effect, Redacted } from "effect"
import * as Certificate from "../../src/Crypto/Certificate.js"
import { readChildren, readTlv, toBase64 } from "../../src/Crypto/Der.js"
import * as Keys from "../../src/Crypto/Keys.js"
import { issueCertificate, serialFrom } from "../../src/Testing/Ca.js"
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

  const signer = Effect.gen(function*() {
    const egs = yield* onboarded()
    const record = yield* egs.record
    return {
      privateKey: record.key._tag === "Local" ? Redacted.value(record.key.privateKeyPem) : "",
      certificate: record.production!.binarySecurityToken
    }
  })
  const checks = (signed: Device.Signed) =>
    validate(signed.xml, { extraStages: [qrStage, signatureStage, carriedStage(signed)], previousHash: INITIAL_PIH })
  const warningCodes = (signed: Device.Signed) =>
    Effect.map(checks(signed), (report) => report.warnings.map((w) => w.code).filter((code) => code !== "BR-KSA-98").sort())
  const meansCodes = (xml: string) => [...xml.matchAll(/<cbc:PaymentMeansCode>(\w+)<\/cbc:PaymentMeansCode>/g)].map((m) => m[1])

  it.effect("a split tender writes one PaymentMeans per distinct tender, in order, and passes the pre-submit checks", () =>
    withZatca(Effect.gen(function*() {
      const keys = yield* signer
      const lines: Invoice.Input["lines"] = [{ name: "Latte", quantity: 2, unitPrice: "14.00" }]
      const split = yield* Device.sign(yield* Invoice.simplified({ number: "S-1", lines, payments: [{ means: "cash" }, { means: "card" }, { means: "cash" }] }), { ...keys, counter: 1, previousHash: INITIAL_PIH, seller })
      assert.deepStrictEqual(meansCodes(split.xml), ["10", "48"])
      assert.deepStrictEqual((yield* checks(split)).errors, [])
      assert.deepStrictEqual(yield* warningCodes(split), [])

      const byCode = yield* Invoice.simplified({ number: "S-2", lines, payments: [{ means: "10" }, { means: "48" }, { means: "1" }] })
      assert.deepStrictEqual(byCode.payments.map((p) => p.means), ["cash", "card", "other"])
      const parsed = yield* Invoice.parse(split.xml)
      assert.deepStrictEqual(parsed.payments.map((p) => p.means), ["cash", "card"])

      const note = yield* Invoice.simplified({ number: "C-1", type: "credit-note", original: { number: "S-1" }, reason: "Returned", lines, payments: [{ means: "cash" }, { means: "card" }] })
      const signedNote = yield* Device.sign(note, { ...keys, counter: 1, previousHash: INITIAL_PIH, seller })
      assert.deepStrictEqual(meansCodes(signedNote.xml), ["10", "48"])
      assert.strictEqual(signedNote.xml.match(/<cbc:InstructionNote>Returned<\/cbc:InstructionNote>/g)?.length, 2)
      assert.deepStrictEqual((yield* checks(signedNote)).errors, [])
    })))

  it.effect("a partial seller address signs; ZATCA's BR-KSA-09/37/66 are the only findings, as warnings", () =>
    withZatca(Effect.gen(function*() {
      const keys = yield* signer
      const lines: Invoice.Input["lines"] = [{ name: "Latte", quantity: 1, unitPrice: "14.00" }]
      const options = { ...keys, counter: 1, previousHash: INITIAL_PIH }
      const partial = { name: seller.name, vatNumber: seller.vatNumber, crn: "1010010000", address: { city: "Riyadh" } }
      const signed = yield* Device.sign(yield* Invoice.simplified({ number: "P-1", lines, seller: partial }), options)
      assert.deepStrictEqual((yield* checks(signed)).errors, [])
      assert.deepStrictEqual(yield* warningCodes(signed), ["BR-KSA-09", "BR-KSA-37", "BR-KSA-66"])

      // The VAT number as the CRN (what the old Jaicome code sends) is expressible; ZATCA only warns (F-08, F-13).
      const vatAsCrn = yield* Device.sign(yield* Invoice.simplified({ number: "P-2", lines, seller: { ...partial, crn: seller.vatNumber } }), { ...options, counter: 1 })
      assert.include(vatAsCrn.xml, `<cbc:ID schemeID="CRN">${seller.vatNumber}</cbc:ID>`)
      assert.deepStrictEqual((yield* checks(vatAsCrn)).errors, [])
    })))

  it.effect("invalid input fails with a typed InvalidInput, not a defect", () =>
    withZatca(Effect.gen(function*() {
      const keys = yield* signer
      const info = yield* Invoice.simplified({ number: "X-1", lines: [{ name: "Latte", quantity: 1, unitPrice: "14.00" }] })
      const options = { ...keys, counter: 1, previousHash: INITIAL_PIH, seller }
      const badSeller = yield* Effect.flip(Device.sign(info, { ...options, seller: { ...seller, vatNumber: "123" } }))
      assert.strictEqual(badSeller._tag, "InvalidInput")
      if (badSeller._tag === "InvalidInput") assert.deepStrictEqual(badSeller.issues[0]?.path, ["seller", "vatNumber"])
      const badInvoice = yield* Effect.flip(Device.sign({ ...info, uuid: 5 } as unknown as typeof info, options))
      assert.strictEqual(badInvoice._tag, "InvalidInput")
    })))
})

describe("Device.sign with a P-256 key and certificate", () => {
  it.effect("signs and passes every pre-submit check; the signature verifies on P-256", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const record = yield* egs.record
      const issued = yield* Certificate.parse(record.production!.binarySecurityToken)
      const subject = readChildren(readChildren(readTlv(issued.der).tlv.value)[0]!.value)[5]!.raw
      const privateKey = p256.utils.randomSecretKey()
      const point = p256.getPublicKey(privateKey, false)
      const der = issueCertificate({ publicKey: point, subject, serial: serialFrom("p256"), notBefore: Date.now() - 86_400_000, notAfter: Date.now() + 86_400_000, curve: "p256" })
      const certificate = toBase64(der)
      assert.strictEqual((yield* Certificate.parse(certificate)).curve, "p256")

      const pem = Keys.toSec1Pem(privateKey, "p256")
      assert.deepStrictEqual(yield* Keys.parseKey(pem), { privateKey, curve: "p256" })
      const invoice = yield* Invoice.simplified({ number: "P256-1", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }], payment: { means: "cash" } })
      const signed = yield* Device.sign(invoice, { privateKey: pem, certificate, counter: 1, previousHash: INITIAL_PIH, seller })
      const report = yield* validate(signed.xml, { extraStages: [qrStage, signatureStage, carriedStage(signed)], previousHash: INITIAL_PIH })
      assert.deepStrictEqual(report.errors, [])

      const tampered = signed.xml.replace(/(<ds:SignatureValue>)(.)/, (_, open, c) => `${open}${c === "M" ? "N" : "M"}`)
      assert.isAbove((yield* validate(tampered, { extraStages: [signatureStage], previousHash: INITIAL_PIH })).errors.length, 0)
    })))
})
