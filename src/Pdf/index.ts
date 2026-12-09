/**
 * PDF/A-3b invoices: a bilingual A4 invoice or a thermal receipt with the
 * invoice XML embedded (`AFRelationship /Data`), plus reading it back.
 *
 * ```ts
 * const pdf = yield* Pdf.make(signed)                       // simplified
 * const pdf = yield* Pdf.make({ signed, submitted })        // standard: embeds submitted.clearedXml
 * const xml = yield* Pdf.extract(pdf)
 * ```
 */
import { Effect } from "effect"
import { PdfError } from "../Errors.js"
import { resolveSource } from "./Common.js"
import { extractXml, verifyPdf } from "./Extract.js"
import { renderA4, renderReceipt } from "./Render.js"
import type { MakeOptions, PdfInput, ReceiptOptions, VerifyReport } from "./Types.js"

export type { FontBytes } from "./Fonts.js"
export type { Label, LabelKey, LabelOverrides } from "./Labels.js"
export { defaultLabels } from "./Labels.js"
export type { ArabicAddress, ArabicOptions, ArabicParty, MakeOptions, PdfInput, ReceiptOptions, VerifyReport } from "./Types.js"

const asPdfError = (cause: unknown): PdfError =>
  cause instanceof PdfError ? cause : new PdfError({ reason: "Render", message: `Could not render the PDF: ${String(cause)}`, cause })

const resolve = (input: PdfInput) => Effect.try({ try: () => resolveSource(input), catch: asPdfError })

/**
 * Render the A4 bilingual PDF/A-3b invoice with the XML embedded.
 *
 * A simplified invoice embeds its signed XML. A standard invoice must be passed
 * with ZATCA's clearance answer (`{ signed, submitted }`) and embeds
 * `submitted.clearedXml`; without it this fails with `PdfError` reason `NotSigned`.
 */
export const make = (input: PdfInput, options: MakeOptions = {}): Effect.Effect<Uint8Array, PdfError> =>
  Effect.flatMap(resolve(input), (src) => Effect.tryPromise({ try: () => renderA4(src, options), catch: asPdfError }))

/**
 * Render an 80 mm or 58 mm thermal receipt (simplified invoices only) as a
 * PDF/A-3b with the signed XML embedded.
 */
export const receipt = (input: PdfInput, options: ReceiptOptions): Effect.Effect<Uint8Array, PdfError> =>
  Effect.flatMap(resolve(input), (src) =>
    src.info.kind !== "simplified"
      ? Effect.fail(new PdfError({ reason: "Render", message: "Receipts are for simplified invoices. Use Pdf.make for standard invoices." }))
      : Effect.tryPromise({ try: () => renderReceipt(src, options), catch: asPdfError }))

/**
 * The invoice XML embedded in a PDF/A-3 invoice, byte for byte. Works on this
 * library's PDFs and on ZATCA's sample PDFs. Fails with `NoEmbeddedInvoice` when
 * there is none and `Read` when the bytes are not a PDF.
 */
export const extract = (bytes: Uint8Array): Effect.Effect<string, PdfError> =>
  Effect.tryPromise({ try: () => extractXml(bytes), catch: (cause) => (cause instanceof PdfError ? cause : new PdfError({ reason: "Read", message: String(cause), cause })) })

/**
 * Structural checks: XMP `pdfaid:part=3`, an embedded XML file, `AFRelationship`
 * `Data` and the catalog `/AF` entry. Fails only when the bytes are not a PDF;
 * look at `report.ok` and `report.checks` for the verdict.
 */
export const verify = (bytes: Uint8Array): Effect.Effect<VerifyReport, PdfError> =>
  Effect.tryPromise({ try: () => verifyPdf(bytes), catch: (cause) => (cause instanceof PdfError ? cause : new PdfError({ reason: "Read", message: String(cause), cause })) })
