/**
 * The compliance sample invoices `egs.onboard` sends to `/compliance/invoices`.
 *
 * ZATCA requires one invoice, one credit note and one debit note for every
 * invoice kind the EGS declares in its CSR `title` (`1000` standard: 3 documents,
 * `0100` simplified: 3, `1100`: all 6). They are signed with the compliance
 * certificate on a throwaway chain that never touches the production chain.
 */
import { Clock, DateTime, Effect } from "effect"
import type { Record } from "./Record.js"
import type { InvalidInput } from "../Errors.js"
import * as Invoice from "../Invoice/index.js"
import type { DocumentType, Kind } from "../Invoice/Model.js"

/** The three document types ZATCA checks per kind. */
const SAMPLE_TYPES: ReadonlyArray<DocumentType> = ["invoice", "credit-note", "debit-note"]

/** A fixed, valid buyer for standard samples (ZATCA's own sample buyer). */
const BUYER = {
  name: "Compliance Test Buyer LTD",
  vatNumber: "399999999800003",
  address: {
    street: "Salah Al-Din",
    building: "1111",
    district: "Al-Murooj",
    city: "Riyadh",
    postalCode: "12222"
  }
} as const

/** The documents to send, in order: for each declared kind, invoice then credit then debit note. */
export const sampleOrder = (issues: Record["issues"]): ReadonlyArray<{ readonly kind: Kind; readonly type: DocumentType }> =>
  (["standard", "simplified"] as const)
    .filter((kind) => issues.includes(kind))
    .flatMap((kind) => SAMPLE_TYPES.map((type) => ({ kind, type })))

/** Build one unsigned sample (the seller comes from the EGS record). */
export const sample = (
  record: Record,
  input: { readonly kind: Kind; readonly type: DocumentType}
): Effect.Effect<Invoice.Info, InvalidInput> =>
  Effect.gen(function*() {
    const tag = input.kind === "standard" ? "S" : "B"
    const common = {
      number: `COMPLIANCE-${tag}-${input.type === "invoice" ? "INV" : input.type === "credit-note" ? "CN" : "DN"}`,
      seller: record.seller,
      type: input.type,
      lines: [{ name: "Compliance check item", quantity: 1, unitPrice: "100.00" }] as const,
      payment: { means: "cash" as const },
      ...(input.type === "invoice" ? {} : { original: { number: `COMPLIANCE-${tag}-INV` }, reason: "Compliance check" })
    }
    if (input.kind === "simplified") return yield* Invoice.simplified(common)
    const now = yield* Clock.currentTimeMillis
    const supplyDate = DateTime.formatIso(DateTime.makeUnsafe(now + 3 * 60 * 60 * 1000)).slice(0, 10)
    return yield* Invoice.standard({ ...common, buyer: BUYER, supplyDate })
  })
