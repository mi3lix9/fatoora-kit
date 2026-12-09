import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { PDFDocument } from "pdf-lib"
import { PdfError } from "../../src/Errors.js"
import * as Pdf from "../../src/Pdf/index.js"
import { readSample } from "../crypto/samples.js"
import { clearedOf, signedFromXml } from "./fromXml.js"
import { scenarios } from "./scenarios.js"

const simplifiedXml = readSample("Simplified/Invoice/Simplified_Invoice.xml")
const standardXml = readSample("Standard/Invoice/Standard_Invoice.xml")

const OFFICIAL = process.env.ZATCA_SDK_PDF_DIR ?? "/home/agent/.t3/projects/zatca-effect/internal/zatca/official/sdk/zatca-einvoicing-sdk-Java-238-R3.4.8/Data/Samples/PDF-A3"

describe("Pdf.extract round trip", () => {
  it.effect("simplified: embedded XML equals the signed XML byte for byte", () =>
    Effect.gen(function*() {
      const pdf = yield* Pdf.make(signedFromXml(simplifiedXml))
      expect(yield* Pdf.extract(pdf)).toBe(simplifiedXml)
    }))

  it.effect("standard: embeds the cleared XML, not the signed one", () =>
    Effect.gen(function*() {
      const signed = signedFromXml(standardXml)
      const cleared = `${standardXml}<!-- cleared by ZATCA -->`
      const submitted = clearedOf(signed)
      const pdf = yield* Pdf.make({ signed, submitted: { ...submitted, clearedXml: cleared } as typeof submitted })
      expect(yield* Pdf.extract(pdf)).toBe(cleared)
    }))

  it.effect("receipt: embeds the signed XML", () =>
    Effect.gen(function*() {
      const pdf = yield* Pdf.receipt(signedFromXml(simplifiedXml), { width: "80mm" })
      expect(yield* Pdf.extract(pdf)).toBe(simplifiedXml)
    }))

  it.effect("every proof scenario round-trips and passes the structural verify", () =>
    Effect.gen(function*() {
      for (const s of scenarios) {
        const pdf = yield* s.run
        const report = yield* Pdf.verify(pdf)
        expect(report.ok, `${s.name}: ${JSON.stringify(report.checks.filter((c) => !c.ok))}`).toBe(true)
        expect(report.pdfaPart).toBe("3")
        expect(report.pdfaConformance).toBe("B")
        expect(report.embedded?.afRelationship).toBe("Data")
        expect((yield* Pdf.extract(pdf)).startsWith("<?xml")).toBe(true)
      }
    }))
})

describe("Pdf.make", () => {
  it.effect("a standard invoice without ZATCA's cleared XML fails with NotSigned", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(Pdf.make(signedFromXml(standardXml)))
      expect(error).toBeInstanceOf(PdfError)
      expect(error.reason).toBe("NotSigned")
      expect(error.message).toContain("clear")
    }))

  it.effect("receipts are for simplified invoices only", () =>
    Effect.gen(function*() {
      const signed = signedFromXml(standardXml)
      const error = yield* Effect.flip(Pdf.receipt({ signed, submitted: clearedOf(signed) }, { width: "58mm" }))
      expect(error.reason).toBe("Render")
    }))

  it.effect("output is deterministic", () =>
    Effect.gen(function*() {
      const signed = signedFromXml(simplifiedXml)
      const a = yield* Pdf.make(signed)
      const b = yield* Pdf.make(signed)
      expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    }))

  it.effect("a 60-line invoice flows onto several pages", () =>
    Effect.gen(function*() {
      const s = scenarios.find((x) => x.name === "multi-page-60-lines")!
      const doc = yield* Effect.promise(async () => PDFDocument.load(await Effect.runPromise(s.run)))
      expect(doc.getPageCount()).toBeGreaterThan(2)
    }))
})

describe("Pdf.extract on other PDFs", () => {
  it.effect("a PDF without an attachment fails with NoEmbeddedInvoice", () =>
    Effect.gen(function*() {
      const plain = yield* Effect.promise(async () => {
        const doc = await PDFDocument.create()
        doc.addPage()
        return doc.save()
      })
      const error = yield* Effect.flip(Pdf.extract(plain))
      expect(error.reason).toBe("NoEmbeddedInvoice")
    }))

  it.effect("bytes that are not a PDF fail with Read", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(Pdf.extract(new TextEncoder().encode("hello")))
      expect(error.reason).toBe("Read")
    }))

  const official = existsSync(OFFICIAL) ? readdirSync(OFFICIAL).filter((f) => f.endsWith(".pdf")) : []
  it.skipIf(official.length === 0)("extracts the XML from all 16 official ZATCA sample PDFs", () =>
    Effect.runPromise(
      Effect.gen(function*() {
        expect(official).toHaveLength(16)
        for (const file of official) {
          const xml = yield* Pdf.extract(new Uint8Array(readFileSync(`${OFFICIAL}/${file}`)))
          expect(xml, file).toContain("<Invoice")
          expect(xml, file).toContain("urn:oasis:names:specification:ubl:schema:xsd:Invoice-2")
        }
      })
    ))
})
