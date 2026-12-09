/** Read the embedded invoice XML and PDF/A metadata back out of a PDF. */
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString } from "pdf-lib"
import { PdfError } from "../Errors.js"
import type { VerifyReport } from "./Types.js"

interface Embedded {
  readonly name: string
  readonly afRelationship: string | undefined
  readonly inCatalogAf: boolean
  readonly bytes: Uint8Array
}

const utf8 = new TextDecoder("utf-8", { ignoreBOM: true })

const text = (value: unknown): string | undefined =>
  value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : undefined

const load = async (bytes: Uint8Array): Promise<PDFDocument> => {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false, ignoreEncryption: false })
  } catch (cause) {
    throw new PdfError({ reason: "Read", message: "Not a readable PDF file.", cause })
  }
}

const filespecsFromTree = (node: PDFDict | undefined, out: Array<PDFDict>, depth = 0): void => {
  if (node === undefined || depth > 16) return
  const names = node.lookupMaybe(PDFName.of("Names"), PDFArray)
  if (names !== undefined) {
    for (let i = 1; i < names.size(); i += 2) {
      const spec = names.lookupMaybe(i, PDFDict)
      if (spec !== undefined) out.push(spec)
    }
  }
  const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray)
  if (kids !== undefined) {
    for (let i = 0; i < kids.size(); i++) filespecsFromTree(kids.lookupMaybe(i, PDFDict), out, depth + 1)
  }
}

const embeddedFiles = (doc: PDFDocument): Array<Embedded> => {
  const catalog = doc.catalog
  const af = new Set<PDFDict>()
  const afArray = catalog.lookupMaybe(PDFName.of("AF"), PDFArray)
  for (let i = 0; afArray !== undefined && i < afArray.size(); i++) {
    const spec = afArray.lookupMaybe(i, PDFDict)
    if (spec !== undefined) af.add(spec)
  }
  const specs: Array<PDFDict> = []
  filespecsFromTree(catalog.lookupMaybe(PDFName.of("Names"), PDFDict)?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict), specs)
  const all = new Set<PDFDict>([...specs, ...af])

  const out: Array<Embedded> = []
  for (const spec of all) {
    const ef = spec.lookupMaybe(PDFName.of("EF"), PDFDict)
    const stream = ef?.lookup(PDFName.of("F")) ?? ef?.lookup(PDFName.of("UF"))
    if (!(stream instanceof PDFRawStream)) continue
    const rel = spec.lookup(PDFName.of("AFRelationship"))
    out.push({
      name: text(spec.lookup(PDFName.of("UF"))) ?? text(spec.lookup(PDFName.of("F"))) ?? "",
      afRelationship: rel instanceof PDFName ? rel.decodeText() : undefined,
      inCatalogAf: af.has(spec),
      bytes: decodePDFRawStream(stream).decode()
    })
  }
  return out
}

const looksLikeXml = (bytes: Uint8Array): boolean => {
  const head = utf8.decode(bytes.subarray(0, 64)).replace(/^﻿/, "").trimStart()
  return head.startsWith("<")
}

const pickInvoice = (files: ReadonlyArray<Embedded>): Embedded | undefined =>
  files.find((f) => looksLikeXml(f.bytes) && f.afRelationship === "Data") ?? files.find((f) => looksLikeXml(f.bytes))

const xmpOf = (doc: PDFDocument): string | undefined => {
  const meta = doc.catalog.lookup(PDFName.of("Metadata"))
  return meta instanceof PDFRawStream ? utf8.decode(decodePDFRawStream(meta).decode()) : undefined
}

const xmpValue = (xmp: string, key: string): string | undefined =>
  new RegExp(`pdfaid:${key}\\s*=\\s*"([^"]*)"`).exec(xmp)?.[1] ?? new RegExp(`<pdfaid:${key}>\\s*([^<\\s]*)\\s*<`).exec(xmp)?.[1]

/** The embedded invoice XML of a PDF/A-3 invoice, exactly as it was embedded. */
export const extractXml = async (bytes: Uint8Array): Promise<string> => {
  const doc = await load(bytes)
  const invoice = pickInvoice(embeddedFiles(doc))
  if (invoice === undefined) {
    throw new PdfError({ reason: "NoEmbeddedInvoice", message: "The PDF has no embedded XML invoice (expected an /EmbeddedFiles entry with an XML file)." })
  }
  return utf8.decode(invoice.bytes)
}

/** Structural PDF/A-3 invoice checks. */
export const verifyPdf = async (bytes: Uint8Array): Promise<VerifyReport> => {
  const doc = await load(bytes)
  const xmp = xmpOf(doc)
  const part = xmp !== undefined ? xmpValue(xmp, "part") : undefined
  const conformance = xmp !== undefined ? xmpValue(xmp, "conformance") : undefined
  const invoice = pickInvoice(embeddedFiles(doc))
  const checks: VerifyReport["checks"] = [
    { name: "xmp", ok: xmp !== undefined, message: xmp !== undefined ? "XMP metadata present" : "No XMP metadata stream" },
    { name: "pdfa-part", ok: part === "3", message: part === "3" ? "pdfaid:part is 3" : `pdfaid:part is ${part ?? "missing"}, expected 3` },
    {
      name: "pdfa-conformance",
      ok: conformance !== undefined && ["A", "B", "U"].includes(conformance),
      message: `pdfaid:conformance is ${conformance ?? "missing"}`
    },
    {
      name: "embedded-xml",
      ok: invoice !== undefined,
      message: invoice !== undefined ? `Embedded XML ${invoice.name} (${invoice.bytes.length} bytes)` : "No embedded XML file"
    },
    {
      name: "af-relationship",
      ok: invoice?.afRelationship === "Data",
      message: `AFRelationship is ${invoice?.afRelationship ?? "missing"}${invoice?.afRelationship === "Data" ? "" : ", expected Data"}`
    },
    {
      name: "catalog-af",
      advisory: true,
      ok: invoice?.inCatalogAf === true,
      message: invoice?.inCatalogAf === true ? "Listed in the catalog /AF array" : "Not listed in the catalog /AF array"
    }
  ]
  return {
    ok: checks.every((c) => c.ok || c.advisory === true),
    pdfaPart: part,
    pdfaConformance: conformance,
    embedded: invoice !== undefined ? { name: invoice.name, afRelationship: invoice.afRelationship, bytes: invoice.bytes.length } : undefined,
    checks
  }
}
