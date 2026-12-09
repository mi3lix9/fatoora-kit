/**
 * Test helper: read an official signed sample XML into a `Signed` (and the
 * `Submitted` that clearance would return) with `Invoice.parse`.
 */
import { DOMParser } from "@xmldom/xmldom"
import { Effect } from "effect"
import { readFileSync } from "node:fs"
import * as Invoice from "../../src/Invoice/index.js"
import { Signed, Submitted } from "../../src/Invoice/Model.js"

export const readSample = (path: string): string => readFileSync(new URL(`../fixtures/sdk/${path}`, import.meta.url), "utf8")

export const signedFromXml = (xml: string): Signed => {
  const info = Effect.runSync(Invoice.parse(xml))
  const root = new DOMParser().parseFromString(xml, "text/xml").documentElement!
  const refs = Array.from(root.getElementsByTagName("cac:AdditionalDocumentReference"))
  const qrRef = refs.find((r) => r.getElementsByTagName("cbc:ID")[0]?.textContent?.trim() === "QR")
  const qr = qrRef?.getElementsByTagName("cbc:EmbeddedDocumentBinaryObject")[0]?.textContent?.trim() ?? ""
  return new Signed({ invoice: info, xml, hash: "hash", qr, egsId: "test" })
}

/** What clearance would return for a standard sample: the same XML, as cleared. */
export const clearedOf = (signed: Signed): Submitted =>
  new Submitted({ status: "CLEARED", httpStatus: 200, warnings: [], clearedXml: signed.xml, clearedQr: signed.qr })
