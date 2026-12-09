/**
 * Wire schemas for FATOORA responses. Every body is decoded with these before
 * anything reads it; a body that does not match becomes `UnexpectedResponse`.
 *
 * Shapes taken from real responses in the developer forum archive:
 * - 200 / 202 / 400 invoice bodies: topic 3381 (`certificate-permissions`),
 *   10981 (`BR-KSA-100` warning with `CLEARED`), 10977 (401 `Authentication-Errors`).
 * - CSID bodies: `references/xml-standard/api-onboarding.md` (`requestID` is a number).
 * - Non-validation errors `{ "errors": [{ code, message }] }`: topic 2115 (`Invalid-OTP`),
 *   `{ "code", "message" }`: topic 2115 (`Missing-ComplianceRequestId`).
 */
import { Schema } from "effect"

const Text = Schema.optional(Schema.NullOr(Schema.String))

/** One entry of `infoMessages` / `warningMessages` / `errorMessages`. */
export const WireMessage = Schema.Struct({
  type: Text,
  code: Text,
  category: Text,
  message: Text,
  status: Text
})
export type WireMessage = typeof WireMessage.Type

const Messages = Schema.optional(Schema.NullOr(Schema.Array(WireMessage)))

export const WireValidationResults = Schema.Struct({
  status: Text,
  infoMessages: Messages,
  warningMessages: Messages,
  errorMessages: Messages
})

/** Body of compliance-invoice, reporting and clearance responses. */
export const WireInvoiceBody = Schema.Struct({
  validationResults: Schema.optional(Schema.NullOr(WireValidationResults)),
  reportingStatus: Text,
  clearanceStatus: Text,
  clearedInvoice: Text
})

/** Body of the CSID endpoints. `requestID` is a JSON number in practice. */
export const WireCsidBody = Schema.Struct({
  requestID: Schema.Union([Schema.String, Schema.Number]),
  dispositionMessage: Text,
  binarySecurityToken: Schema.String,
  secret: Schema.RedactedFromValue(Schema.String)
})

/** Error bodies that are not a validation envelope. */
export const WireErrorBody = Schema.Struct({
  code: Text,
  message: Text,
  category: Text,
  errors: Schema.optional(Schema.NullOr(Schema.Array(WireMessage)))
})

/** Any JSON object ZATCA might answer an error with. */
export const WireAnyBody = Schema.Struct({
  ...WireInvoiceBody.fields,
  ...WireErrorBody.fields
})
export type WireAnyBody = typeof WireAnyBody.Type
