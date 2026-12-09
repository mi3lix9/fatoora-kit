import type { Info, Signed, Submitted } from "../Invoice/Model.js"
import type { FontBytes } from "./Fonts.js"
import type { LabelOverrides } from "./Labels.js"

/** Arabic address parts, written in logical order. A plain string is shown as given. */
export interface ArabicAddress {
  readonly street?: string
  readonly district?: string
  readonly city?: string
  readonly province?: string
}

/** Arabic text for one party. Only what you pass is shown in the Arabic column. */
export interface ArabicParty {
  readonly name?: string
  readonly address?: string | ArabicAddress
}

export interface ArabicOptions {
  readonly seller?: ArabicParty
  readonly buyer?: ArabicParty
  /** Arabic item names keyed by line id. */
  readonly lines?: Readonly<Record<string, string>>
}

/** Options for {@link make}. */
export interface MakeOptions {
  /** Arabic names and addresses for the right-hand column. Labels are always bilingual. */
  readonly arabic?: ArabicOptions
  /** PNG or JPEG logo, drawn at the top left. */
  readonly logo?: Uint8Array
  /** Free text printed under the totals (English or Arabic). */
  readonly notes?: string | ReadonlyArray<string>
  /** Override any English or Arabic label. */
  readonly labels?: LabelOverrides
  /** Replace some or all of the bundled fonts (TrueType bytes). */
  readonly fonts?: Partial<FontBytes>
}

/** Options for {@link receipt}. */
export interface ReceiptOptions extends Omit<MakeOptions, "fonts"> {
  readonly width: "80mm" | "58mm"
  readonly fonts?: Partial<FontBytes>
}

/**
 * What the PDF is built from: a signed simplified invoice, or a signed standard
 * invoice together with ZATCA's clearance answer (its `clearedXml` is what is embedded).
 */
export type PdfInput = Signed | { readonly signed: Signed; readonly submitted: Submitted }

/** A resolved source: the data to print and the XML to embed. */
export interface Source {
  readonly info: Info
  readonly xml: string
  readonly qr: string
}

/** Result of {@link verify}. */
export interface VerifyReport {
  /** True when every non-advisory check passed. */
  readonly ok: boolean
  /** `pdfaid:part` from the XMP packet, when present. */
  readonly pdfaPart: string | undefined
  /** `pdfaid:conformance` (`A`, `B`, `U`), when present. */
  readonly pdfaConformance: string | undefined
  /** The embedded invoice file, when found. */
  readonly embedded: { readonly name: string; readonly afRelationship: string | undefined; readonly bytes: number } | undefined
  /** `advisory` checks are reported but do not affect `ok` (6 of ZATCA's own 16 samples lack a catalog /AF). */
  readonly checks: ReadonlyArray<{ readonly name: string; readonly ok: boolean; readonly message: string; readonly advisory?: boolean }>
}
