/**
 * ZATCA QR code: TLV (BER tag-length-value) base64 payload with tags 1-9, plus
 * PNG / SVG rendering.
 *
 * Mirrors the official SDK (R3.4.8): tags 1-5 are UTF-8 text copied from the
 * invoice, tag 6 is the invoice hash as base64 *text*, tag 7 the
 * `ds:SignatureValue` as base64 *text*, tag 8 the DER `SubjectPublicKeyInfo`
 * and tag 9 (simplified invoices only) the CA's certificate signature bytes.
 * Standard invoices carry tags 1-8. Lengths of 128 or more use BER long form
 * (`0x81 LL`, `0x82 HH LL`).
 */
import { Effect } from "effect"
import qrcode from "qrcode-generator"
import type { Issue } from "../Errors.js"
import { XmlError } from "../Errors.js"
import * as Hash from "../Hash.js"
import { NS } from "../Hash.js"
import { parse } from "../Xml/index.js"
import type { XmlDocument, XmlElement } from "../Xml/index.js"
import { parse as parseCertificate } from "../Crypto/Certificate.js"
import { concat, fromBase64, toBase64 } from "../Crypto/Der.js"

/** Decoded QR contents. Tags 6-9 are absent on a Phase 1 QR. */
export interface Tags {
  /** Tag 1: seller registration name. */
  readonly sellerName: string
  /** Tag 2: seller VAT number. */
  readonly vatNumber: string
  /** Tag 3: `YYYY-MM-DDThh:mm:ss` (issue date and time as written in the invoice). */
  readonly timestamp: string
  /** Tag 4: amount due (`LegalMonetaryTotal/PayableAmount`, as the SDK reads it), as written in the invoice. */
  readonly total: string
  /** Tag 5: VAT total, as written in the invoice. */
  readonly vatTotal: string
  /** Tag 6: base64 invoice hash. */
  readonly hash?: string
  /** Tag 7: base64 `ds:SignatureValue` (kept as text). */
  readonly signature?: string
  /** Tag 8: DER `SubjectPublicKeyInfo` of the signing key. */
  readonly publicKey?: Uint8Array
  /** Tag 9: CA signature bytes from the certificate (simplified invoices). */
  readonly certificateSignature?: Uint8Array
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)

const lengthBytes = (n: number): Uint8Array => {
  if (n < 0x80) return Uint8Array.of(n)
  if (n < 0x100) return Uint8Array.of(0x81, n)
  if (n < 0x10000) return Uint8Array.of(0x82, n >> 8, n & 0xff)
  throw new Error("QR value longer than 65535 bytes")
}

const field = (tag: number, value: Uint8Array): Uint8Array =>
  concat(Uint8Array.of(tag), lengthBytes(value.length), value)

/** Encode tags 1-9 to the base64 TLV string that goes into the invoice and the QR image. */
export const encode = (tags: Tags): string => {
  const parts: Array<Uint8Array> = [
    field(1, utf8(tags.sellerName)),
    field(2, utf8(tags.vatNumber)),
    field(3, utf8(tags.timestamp)),
    field(4, utf8(tags.total)),
    field(5, utf8(tags.vatTotal))
  ]
  if (tags.hash !== undefined) parts.push(field(6, utf8(tags.hash)))
  if (tags.signature !== undefined) parts.push(field(7, utf8(tags.signature)))
  if (tags.publicKey !== undefined) parts.push(field(8, tags.publicKey))
  if (tags.certificateSignature !== undefined) parts.push(field(9, tags.certificateSignature))
  return toBase64(concat(...parts))
}

/**
 * Walk TLV records. In `ber` mode a length byte of 0x81 or 0x82 introduces a one or two byte length;
 * any other byte of 0x80 or more is rejected. Otherwise every length is the single byte as written.
 */
const walk = (bytes: Uint8Array, ber: boolean): Map<number, Uint8Array> => {
  const values = new Map<number, Uint8Array>()
  let i = 0
  while (i < bytes.length) {
    const tag = bytes[i]!
    let length = bytes[i + 1]
    if (length === undefined) throw new Error(`tag ${tag} has no length`)
    i += 2
    if (ber && length >= 0x80) {
      const n = length - 0x80
      if (n < 1 || n > 2) throw new Error(`tag ${tag} has unsupported length byte 0x${length.toString(16)}`)
      if (i + n > bytes.length) throw new Error(`tag ${tag} has a truncated long-form length`)
      length = 0
      for (let k = 0; k < n; k++) length = length * 256 + bytes[i + k]!
      i += n
    }
    if (i + length > bytes.length) throw new Error(`tag ${tag} declares ${length} bytes but only ${bytes.length - i} remain`)
    if (values.has(tag)) throw new Error(`tag ${tag} appears twice`)
    values.set(tag, bytes.subarray(i, i + length))
    i += length
  }
  return values
}

const hasHeaderTags = (values: Map<number, Uint8Array>) => [1, 2, 3, 4, 5].every((tag) => values.has(tag))

/** Tolerant like Phase 1 readers: a payload whose lengths are all single bytes and that holds tags 1-5 is read that way (a 128 to 255 byte seller name has a one-byte length); anything else is read with BER lengths. */
const walkTolerant = (bytes: Uint8Array): Map<number, Uint8Array> => {
  try {
    const literal = walk(bytes, false)
    if (hasHeaderTags(literal)) return literal
  } catch {
    // not single-byte lengths throughout: read it as BER
  }
  return walk(bytes, true)
}

/**
 * Decode a base64 TLV QR payload (tags 1-9). Lengths below 128 are one byte and 0x81 / 0x82 introduce BER long
 * form. A payload written with one-byte lengths of 128 or more (a long seller name in a Phase 1 QR) is read too:
 * it is tried that way first and is used when tags 1-5 are all present. Fails with `XmlError` when it is
 * malformed or tags 1-5 are missing.
 */
export const decode = (base64: string): Effect.Effect<Tags, XmlError> =>
  Effect.try({
    try: () => {
      const values = walkTolerant(fromBase64(base64.trim()))
      const text = (tag: number): string => {
        const v = values.get(tag)
        if (v === undefined) throw new Error(`tag ${tag} is missing`)
        return new TextDecoder("utf-8", { fatal: true }).decode(v)
      }
      const optText = (tag: number): string | undefined => (values.has(tag) ? text(tag) : undefined)
      const hash = optText(6)
      const signature = optText(7)
      const publicKey = values.get(8)
      const certificateSignature = values.get(9)
      return {
        sellerName: text(1),
        vatNumber: text(2),
        timestamp: text(3),
        total: text(4),
        vatTotal: text(5),
        ...(hash === undefined ? {} : { hash }),
        ...(signature === undefined ? {} : { signature }),
        ...(publicKey === undefined ? {} : { publicKey: Uint8Array.from(publicKey) }),
        ...(certificateSignature === undefined ? {} : { certificateSignature: Uint8Array.from(certificateSignature) })
      } satisfies Tags
    },
    catch: (cause) =>
      new XmlError({ message: `Invalid QR payload: ${cause instanceof Error ? cause.message : String(cause)}`, cause })
  })

const firstText = (doc: XmlDocument, path: ReadonlyArray<string>): string | undefined => {
  let nodes: Array<XmlElement> = [doc.documentElement as XmlElement]
  for (const local of path) {
    const next: Array<XmlElement> = []
    for (const n of nodes) {
      for (let c = n.firstChild; c !== null; c = c.nextSibling) {
        if (c.nodeType === 1 && (c as XmlElement).localName === local) next.push(c as XmlElement)
      }
    }
    nodes = next
  }
  return nodes[0]?.textContent?.trim()
}

const CAC = NS.cac

/** `cbc:EmbeddedDocumentBinaryObject` text of the QR `AdditionalDocumentReference`, if present. */
export const embeddedQr = (doc: XmlDocument): string | undefined => {
  const root = doc.documentElement as XmlElement
  for (let c = root.firstChild; c !== null; c = c.nextSibling) {
    if (c.nodeType !== 1) continue
    const e = c as XmlElement
    if (e.namespaceURI !== CAC || e.localName !== "AdditionalDocumentReference") continue
    let isQr = false
    let value: string | undefined
    for (let k = e.firstChild; k !== null; k = k.nextSibling) {
      if (k.nodeType !== 1) continue
      const ke = k as XmlElement
      if (ke.localName === "ID") isQr = (ke.textContent ?? "").trim() === "QR"
      if (ke.localName === "Attachment") {
        for (let o = ke.firstChild; o !== null; o = o.nextSibling) {
          if (o.nodeType === 1 && (o as XmlElement).localName === "EmbeddedDocumentBinaryObject") {
            value = (o.textContent ?? "").trim()
          }
        }
      }
    }
    if (isQr) return value
  }
  return undefined
}

/** Tags 1-5 as the SDK reads them from an invoice (same XPaths, text copied verbatim). */
export const invoiceFields = (
  doc: XmlDocument
): Pick<Tags, "sellerName" | "vatNumber" | "timestamp" | "total" | "vatTotal"> => {
  const get = (path: ReadonlyArray<string>) => firstText(doc, path) ?? ""
  return {
    sellerName: get(["AccountingSupplierParty", "Party", "PartyLegalEntity", "RegistrationName"]),
    vatNumber: get(["AccountingSupplierParty", "Party", "PartyTaxScheme", "CompanyID"]),
    timestamp: `${get(["IssueDate"])}T${get(["IssueTime"])}`,
    // The SDK reads PayableAmount (it differs from TaxInclusiveAmount after prepayments and rounding).
    total: get(["LegalMonetaryTotal", "PayableAmount"]) || get(["LegalMonetaryTotal", "TaxInclusiveAmount"]),
    vatTotal: get(["TaxTotal", "TaxAmount"])
  }
}

/** Whether the invoice is simplified (`InvoiceTypeCode/@name` starts with `02`). */
export const isSimplified = (doc: XmlDocument): boolean => {
  const root = doc.documentElement as XmlElement
  for (let c = root.firstChild; c !== null; c = c.nextSibling) {
    if (c.nodeType === 1 && (c as XmlElement).localName === "InvoiceTypeCode") {
      return ((c as XmlElement).getAttribute("name") ?? "").startsWith("02")
    }
  }
  return false
}

/** Read the QR from a signed invoice XML and decode it. Fails when the invoice has none. */
export const fromSignedXml = (xml: string): Effect.Effect<Tags, XmlError> =>
  Effect.flatMap(parse(xml), (doc) => {
    const value = embeddedQr(doc)
    return value === undefined || value === ""
      ? Effect.fail(new XmlError({ message: "The invoice has no QR AdditionalDocumentReference" }))
      : decode(value)
  })

const issue = (code: string, message: string, fix?: string, severity: Issue["severity"] = "error"): Issue => ({
  code,
  category: "QR",
  severity,
  message,
  ...(fix === undefined ? {} : { fix })
})

const sameBytes = (a: Uint8Array | undefined, b: Uint8Array): boolean =>
  a !== undefined && a.length === b.length && a.every((x, i) => x === b[i])

/**
 * Check a QR payload against its invoice, with the SDK's issue codes (`QrCodeValidator`):
 * `QRCODE_INVALID` (not a ZATCA TLV), `sellerName` (tag 1), `vatRegistrationNumber` (2),
 * `timeStamp` (3, a warning like the SDK's), `invoiceTotal` (4), `hashedXml` (6: the
 * recomputed invoice hash), `digital signature` (7: `ds:SignatureValue`), `publicKey` (8)
 * and `certificate signature` (9) against the embedded certificate. Returns every problem;
 * an empty list means the QR is consistent.
 *
 * Stricter than the SDK on purpose: tag 5 (VAT total) is compared with the invoice too
 * (`vatTotal`), and tags 8 and 9 are required on simplified invoices.
 */
export const verify = (qr: string, xml: string): Effect.Effect<ReadonlyArray<Issue>, XmlError> =>
  Effect.gen(function*() {
    const doc = yield* parse(xml)
    const decoded = yield* Effect.result(decode(qr))
    if (decoded._tag === "Failure") {
      return [issue("QRCODE_INVALID", `Invalid QR code format: ${decoded.failure.message}`, "Regenerate the QR with egs.sign; it must be the ZATCA TLV, base64 encoded")]
    }
    const tags = decoded.success
    const issues: Array<Issue> = []
    const expected = invoiceFields(doc)
    const pairs: ReadonlyArray<readonly [number, string, string, string, string, Issue["severity"]]> = [
      [1, "seller name", "sellerName", tags.sellerName, expected.sellerName, "error"],
      [2, "VAT number", "vatRegistrationNumber", tags.vatNumber, expected.vatNumber, "error"],
      [3, "timestamp", "timeStamp", tags.timestamp, expected.timestamp, "warning"],
      [4, "invoice total", "invoiceTotal", tags.total, expected.total, "error"],
      [5, "VAT total", "vatTotal", tags.vatTotal, expected.vatTotal, "error"]
    ]
    for (const [tag, name, code, got, want, severity] of pairs) {
      if (got !== want) {
        issues.push(issue(code, `QR tag ${tag} (${name}) is "${got}" but the invoice says "${want}"`, "Regenerate the QR from the final invoice", severity))
      }
    }
    const DS = "http://www.w3.org/2000/09/xmldsig#"
    const sigValue = doc.getElementsByTagNameNS(DS, "SignatureValue").item(0)?.textContent?.trim()
    if (tags.hash === undefined) issues.push(issue("hashedXml", "QR tag 6 (invoice hash) is missing"))
    else if (tags.hash !== (yield* Hash.invoice(xml))) {
      issues.push(issue("hashedXml", "QR tag 6 does not match the hash of the invoice", "The invoice changed after signing; sign it again"))
    }
    if (tags.signature === undefined) issues.push(issue("digital signature", "QR tag 7 (signature) is missing"))
    else if (sigValue !== undefined && tags.signature !== sigValue) {
      issues.push(issue("digital signature", "QR tag 7 differs from the invoice's ds:SignatureValue"))
    }
    const certText = doc.getElementsByTagNameNS(DS, "X509Certificate").item(0)?.textContent?.trim()
    const certificate = certText === undefined ? undefined : yield* Effect.result(parseCertificate(certText))
    if (certificate === undefined || certificate._tag === "Failure") {
      issues.push(issue("publicKey", "QR tag 8 cannot be checked: the invoice has no readable certificate", "Sign the invoice with egs.sign"))
      if (isSimplified(doc)) issues.push(issue("certificate signature", "QR tag 9 cannot be checked: the invoice has no readable certificate"))
    } else {
      if (!sameBytes(tags.publicKey, certificate.success.publicKeyDer)) {
        issues.push(issue("publicKey", "QR tag 8 is not the public key of the embedded certificate"))
      }
      if (isSimplified(doc) && !sameBytes(tags.certificateSignature, certificate.success.signature)) {
        issues.push(issue("certificate signature", "QR tag 9 is missing or is not the certificate's signature"))
      }
    }
    return issues
  })

const QUIET_ZONE = 4

const makeMatrix = (qr: string) => {
  const code = qrcode(0, "M")
  code.addData(qr, "Byte")
  code.make()
  return code
}

/** SVG markup of the QR code (black modules on white, 4-module quiet zone, scalable). */
export const svg = (qr: string): string => {
  const code = makeMatrix(qr)
  const n = code.getModuleCount()
  const size = n + QUIET_ZONE * 2
  const rects: Array<string> = []
  for (let r = 0; r < n; r++) {
    let start = -1
    for (let c = 0; c <= n; c++) {
      const dark = c < n && code.isDark(r, c)
      if (dark && start === -1) start = c
      if (!dark && start !== -1) {
        rects.push(`M${start + QUIET_ZONE} ${r + QUIET_ZONE}h${c - start}v1h-${c - start}z`)
        start = -1
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${rects.join("")}" fill="#000"/></svg>`
}

const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const be32 = (n: number): Uint8Array => Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255)

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const body = concat(utf8(type), data)
  return concat(be32(data.length), body, be32(crc32(body)))
}

/** zlib stream made of stored (uncompressed) deflate blocks: no runtime dependency. */
const zlibStored = (raw: Uint8Array): Uint8Array => {
  const blocks: Array<Uint8Array> = [Uint8Array.of(0x78, 0x01)]
  for (let o = 0; o < raw.length || o === 0; o += 65535) {
    const part = raw.subarray(o, Math.min(o + 65535, raw.length))
    const last = o + 65535 >= raw.length
    blocks.push(Uint8Array.of(last ? 1 : 0, part.length & 255, part.length >> 8, ~part.length & 255, (~part.length >> 8) & 255), part)
    if (last) break
  }
  let a = 1
  let b = 0
  for (const x of raw) {
    a = (a + x) % 65521
    b = (b + a) % 65521
  }
  blocks.push(be32(((b << 16) | a) >>> 0))
  return concat(...blocks)
}

/**
 * PNG of the QR code (8-bit grayscale, black on white, 4-module quiet zone).
 * `size` is the target edge in pixels; the actual edge is the largest whole
 * multiple of the module count that fits (default 300).
 */
export const png = (qr: string, options?: { readonly size?: number }): Uint8Array => {
  const code = makeMatrix(qr)
  const n = code.getModuleCount()
  const modules = n + QUIET_ZONE * 2
  const scale = Math.max(1, Math.floor((options?.size ?? 300) / modules))
  const edge = modules * scale
  const raw = new Uint8Array((edge + 1) * edge)
  for (let y = 0; y < edge; y++) {
    const row = y * (edge + 1)
    raw[row] = 0
    const my = Math.floor(y / scale) - QUIET_ZONE
    for (let x = 0; x < edge; x++) {
      const mx = Math.floor(x / scale) - QUIET_ZONE
      const dark = my >= 0 && my < n && mx >= 0 && mx < n && code.isDark(my, mx)
      raw[row + 1 + x] = dark ? 0 : 255
    }
  }
  const header = concat(be32(edge), be32(edge), Uint8Array.of(8, 0, 0, 0, 0))
  return concat(
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", header),
    chunk("IDAT", zlibStored(raw)),
    chunk("IEND", new Uint8Array(0))
  )
}
