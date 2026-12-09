/**
 * The parsers walk bytes and XML with code that throws on malformed input. Proves the public entry
 * points (`Invoice.parse`, `Keys.parsePem`, `Certificate.parse`, `Qr.decode`) never let that escape:
 * whatever they are fed, they fail with the typed error (`XmlError` / `CryptoError`) and never die.
 */
import { it } from "@effect/vitest"
import { Effect } from "effect"
import { expect } from "vitest"
import * as Certificate from "../../src/Crypto/Certificate.js"
import * as Keys from "../../src/Crypto/Keys.js"
import { parse as parseInvoice } from "../../src/Invoice/Parse.js"
import * as Qr from "../../src/Qr/index.js"
import { SDK_CERT, SDK_KEY, readSample } from "./samples.js"

/** Run to an exit: a defect (a raw throw) is a failed assertion here, a typed failure is returned. */
const typedFailure = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function*() {
    const exit = yield* Effect.exit(effect)
    if (exit._tag === "Success") return undefined
    expect(exit.cause.reasons.map((r) => r._tag), "must be a typed failure, not a defect").toEqual(["Fail"])
    const failure = exit.cause.reasons[0]
    return failure?._tag === "Fail" ? failure.error._tag : undefined
  })

const pemBody = (pem: string) => pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")
const wrap = (label: string, base64: string) => `-----BEGIN ${label}-----\n${base64.match(/.{1,64}/g)?.join("\n") ?? ""}\n-----END ${label}-----\n`

/** Deterministic pseudo-random byte flips so a failure reproduces. */
const mutations = (text: string, count: number) => {
  let seed = 12345
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff)
  return Array.from({ length: count }, () => {
    const at = next() % text.length
    return text.slice(0, at) + String.fromCharCode(33 + (next() % 90)) + text.slice(at + 1)
  })
}

const garbage = ["", " ", "\n", "not xml at all", "<", "<a>", "<a></b>", "\u0000\u0001\u0002", "-----BEGIN CERTIFICATE-----", "AAAA", "////", "MIIB", "0".repeat(300)]

it.effect("Invoice.parse fails with XmlError on garbage, truncations and edits of a real invoice", () =>
  Effect.gen(function*() {
    const xml = readSample("Simplified/Invoice/Simplified_Invoice.xml")
    const inputs = [
      ...garbage,
      "<Invoice/>",
      '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"/>',
      "<html><body>hi</body></html>",
      ...Array.from({ length: 40 }, (_, i) => xml.slice(0, Math.floor((xml.length * (i + 1)) / 41))),
      ...mutations(xml, 60)
    ]
    for (const input of inputs) {
      const tag = yield* typedFailure(parseInvoice(input))
      if (tag !== undefined) expect(tag).toBe("XmlError")
    }
    expect(yield* typedFailure(parseInvoice("<Invoice/>"))).toBe("XmlError")
    expect(yield* typedFailure(parseInvoice(""))).toBe("XmlError")
  }))

it.effect("Keys.parsePem fails with CryptoError on garbage, truncated and corrupted keys", () =>
  Effect.gen(function*() {
    const pem = SDK_KEY()
    const body = pemBody(pem)
    const inputs = [
      ...garbage,
      wrap("EC PRIVATE KEY", "AAAA"),
      wrap("EC PRIVATE KEY", Buffer.from("not der").toString("base64")),
      wrap("PRIVATE KEY", Buffer.from([0x30, 0x03, 0x02, 0x01, 0x00]).toString("base64")),
      wrap("RSA PRIVATE KEY", body),
      ...Array.from({ length: 30 }, (_, i) => wrap("EC PRIVATE KEY", body.slice(0, Math.floor((body.length * (i + 1)) / 31)))),
      ...mutations(pem, 60)
    ]
    for (const input of inputs) {
      const tag = yield* typedFailure(Keys.parsePem(input))
      if (tag !== undefined) expect(tag).toBe("CryptoError")
    }
    expect(yield* typedFailure(Keys.parsePem(""))).toBe("CryptoError")
    expect(yield* typedFailure(Keys.parsePem(wrap("RSA PRIVATE KEY", body)))).toBe("CryptoError")
  }))

it.effect("Certificate.parse fails with CryptoError on garbage, truncated and corrupted certificates", () =>
  Effect.gen(function*() {
    const pem = SDK_CERT()
    const body = pemBody(pem)
    const inputs = [
      ...garbage,
      wrap("CERTIFICATE", "AAAA"),
      wrap("CERTIFICATE", Buffer.from([0x30, 0x03, 0x02, 0x01, 0x00]).toString("base64")),
      ...Array.from({ length: 40 }, (_, i) => wrap("CERTIFICATE", body.slice(0, Math.floor((body.length * (i + 1)) / 41)))),
      ...mutations(body, 80)
    ]
    for (const input of inputs) {
      const tag = yield* typedFailure(Certificate.parse(input))
      if (tag !== undefined) expect(tag).toBe("CryptoError")
    }
    expect(yield* typedFailure(Certificate.parse(""))).toBe("CryptoError")
    expect(yield* typedFailure(Certificate.parse(wrap("CERTIFICATE", "AAAA")))).toBe("CryptoError")
  }))

it.effect("Qr.decode fails with XmlError on garbage payloads", () =>
  Effect.gen(function*() {
    const xml = readSample("Simplified/Invoice/Simplified_Invoice.xml")
    const real = (yield* Qr.fromSignedXml(xml).pipe(Effect.map(Qr.encode)))
    for (const input of [...garbage, ...Array.from({ length: 30 }, (_, i) => real.slice(0, Math.floor((real.length * (i + 1)) / 31))), ...mutations(real, 60)]) {
      const tag = yield* typedFailure(Qr.decode(input))
      if (tag !== undefined) expect(tag).toBe("XmlError")
    }
    expect(yield* typedFailure(Qr.decode("AAAA"))).toBe("XmlError")
  }))
