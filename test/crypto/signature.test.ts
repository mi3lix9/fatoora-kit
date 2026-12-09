import { createHash } from "node:crypto"
import { it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { expect } from "vitest"
import * as Certificate from "../../src/Crypto/Certificate.js"
import { layerLocal } from "../../src/Crypto/LocalSigner.js"
import * as Hash from "../../src/Hash.js"
import * as Qr from "../../src/Qr/index.js"
import * as Signature from "../../src/Signature.js"
import { SDK_CERT, SDK_KEY, SIGNING_TIME, readGolden, readSample, sampleFiles, tamperedAmount } from "./samples.js"

interface ValidateGolden {
  readonly samples: Record<string, { readonly sha256: string; readonly stages: Record<string, string> }>
}
const validated = readGolden<ValidateGolden>("validate-ours.json")
const hashes = readGolden<Record<string, string>>("hashes.json")

const key = { _tag: "Local" as const, privateKeyPem: Redacted.make(SDK_KEY()) }
const signSample = (xml: string) =>
  Effect.gen(function*() {
    const certificate = yield* Certificate.parse(SDK_CERT())
    return yield* Signature.sign({ xml, certificate, key, signingTime: SIGNING_TIME })
  }).pipe(Effect.provide(layerLocal))

for (const rel of sampleFiles()) {
  // Proves: signing is deterministic and produces exactly the bytes the SDK validator accepted
  // (`validate-ours.json`: simplified = XSD, EN, KSA, QR, SIGNATURE, PIH passed; standard = SDK skips QR and SIGNATURE).
  it.effect(`Signature.sign output is the file the SDK validated, and verifies: ${rel}`, () =>
    Effect.gen(function*() {
      const signed = yield* signSample(readSample(rel))
      expect(createHash("sha256").update(signed.xml).digest("hex")).toBe(validated.samples[rel]!.sha256)
      expect(signed.hash).toBe(hashes[rel])
      expect(yield* Signature.verify(signed.xml)).toEqual([])
      expect(yield* Qr.verify(signed.qr, signed.xml)).toEqual([])
      expect(validated.samples[rel]!.stages.GLOBAL).toBe("PASSED")
      expect(yield* Hash.invoice(signed.xml)).toBe(signed.hash)
    }))

  // Proves: our verifier agrees with the SDK on signatures the SDK itself produced.
  it.effect(`Signature.verify accepts the SDK's own signature: ${rel}`, () =>
    Effect.gen(function*() {
      expect(yield* Signature.verify(readSample(rel))).toEqual([])
    }))
}

it.effect("SDK validation covered the simplified samples through every stage", () =>
  Effect.sync(() => {
    const simplified = Object.entries(validated.samples).filter(([rel]) => rel.startsWith("Simplified/"))
    expect(simplified).toHaveLength(5)
    for (const [, v] of simplified) {
      expect(v.stages).toEqual({ XSD: "PASSED", EN: "PASSED", KSA: "PASSED", QR: "PASSED", SIGNATURE: "PASSED", PIH: "PASSED", GLOBAL: "PASSED" })
    }
  }))

it.effect("signing an already signed invoice replaces the old signature and keeps the hash", () =>
  Effect.gen(function*() {
    const xml = readSample("Simplified/Invoice/Simplified_Invoice.xml")
    const once = yield* signSample(xml)
    const twice = yield* signSample(once.xml)
    expect(twice.xml).toBe(once.xml)
    expect(twice.xml.match(/<ext:UBLExtensions>/g)).toHaveLength(1)
  }))

const signedSimplified = signSample(readSample("Simplified/Invoice/Simplified_Invoice.xml"))

// Proves: any change after signing is reported, with the right category and a specific code.
it.effect("changing one digit of the invoice total fails the invoice digest (the SDK fails SIGNATURE and QR too)", () =>
  Effect.gen(function*() {
    const signed = yield* signedSimplified
    const issues = yield* Signature.verify(tamperedAmount(signed.xml))
    // The ECDSA value signs the invoice hash, so like the SDK we report it next to the digest.
    expect(issues.map((i) => i.code)).toEqual(["invoiceSignedDataDigestValue", "signatureValue"])
    expect(issues[0]?.category).toBe("SIGNATURE")
    expect(issues[0]?.severity).toBe("error")
    const qrIssues = yield* Qr.verify(signed.qr, tamperedAmount(signed.xml))
    expect(qrIssues.map((i) => i.code)).toEqual(["hashedXml"])
    const sdk = readGolden<{ stages: Record<string, string> }>("validate-tampered.json").stages
    expect(sdk.SIGNATURE).toBe("FAILED")
    expect(sdk.QR).toBe("FAILED")
  }))

it.effect("changing the signature value fails the ECDSA check", () =>
  Effect.gen(function*() {
    const signed = yield* signedSimplified
    const xml = signed.xml.replace(/(<ds:SignatureValue>.{10})(.)/, (_m, head: string, c: string) => `${head}${c === "A" ? "B" : "A"}`)
    expect((yield* Signature.verify(xml)).map((i) => i.code)).toEqual(["signatureValue"])
  }))

it.effect("changing the signing time fails the SignedProperties digest", () =>
  Effect.gen(function*() {
    const signed = yield* signedSimplified
    const xml = signed.xml.replace(SIGNING_TIME, "2026-01-01T00:00:01")
    expect((yield* Signature.verify(xml)).map((i) => i.code)).toEqual(["xadesSignedPropertiesDigestValue"])
  }))

it.effect("an unsigned invoice reports a missing signature", () =>
  Effect.gen(function*() {
    const signed = yield* signedSimplified
    const unsigned = signed.xml.replace(/<ext:UBLExtensions>[\s\S]*<\/ext:UBLExtensions>/, "")
    expect((yield* Signature.verify(unsigned)).map((i) => i.code)).toEqual(["SIGNATURE-MISSING"])
  }))
