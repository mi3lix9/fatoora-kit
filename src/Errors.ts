/**
 * Every error fatoora-kit can raise. Each carries enough for a person or an
 * agent to fix the cause without reading the ZATCA PDFs: a rule `code`, a
 * human `message`, an optional `fix`, the `path` into the input, and whether
 * retrying can help.
 */
import { Schema } from "effect"

/** Where a validation issue comes from, matching the SDK's validation stages. */
export const IssueCategory = Schema.Literals([
  "INPUT", // our own input checks (before any XML exists)
  "XSD", // UBL 2.1 schema
  "EN", // EN 16931 business rules (BR-*, BR-CO-*, BR-S-*, …)
  "KSA", // ZATCA business rules (BR-KSA-*)
  "QR", // QR code TLV content
  "SIGNATURE", // XAdES signature, certificate, hash
  "PIH", // previous invoice hash chain
  "SERVER" // reported by the FATOORA API
])
export type IssueCategory = typeof IssueCategory.Type

export const Severity = Schema.Literals(["error", "warning"])
export type Severity = typeof Severity.Type

/** One problem found in an invoice, either locally or by ZATCA. */
export const Issue = Schema.Struct({
  /** Rule id, e.g. "BR-KSA-17", "BR-CO-15", "XSD", "QR-TAG-6". */
  code: Schema.String,
  category: IssueCategory,
  severity: Severity,
  message: Schema.String,
  /** One-line instruction that resolves the issue, when we know it. */
  fix: Schema.optionalKey(Schema.String),
  /** Path into the input object (constructors) or an XPath (XML checks). */
  path: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
  xpath: Schema.optionalKey(Schema.String),
  docUrl: Schema.optionalKey(Schema.String)
})
export type Issue = typeof Issue.Type

/** Result of running every local check on an invoice. */
export const ValidationReport = Schema.Struct({
  valid: Schema.Boolean,
  errors: Schema.Array(Issue),
  warnings: Schema.Array(Issue)
})
export type ValidationReport = typeof ValidationReport.Type

/** The input given to a constructor (Invoice.simplified, Egs.make, …) is invalid. */
export class InvalidInput extends Schema.TaggedError<InvalidInput>()("InvalidInput", {
  message: Schema.String,
  issues: Schema.Array(Issue)
}) {}

/** Local pre-submit validation found errors; nothing was sent to ZATCA. */
export class ValidationFailed extends Schema.TaggedError<ValidationFailed>()("ValidationFailed", {
  message: Schema.String,
  report: ValidationReport
}) {}

/** XML could not be parsed or does not look like a UBL invoice. */
export class XmlError extends Schema.TaggedError<XmlError>()("XmlError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

/** Key generation, CSR building, signing or certificate parsing failed. */
export class CryptoError extends Schema.TaggedError<CryptoError>()("CryptoError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

/** ZATCA rejected the request (HTTP 400 with validation results, or 4xx). */
export class InvoiceRejected extends Schema.TaggedError<InvoiceRejected>()("InvoiceRejected", {
  message: Schema.String,
  status: Schema.Number,
  errors: Schema.Array(Issue),
  warnings: Schema.Array(Issue),
  retryable: Schema.Literal(false)
}) {}

/** Credentials (CSID / secret / OTP) were refused: HTTP 401/403, or 400 `Invalid-OTP`. */
export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {
  message: Schema.String,
  fix: Schema.String,
  retryable: Schema.Literal(false)
}) {}

/** FATOORA is down, timed out, or answered 5xx / 429. Safe to retry later. */
export class FatooraUnavailable extends Schema.TaggedError<FatooraUnavailable>()("FatooraUnavailable", {
  message: Schema.String,
  status: Schema.optionalKey(Schema.Number),
  retryable: Schema.Literal(true),
  cause: Schema.optionalKey(Schema.Defect())
}) {}

/** The FATOORA response did not have the documented shape. */
export class UnexpectedResponse extends Schema.TaggedError<UnexpectedResponse>()("UnexpectedResponse", {
  message: Schema.String,
  status: Schema.Number,
  body: Schema.String
}) {}

/** No EGS with this id in the store. */
export class EgsNotFound extends Schema.TaggedError<EgsNotFound>()("EgsNotFound", {
  id: Schema.String,
  message: Schema.String
}) {}

/** The EGS is not in the state this operation needs (e.g. signing before onboarding). */
export class EgsNotReady extends Schema.TaggedError<EgsNotReady>()("EgsNotReady", {
  id: Schema.String,
  message: Schema.String,
  fix: Schema.String
}) {}

/** The EGS store (memory, file, SQL, custom) failed. */
export class EgsStoreError extends Schema.TaggedError<EgsStoreError>()("EgsStoreError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

/** Building or reading a PDF/A-3 invoice failed. */
export class PdfError extends Schema.TaggedError<PdfError>()("PdfError", {
  reason: Schema.Literals(["NotSigned", "NoEmbeddedInvoice", "Render", "Read"]),
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

/** Any error raised by FATOORA calls. */
export type FatooraError = InvoiceRejected | Unauthorized | FatooraUnavailable | UnexpectedResponse
