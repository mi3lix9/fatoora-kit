/**
 * Build invoices: `Invoice.simplified`, `Invoice.standard` and `Invoice.make`
 * validate the input, compute every amount (XML standard §9, §10) and return an
 * `Info`; `Invoice.toXml` writes it as unsigned UBL 2.1 and `Invoice.parse`
 * reads any UBL invoice back.
 */
import { Clock, DateTime, Effect, Random, Schema } from "effect"
import { schemaIssues } from "../internal/schemaIssues.js"
import { InvalidInput, type Issue, type XmlError } from "../Errors.js"
import * as Qr from "../Qr/index.js"
import { parse as parseXml } from "../Xml/index.js"
import { build, type Resolved } from "./Calc.js"
import { check } from "./Check.js"
import { type Flags, Info, Input, type Kind, Seller as SellerSchema, type Seller } from "./Model.js"
import { toXml as writeXml } from "./Xml.js"

export * from "./Model.js"
export { parse } from "./Parse.js"

/** Input of `Invoice.standard`: every document type and all five flags. */
export type StandardInput = Input

/** Input of `Invoice.simplified`: only `thirdParty`, `nominal` and `summary` flags (BR-KSA-31). */
export type SimplifiedInput = Omit<Input, "flags"> & {
  readonly flags?: Omit<Flags, "export" | "selfBilled">
}

/** Input of `Invoice.make`: a `kind` plus the matching input. */
export type MakeInput =
  | ({ readonly kind: "standard" } & StandardInput)
  | ({ readonly kind: "simplified" } & SimplifiedInput)

/** Saudi Arabia has no daylight saving: Asia/Riyadh is always UTC+03:00. */
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000

const invalid = (issues: ReadonlyArray<Issue>): InvalidInput =>
  new InvalidInput({
    message:
      issues.length === 1
        ? `Invalid invoice input: ${issues[0]?.message ?? ""}`
        : `Invalid invoice input: ${issues.length} problems, first: ${issues[0]?.message ?? ""}`,
    issues
  })

const randomUuid = Effect.gen(function*() {
  const bytes: Array<number> = []
  for (let index = 0; index < 16; index++) bytes.push(yield* Random.nextIntBetween(0, 255))
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
})

const resolve = Effect.fnUntraced(function*(input: Input): Effect.fn.Return<Resolved> {
  const uuid = input.uuid ?? (yield* randomUuid)
  if (input.issueDate !== undefined && input.issueTime !== undefined) {
    return { uuid, issueDate: input.issueDate, issueTime: input.issueTime }
  }
  const now = yield* Clock.currentTimeMillis
  const iso = DateTime.formatIso(DateTime.makeUnsafe(now + RIYADH_OFFSET_MS))
  return { uuid, issueDate: input.issueDate ?? iso.slice(0, 10), issueTime: input.issueTime ?? iso.slice(11, 19) }
})

/** Treat `undefined` values as absent keys, so `{ buyer: maybeBuyer }` works from plain JS. */
const dropUndefined = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(dropUndefined)
  if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, dropUndefined(entry)])
    )
  }
  return value
}

const construct = Effect.fnUntraced(function*(kind: Kind, raw: unknown): Effect.fn.Return<Info, InvalidInput> {
  const input = yield* Schema.decodeUnknownEffect(Input, { errors: "all" })(dropUndefined(raw)).pipe(
    Effect.mapError((error) => invalid(schemaIssues(error, "Invoice.Input")))
  )
  const issues = check(kind, input)
  if (issues.length > 0) return yield* invalid(issues)
  return build(kind, input, yield* resolve(input))
})

/**
 * Read a plain object (an `Info` that went through JSON or was edited by hand) back into an `Info`.
 * Fails with `InvalidInput`, with the path of each bad field, instead of throwing.
 */
export const decode = (raw: unknown): Effect.Effect<Info, InvalidInput> =>
  Schema.decodeUnknownEffect(Info, { errors: "all" })(dropUndefined(raw)).pipe(
    Effect.mapError((error) => invalid(schemaIssues(error, "Invoice.Info")))
  )

/**
 * Build a simplified (B2C, reporting) invoice, credit note, debit note or
 * prepayment. Fails with `InvalidInput` listing every problem with its rule
 * id, path and fix. The uuid defaults to a random v4, the issue date and time
 * to now in Asia/Riyadh.
 *
 * @param input the invoice input
 * @returns the computed invoice
 */
export const simplified = (input: SimplifiedInput): Effect.Effect<Info, InvalidInput> => construct("simplified", input)

/**
 * Build a standard (B2B, clearance) invoice, credit note, debit note or
 * prepayment with the same defaults and checks as `simplified`, plus the
 * buyer and supply date rules.
 *
 * @param input the invoice input
 * @returns the computed invoice
 */
export const standard = (input: StandardInput): Effect.Effect<Info, InvalidInput> => construct("standard", input)

/**
 * Build an invoice from one union input, `{ kind, ...input }`. This is the
 * entry point for JSON, CLI and MCP callers; `simplified` and `standard` are
 * typed shortcuts over it.
 *
 * @param input the kind and the matching invoice input
 * @returns the computed invoice
 */
export const make = (input: MakeInput): Effect.Effect<Info, InvalidInput> => {
  const kind: unknown = (input as { readonly kind?: unknown }).kind
  if (kind !== "standard" && kind !== "simplified") {
    return Effect.fail(
      invalid([
        {
          code: "BR-KSA-06",
          category: "INPUT",
          severity: "error",
          message: `kind must be "standard" or "simplified", got ${String(kind)}`,
          fix: "Set kind to \"standard\" (B2B) or \"simplified\" (B2C)",
          path: ["kind"]
        }
      ])
    )
  }
  return construct(kind, input)
}

/**
 * Render an invoice as unsigned UBL 2.1 XML. Pure. The document has no
 * signature, QR or `ext:UBLExtensions` yet; the signer adds them. `icv` and
 * `pih` are written when set. Without a seller the supplier party is empty.
 *
 * @param info the computed invoice
 * @returns the XML document
 */
export const toXml = (info: Info): string => writeXml(info)

/**
 * QR tags 1-5 (seller name, VAT number, time, total, VAT) of an invoice that is not signed yet, as base64
 * TLV for `Qr.svg` / `Qr.png`. For a preview on the device before the server signs it: the QR for the
 * customer must be the signed one (`signed.qr`, tags 1-9 on simplified invoices). Fails with
 * `InvalidInput` when `seller` is not a valid seller.
 */
export const previewQr = (info: Info, seller: Seller): Effect.Effect<string, InvalidInput | XmlError> =>
  Effect.gen(function*() {
    const valid = yield* Schema.decodeUnknownEffect(SellerSchema, { errors: "all" })(dropUndefined(seller)).pipe(
      Effect.mapError((error) => invalid(schemaIssues(error, "Seller")))
    )
    const doc = yield* parseXml(writeXml(new Info({ ...info, seller: valid })))
    return Qr.encode(Qr.invoiceFields(doc))
  })
