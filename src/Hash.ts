/**
 * The ZATCA invoice hash: base64 SHA-256 of the Canonical XML 1.1 form of the
 * invoice after removing exactly `ext:UBLExtensions`, `cac:Signature` and the
 * `cac:AdditionalDocumentReference` whose `cbc:ID` is `QR`.
 *
 * Only the element nodes are removed; the whitespace text around them stays,
 * exactly as an XPath-filter transform leaves it. The official SDK produces the
 * same bytes (verified against all R3.4.8 samples).
 */
import { sha256 } from "@noble/hashes/sha2.js"
import { Effect } from "effect"
import type { XmlError } from "./Errors.js"
import { canonicalize, parse } from "./Xml/index.js"
import type { XmlDocument, XmlElement } from "./Xml/index.js"

/** UBL namespace URIs the invoice hash and signature code match on. */
export const NS = {
  ext: "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2",
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
} as const

const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64")

const elementsByNs = (doc: XmlDocument, ns: string, local: string): Array<XmlElement> => {
  const list = doc.getElementsByTagNameNS(ns, local)
  const out: Array<XmlElement> = []
  for (let i = 0; i < list.length; i++) out.push(list.item(i)!)
  return out
}

/** True when the element has a direct `cbc:ID` child with this text. */
const hasId = (el: XmlElement, id: string): boolean => {
  for (let c = el.firstChild; c !== null; c = c.nextSibling) {
    if (c.nodeType === 1) {
      const e = c as XmlElement
      if (e.namespaceURI === NS.cbc && e.localName === "ID" && (e.textContent ?? "").trim() === id) return true
    }
  }
  return false
}

/**
 * Remove the three excluded node sets from `doc` in place (the document must be
 * a private copy). Returns the same document.
 */
export const stripSignatureParts = (doc: XmlDocument): XmlDocument => {
  const doomed = [
    ...elementsByNs(doc, NS.ext, "UBLExtensions"),
    ...elementsByNs(doc, NS.cac, "Signature"),
    ...elementsByNs(doc, NS.cac, "AdditionalDocumentReference").filter((e) => hasId(e, "QR"))
  ]
  for (const el of doomed) el.parentNode?.removeChild(el)
  return doc
}

/** Canonical bytes of the invoice with the signature parts removed (what gets hashed). */
export const canonicalInvoice = (xml: string): Effect.Effect<string, XmlError> =>
  Effect.map(parse(xml), (doc) => canonicalize(stripSignatureParts(doc)))

/** base64(SHA-256(utf8(text))). */
export const sha256Base64 = (text: string): string => toBase64(sha256(new TextEncoder().encode(text)))

/**
 * Invoice hash (base64 SHA-256) of an invoice XML string. Equals the official
 * SDK's `fatoora -generateHash` output, and the `ds:DigestValue` of the invoice
 * reference and QR tag 6.
 */
export const invoice = (xml: string): Effect.Effect<string, XmlError> =>
  Effect.map(canonicalInvoice(xml), sha256Base64)
