import { p256 } from "@noble/curves/nist.js"
import { secp256k1 } from "@noble/curves/secp256k1.js"
import { it } from "@effect/vitest"
import { Effect } from "effect"
import { expect } from "vitest"
import * as Certificate from "../../src/Crypto/Certificate.js"
import { bitString, explicit, integer, octetString, oid, sequence, toPem } from "../../src/Crypto/Der.js"
import * as Keys from "../../src/Crypto/Keys.js"
import { layerLocal } from "../../src/Crypto/LocalSigner.js"
import { CryptoError } from "../../src/Errors.js"
import { Signer } from "../../src/Signer.js"
import { SDK_CERT, SDK_KEY } from "./samples.js"

// Expected values come from `openssl x509 -noout -serial -issuer -subject -dates` on the SDK test certificate.
it.effect("Certificate.parse reads the SDK test certificate", () =>
  Effect.gen(function*() {
    const cert = yield* Certificate.parse(SDK_CERT())
    expect(cert.serialNumber).toBe("379112742831380471835263969587287663520528387")
    expect(cert.issuer).toBe("CN=PRZEINVOICESCA4-CA, DC=extgazt, DC=gov, DC=local")
    expect(cert.subject).toBe("CN=TST-886431145-399999999900003, OU=Riyadh Branch, O=Maximum Speed Tech Supply LTD, C=SA")
    expect(cert.notBefore).toBe("2024-01-11T09:19:30Z")
    expect(cert.notAfter).toBe("2029-01-09T09:19:30Z")
    expect(cert.publicKey).toHaveLength(65)
    expect(cert.publicKeyDer).toHaveLength(88)
    expect(cert.signature[0]).toBe(0x30)
    // the same digest the SDK writes in xades:CertDigest
    expect(cert.digest).toBe("ZDMwMmI0MTE1NzVjOTU2NTk4YzVlODhhYmI0ODU2NDUyNTU2YTVhYjhhMDFmN2FjYjk1YTA2OWQ0NjY2MjQ4NQ==")
  }))

it.effect("Certificate.parse accepts PEM, bare base64 DER and a binarySecurityToken alike", () =>
  Effect.gen(function*() {
    const body = SDK_CERT().replace(/\s+/g, "")
    const pem = `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`
    const token = Buffer.from(body).toString("base64")
    const [a, b, c] = yield* Effect.all([Certificate.parse(pem), Certificate.parse(body), Certificate.parse(token)])
    expect(a.base64).toBe(body)
    expect(b.der).toEqual(a.der)
    expect(c.der).toEqual(a.der)
  }))

it.effect("Certificate.parse rejects garbage with CryptoError", () =>
  Effect.gen(function*() {
    expect(yield* Effect.flip(Certificate.parse("not a certificate"))).toBeInstanceOf(CryptoError)
  }))

it.effect("the SDK private key (SEC1, no PEM markers) belongs to the SDK certificate", () =>
  Effect.gen(function*() {
    const scalar = yield* Keys.parsePem(SDK_KEY())
    const cert = yield* Certificate.parse(SDK_CERT())
    expect(Keys.publicKey(scalar)).toEqual(cert.publicKey)
    expect(Keys.spki(cert.publicKey)).toEqual(cert.publicKeyDer)
  }))

it.effect("Keys reads SEC1 and PKCS#8 PEM, writes SEC1, and refuses other curves", () =>
  Effect.gen(function*() {
    const { privateKey, publicKey } = Keys.generate()
    const sec1 = Keys.toSec1Pem(privateKey)
    expect(sec1.startsWith("-----BEGIN EC PRIVATE KEY-----")).toBe(true)
    expect(yield* Keys.parsePem(sec1)).toEqual(privateKey)
    const inner = sequence(integer(1n), octetString(privateKey), explicit(0, oid("1.3.132.0.10")), explicit(1, bitString(publicKey)))
    const pkcs8 = toPem("PRIVATE KEY", sequence(integer(0n), sequence(oid("1.2.840.10045.2.1"), oid("1.3.132.0.10")), octetString(inner)))
    expect(yield* Keys.parsePem(pkcs8)).toEqual(privateKey)
    const p384 = toPem("EC PRIVATE KEY", sequence(integer(1n), octetString(privateKey), explicit(0, oid("1.3.132.0.34"))))
    expect((yield* Effect.flip(Keys.parsePem(p384))).message).toContain("neither secp256k1 nor P-256")
  }))

it.effect("Signer.layerLocal generates Local keys and signs ECDSA over SHA-256(message) in DER", () =>
  Effect.gen(function*() {
    const signer = yield* Signer
    const { key, publicKey } = yield* signer.generate("egs-1")
    expect(key._tag).toBe("Local")
    expect(publicKey).toHaveLength(65)
    expect(yield* signer.publicKey(key)).toEqual(publicKey)
    const message = new TextEncoder().encode("hello")
    const signature = yield* signer.sign(key, message)
    expect(signature[0]).toBe(0x30)
    expect(secp256k1.verify(signature, message, publicKey, { format: "der", prehash: true })).toBe(true)
  }).pipe(Effect.provide(layerLocal)))

it.effect("a Ref key fails with a CryptoError that says a custom Signer is needed", () =>
  Effect.gen(function*() {
    const signer = yield* Signer
    const error = yield* Effect.flip(signer.sign({ _tag: "Ref", ref: "kms://key-1" }, new Uint8Array([1])))
    expect(error).toBeInstanceOf(CryptoError)
    expect(error.message).toContain("custom Signer")
  }).pipe(Effect.provide(layerLocal)))

it.effect("Keys reads a P-256 SEC1 and PKCS#8 key and LocalSigner signs with it", () =>
  Effect.gen(function*() {
    const privateKey = p256.utils.randomSecretKey()
    const point = p256.getPublicKey(privateKey, false)
    const sec1 = Keys.toSec1Pem(privateKey, "p256")
    expect(yield* Keys.parseKey(sec1)).toEqual({ privateKey, curve: "p256" })
    const inner = sequence(integer(1n), octetString(privateKey), explicit(1, bitString(point)))
    const pkcs8 = toPem("PRIVATE KEY", sequence(integer(0n), sequence(oid("1.2.840.10045.2.1"), oid("1.2.840.10045.3.1.7")), octetString(inner)))
    expect(yield* Keys.parseKey(pkcs8)).toEqual({ privateKey, curve: "p256" })
    const ref = Keys.localRef(privateKey, "p256")
    const signer = yield* Signer
    expect(yield* signer.publicKey(ref)).toEqual(point)
    const signature = yield* signer.sign(ref, Uint8Array.of(1, 2, 3))
    expect(p256.verify(signature, Uint8Array.of(1, 2, 3), point, { format: "der", prehash: true })).toBe(true)
  }).pipe(Effect.provide(layerLocal)))
