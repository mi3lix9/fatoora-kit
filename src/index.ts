/**
 * fatoora-kit: ZATCA (Saudi e-invoicing / FATOORA) on Effect.
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Egs, Invoice, Zatca, ZatcaEnv } from "fatoora-kit"
 *
 * const program = Effect.gen(function* () {
 *   const egs = yield* Egs.make({ id: "riyadh-pos-1", seller, device, branch, issues: ["simplified"] })
 *   yield* egs.onboard({ otp: "123345" })
 *   const invoice = yield* Invoice.simplified({ number: "INV-1001", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }] })
 *   const signed = yield* egs.sign(invoice)
 *   yield* egs.submit(signed)
 *   return signed.qr
 * })
 *
 * program.pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.Sandbox))
 * ```
 *
 * Low-level pieces (`Xml`, `Hash`, `Signature`, `Qr`, `Csr`, `Keys`, `Certificate`)
 * are in `fatoora-kit/advanced`, PDF/A-3 in `fatoora-kit/pdf`, the Promise API
 * in `fatoora-kit/promise` and test doubles in `fatoora-kit/testing`.
 */
export * as Egs from "./Egs/index.js"
export * as Invoice from "./Invoice/index.js"
export type { Info, Signed, Submitted } from "./Invoice/Model.js"
export * as Vat from "./Vat.js"
export * as Zatca from "./Zatca.js"
export { EgsStore, Fatoora, Outbox, OutboxError, Signer, ZatcaEnv } from "./Egs/Services.js"
export {
  CryptoError,
  EgsNotFound,
  EgsNotReady,
  EgsStoreError,
  InvalidInput,
  InvoiceRejected,
  Issue,
  IssueCategory,
  Severity,
  Unauthorized,
  UnexpectedResponse,
  ValidationFailed,
  ValidationReport,
  XmlError,
  FatooraUnavailable,
  PdfError
} from "./Errors.js"
export type { FatooraError } from "./Errors.js"

export const version = "0.0.0"
