import { it } from "@effect/vitest"
import { Effect } from "effect"
import { expect } from "vitest"
import * as Certificate from "../../src/Crypto/Certificate.js"
import * as Hash from "../../src/Hash.js"
import * as Qr from "../../src/Qr/index.js"
import { parse } from "../../src/Xml/index.js"
import { longSellerInvoice, readGolden, readSample, sampleFiles } from "./samples.js"

const DS = "http://www.w3.org/2000/09/xmldsig#"
const sdkQr = readGolden<Record<string, string>>("qr.json")

/** What the SDK's `-qr` does: copy the invoice fields, hash it, reuse the embedded signature and certificate. */
const qrLikeSdk = (xml: string) =>
  Effect.gen(function*() {
    const doc = yield* parse(xml)
    const cert = yield* Certificate.parse(doc.getElementsByTagNameNS(DS, "X509Certificate").item(0)!.textContent!)
    return Qr.encode({
      ...Qr.invoiceFields(doc),
      hash: yield* Hash.invoice(xml),
      signature: doc.getElementsByTagNameNS(DS, "SignatureValue").item(0)!.textContent!.trim(),
      publicKey: cert.publicKeyDer,
      ...(Qr.isSimplified(doc) ? { certificateSignature: cert.signature } : {})
    })
  })

// Proves: tag content, tag set per invoice kind (1-9 simplified, 1-8 standard) and TLV bytes equal the SDK's.
for (const rel of sampleFiles()) {
  it.effect(`Qr.encode equals the SDK's -qr on ${rel}`, () =>
    Effect.gen(function*() {
      expect(yield* qrLikeSdk(readSample(rel))).toBe(sdkQr[rel])
    }))
}

it.effect("a seller name over 127 bytes uses BER long-form lengths exactly like the SDK", () =>
  Effect.gen(function*() {
    const golden = readGolden<{ qr: string }>("qr-long-seller.json").qr
    const ours = yield* qrLikeSdk(longSellerInvoice())
    expect(ours).toBe(golden)
    // tag 1, then 0x82 0x01 0x38: a 312-byte value
    expect(Buffer.from(ours, "base64").subarray(0, 4).toString("hex")).toBe("01820138")
    const decoded = yield* Qr.decode(golden)
    expect(decoded.sellerName.startsWith("A".repeat(200))).toBe(true)
  }))

it.effect("decode then encode returns the original payload; tag 7 stays base64 text, tags 8-9 stay bytes", () =>
  Effect.gen(function*() {
    const original = sdkQr["Simplified/Invoice/Simplified_Invoice.xml"]!
    const tags = yield* Qr.decode(original)
    expect(Qr.encode(tags)).toBe(original)
    expect(tags.hash).toBe("z5F9qsS6oWyDhehD8u8S0DaxV+2CUiUz9Y+UsR61JgQ=")
    expect(tags.signature).toMatch(/^MEY/)
    expect(tags.publicKey?.length).toBe(88)
    expect(tags.certificateSignature?.length).toBe(71)
  }))

it.effect("Qr.verify accepts the embedded QR of every official sample and flags a wrong tag", () =>
  Effect.gen(function*() {
    for (const rel of sampleFiles()) {
      const xml = readSample(rel)
      const embedded = yield* Qr.fromSignedXml(xml)
      expect(yield* Qr.verify(Qr.encode(embedded), xml)).toEqual([])
    }
    const xml = readSample("Simplified/Invoice/Simplified_Invoice.xml")
    const tags = yield* Qr.fromSignedXml(xml)
    const issues = yield* Qr.verify(Qr.encode({ ...tags, total: "999.99" }), xml)
    expect(issues.map((i) => i.code)).toEqual(["invoiceTotal"])
    expect(issues[0]?.category).toBe("QR")
  }))

it.effect("decode rejects truncated and tag-less payloads", () =>
  Effect.gen(function*() {
    expect((yield* Effect.flip(Qr.decode(Buffer.from([1, 5, 65]).toString("base64")))).message).toContain("Invalid QR")
    expect((yield* Effect.flip(Qr.decode(Buffer.from([1, 1, 65]).toString("base64")))).message).toContain("tag 2 is missing")
  }))

it("png and svg render a QR code", () => {
  const qr = sdkQr["Simplified/Invoice/Simplified_Invoice.xml"]!
  const png = Qr.png(qr, { size: 400 })
  expect(Buffer.from(png.subarray(0, 8)).toString("hex")).toBe("89504e470d0a1a0a")
  const view = new DataView(png.buffer, png.byteOffset)
  expect(view.getUint32(16)).toBe(view.getUint32(20)) // square
  expect(view.getUint32(16)).toBeGreaterThan(200)
  expect(Qr.svg(qr)).toMatch(/^<svg [^>]*viewBox="0 0 \d+ \d+"/)
})

/** Raw TLV bytes from `[tag, ...lengthOctets, ...value]` records. */
const tlv = (...records: Array<Array<number>>): string => Buffer.from(records.flat()).toString("base64")
const text = (tag: number, value: string): Array<number> => {
  const bytes = [...new TextEncoder().encode(value)]
  return [tag, bytes.length, ...bytes]
}
const header = [text(1, "Seller"), text(2, "311497191800003"), text(3, "2024-01-15T10:00:00"), text(4, "115.00"), text(5, "15.00")]
const failure = (base64: string) => Effect.map(Effect.flip(Qr.decode(base64)), (e) => e.message)

it.effect("decode reads 0x81 and 0x82 lengths on tags 1-5", () =>
  Effect.gen(function*() {
    const longName = "S".repeat(150)
    const longVat = "1".repeat(260)
    const qr = yield* Qr.decode(tlv([1, 0x81, 150, ...new TextEncoder().encode(longName)], [2, 0x82, 0x01, 0x04, ...new TextEncoder().encode(longVat)], ...header.slice(2)))
    expect(qr.sellerName).toBe(longName)
    expect(qr.vatNumber).toBe(longVat)
    expect(qr.timestamp).toBe("2024-01-15T10:00:00")
    expect(qr.vatTotal).toBe("15.00")
  }))

for (const size of [127, 128, 129, 130, 200]) {
  it.effect(`decode reads a ${size}-byte seller name written with a one-byte length`, () =>
    Effect.gen(function*() {
      const name = "S".repeat(size)
      const qr = yield* Qr.decode(tlv(text(1, name), ...header.slice(1)))
      expect(qr.sellerName).toBe(name)
      expect(qr.vatNumber).toBe("311497191800003")
      expect(qr.total).toBe("115.00")
      expect(qr.vatTotal).toBe("15.00")
    }))
}

for (const size of [129, 200, 255]) {
  it.effect(`decode reads tags 8 and 9 of ${size} bytes in BER form`, () =>
    Effect.gen(function*() {
      const key = Array.from({ length: size }, (_, index) => index)
      const qr = yield* Qr.decode(tlv(...header, [8, 0x81, size, ...key], [9, 0x81, size, ...Array.from({ length: size }, () => 9)]))
      expect([...(qr.publicKey ?? [])]).toEqual(key)
      expect(qr.certificateSignature?.length).toBe(size)
      expect(qr.sellerName).toBe("Seller")
    }))
}

it.effect("decode rejects malformed payloads", () =>
  Effect.gen(function*() {
    expect(yield* failure("")).toMatch(/tag 1 is missing/)
    expect(yield* failure(tlv(...header.slice(0, 4), [5, 10, 0x31]))).toMatch(/tag 5 declares 10 bytes but only 1 remain/)
    expect(yield* failure(tlv(...header, [6]))).toMatch(/tag 6 has no length/)
    expect(yield* failure(tlv(...header, [8, 0x82, 0x01]))).toMatch(/truncated long-form length/)
    expect(yield* failure(tlv([1, 0x83, 0, 0, 1, 0x41]))).toMatch(/unsupported length byte 0x83/)
    expect(yield* failure(tlv(...header.slice(0, 4)))).toMatch(/tag 5 is missing/)
    expect(yield* failure(tlv(...header, text(1, "Other")))).toMatch(/tag 1 appears twice/)
    expect(yield* failure(tlv([1, 2, 0xc3, 0x28], ...header.slice(1)))).toBeTruthy()
  }))
