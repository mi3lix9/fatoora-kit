/**
 * The FATOORA HTTP API, one method per endpoint. Low level: `Egs` drives it
 * for you. Swap the layer for a scripted fake in tests (`ZatcaTest`).
 *
 * CONTRACT FILE: the interface is fixed; `layer` lives in `src/Fatoora/`.
 */
import { Context, type Effect, type Redacted } from "effect"
import type { FatooraError, Issue } from "./Errors.js"

/** Basic-auth pair: the CSID's binarySecurityToken and secret. */
export interface Auth {
  readonly binarySecurityToken: string
  readonly secret: Redacted.Redacted<string>
}

/** CSID issued by `/compliance` or `/production/csids`. */
export interface CsidResponse {
  readonly requestId: string
  readonly binarySecurityToken: string
  readonly secret: Redacted.Redacted<string>
  readonly dispositionMessage: string
}

/** Body sent for compliance / reporting / clearance. */
export interface InvoiceRequest {
  /** Base64 SHA-256 invoice hash. */
  readonly invoiceHash: string
  readonly uuid: string
  /** Signed XML as a UTF-8 string (the client base64-encodes it). */
  readonly xml: string
}

export interface ValidationResults {
  readonly status: string // "PASS" | "WARNING" | "ERROR"
  readonly infos: ReadonlyArray<Issue>
  readonly warnings: ReadonlyArray<Issue>
  readonly errors: ReadonlyArray<Issue>
}

export interface InvoiceResponse {
  readonly httpStatus: number
  readonly validation: ValidationResults
  /** "REPORTED" / "NOT_REPORTED" (reporting, compliance simplified). */
  readonly reportingStatus?: string
  /** "CLEARED" / "NOT_CLEARED" (clearance, compliance standard). */
  readonly clearanceStatus?: string
  /** Clearance: the ZATCA-stamped XML, decoded from base64. */
  readonly clearedXml?: string
}

export interface Interface {
  /** POST /compliance: CSR + OTP → compliance CSID. */
  readonly complianceCsid: (input: { readonly csr: string; readonly otp: string }) => Effect.Effect<CsidResponse, FatooraError>
  /** POST /compliance/invoices: check one sample invoice with the compliance CSID. */
  readonly complianceInvoice: (input: { readonly auth: Auth; readonly invoice: InvoiceRequest }) => Effect.Effect<InvoiceResponse, FatooraError>
  /** POST /production/csids: compliance request id → production CSID. */
  readonly productionCsid: (input: { readonly auth: Auth; readonly complianceRequestId: string }) => Effect.Effect<CsidResponse, FatooraError>
  /** PATCH /production/csids: renew the production CSID with a new CSR + OTP. */
  readonly renewProductionCsid: (input: { readonly auth: Auth; readonly csr: string; readonly otp: string }) => Effect.Effect<CsidResponse, FatooraError>
  /** POST /invoices/reporting/single: report a simplified invoice. */
  readonly report: (input: { readonly auth: Auth; readonly invoice: InvoiceRequest }) => Effect.Effect<InvoiceResponse, FatooraError>
  /** POST /invoices/clearance/single (Clearance-Status: 1): clear a standard invoice. */
  readonly clear: (input: { readonly auth: Auth; readonly invoice: InvoiceRequest }) => Effect.Effect<InvoiceResponse, FatooraError>
}

export class Fatoora extends Context.Service<Fatoora, Interface>()("zatca-effect/Fatoora") {}
