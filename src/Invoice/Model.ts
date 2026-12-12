/**
 * The invoice data model: the input developers write (`Invoice.Input`) and the
 * normalized, fully computed invoice (`Invoice.Info`) that the XML writer,
 * validator, signer and PDF renderer all consume.
 *
 * CONTRACT FILE. Other modules depend on these shapes; change them only with
 * the owner's agreement.
 */
import { Schema } from "effect"
import { Issue } from "../Errors.js"

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

/** Decimal amount as a string ("14.00") or a number (converted exactly as written). */
export const AmountInput = Schema.Union([
  Schema.String.check(Schema.isPattern(/^-?\d+(\.\d+)?$/)),
  Schema.Finite
])
export type AmountInput = typeof AmountInput.Type

/** Normalized decimal string, no exponent, e.g. "14.00". */
export const Amount = Schema.String
export type Amount = string

/** Saudi VAT registration number: 15 digits, starts and ends with 3 (BR-KSA-39/40). */
export const VatNumber = Schema.String.check(Schema.isPattern(/^3\d{13}3$/))

/** `YYYY-MM-DD`, Gregorian (BR-KSA-F-01). */
export const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))
/** `HH:mm:ss`, local Saudi time. */
export const IsoTime = Schema.String.check(Schema.isPattern(/^\d{2}:\d{2}:\d{2}Z?$/))

/** Every part is optional: ZATCA only warns (BR-KSA-09/37/66) when the seller address is partial. */
export const Address = Schema.Struct({
  street: Schema.optionalKey(Schema.String),
  building: Schema.optionalKey(Schema.String), // BR-KSA-37: 4 digits
  district: Schema.optionalKey(Schema.String),
  city: Schema.optionalKey(Schema.String),
  postalCode: Schema.optionalKey(Schema.String), // BR-KSA-66: 5 digits
  additionalNumber: Schema.optionalKey(Schema.String),
  province: Schema.optionalKey(Schema.String),
  /** ISO 3166-1 alpha-2, default "SA". */
  country: Schema.optionalKey(Schema.String)
})
export type Address = typeof Address.Type

/** Seller "other ID" schemes (BR-KSA-08). */
export const SellerIdScheme = Schema.Literals(["CRN", "MOM", "MLS", "700", "SAG", "OTH"])
/** Buyer "other ID" schemes (BR-KSA-14). */
export const BuyerIdScheme = Schema.Literals(["TIN", "CRN", "MOM", "MLS", "700", "SAG", "NAT", "GCC", "IQA", "PAS", "OTH"])

export const Seller = Schema.Struct({
  name: Schema.String,
  vatNumber: VatNumber,
  /** Commercial registration (scheme CRN) unless `otherId` is given. */
  crn: Schema.optionalKey(Schema.String),
  otherId: Schema.optionalKey(Schema.Struct({ scheme: SellerIdScheme, value: Schema.String })),
  address: Address,
  /** For VAT groups: the group VAT number goes in the certificate, this is the member TIN. */
  groupVatNumber: Schema.optionalKey(VatNumber)
})
export type Seller = typeof Seller.Type

export const Buyer = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  vatNumber: Schema.optionalKey(VatNumber),
  otherId: Schema.optionalKey(Schema.Struct({ scheme: BuyerIdScheme, value: Schema.String })),
  address: Schema.optionalKey(Schema.Struct({
    street: Schema.optionalKey(Schema.String),
    building: Schema.optionalKey(Schema.String),
    district: Schema.optionalKey(Schema.String),
    city: Schema.optionalKey(Schema.String),
    postalCode: Schema.optionalKey(Schema.String),
    additionalNumber: Schema.optionalKey(Schema.String),
    province: Schema.optionalKey(Schema.String),
    country: Schema.optionalKey(Schema.String)
  }))
})
export type Buyer = typeof Buyer.Type

// ---------------------------------------------------------------------------
// VAT
// ---------------------------------------------------------------------------

/** VATEX exemption reason codes (codes.md). */
export const ExemptionCode = Schema.Literals([
  "VATEX-SA-29", "VATEX-SA-29-7", "VATEX-SA-30", // exempt
  "VATEX-SA-32", "VATEX-SA-33", "VATEX-SA-34-1", "VATEX-SA-34-2", "VATEX-SA-34-3", "VATEX-SA-34-4",
  "VATEX-SA-34-5", "VATEX-SA-35", "VATEX-SA-36", "VATEX-SA-EDU", "VATEX-SA-HEA", "VATEX-SA-MLTRY", // zero
  "VATEX-SA-OOS" // out of scope
])
export type ExemptionCode = typeof ExemptionCode.Type

/** S standard, Z zero rated, E exempt, O out of scope. */
export const VatCategory = Schema.Literals(["S", "Z", "E", "O"])
export type VatCategory = typeof VatCategory.Type

export const Vat = Schema.Struct({
  category: VatCategory,
  /** Percent as a decimal string, "15" for S, "0" otherwise. */
  rate: Amount,
  exemptionCode: Schema.optionalKey(ExemptionCode),
  exemptionReason: Schema.optionalKey(Schema.String)
})
export type Vat = typeof Vat.Type

// ---------------------------------------------------------------------------
// Input: what developers pass to Invoice.simplified / Invoice.standard
// ---------------------------------------------------------------------------

export const DocumentType = Schema.Literals(["invoice", "credit-note", "debit-note", "prepayment"])
export type DocumentType = typeof DocumentType.Type

export const Kind = Schema.Literals(["standard", "simplified"])
export type Kind = typeof Kind.Type

/** Allowance (discount) or charge, at document level or on a line. */
export const AdjustmentInput = Schema.Struct({
  amount: AmountInput,
  reason: Schema.optionalKey(Schema.String),
  /** UNCL5189 (allowance) / UNCL7161 (charge) code. */
  reasonCode: Schema.optionalKey(Schema.String),
  /** Document-level only; defaults to Vat.standard. */
  vat: Schema.optionalKey(Vat)
})
export type AdjustmentInput = typeof AdjustmentInput.Type

export const LineInput = Schema.Struct({
  /** Line id, default 1..n. */
  id: Schema.optionalKey(Schema.String),
  name: Schema.String,
  quantity: AmountInput,
  /** Net price per unit, VAT exclusive. */
  unitPrice: AmountInput,
  /** UN/ECE rec 20 unit code, default "PCE". */
  unitCode: Schema.optionalKey(Schema.String),
  /** Default Vat.standard (S 15%). */
  vat: Schema.optionalKey(Vat),
  discount: Schema.optionalKey(AdjustmentInput),
  charge: Schema.optionalKey(AdjustmentInput),
  /** Price discount on the gross unit price (BT-147). */
  priceDiscount: Schema.optionalKey(AmountInput),
  /** Base quantity the price applies to (BT-149), default 1. */
  baseQuantity: Schema.optionalKey(AmountInput),
  sellerItemId: Schema.optionalKey(Schema.String),
  buyerItemId: Schema.optionalKey(Schema.String),
  standardItemId: Schema.optionalKey(Schema.String)
})
export type LineInput = typeof LineInput.Type

/** Reference to an earlier invoice: credit/debit notes and prepayment deductions. */
export const InvoiceRef = Schema.Struct({
  number: Schema.String,
  uuid: Schema.optionalKey(Schema.String),
  issueDate: Schema.optionalKey(IsoDate),
  issueTime: Schema.optionalKey(IsoTime)
})
export type InvoiceRef = typeof InvoiceRef.Type

/** A prepayment invoice deducted on the final invoice (spec ch. 5). */
export const PrepaymentInput = Schema.Struct({
  invoice: InvoiceRef,
  /** Prepaid amount excluding VAT, per VAT category line. */
  amount: AmountInput,
  vat: Schema.optionalKey(Vat),
  /** Item name of the deduction line, default "Prepayment adjustment". */
  name: Schema.optionalKey(Schema.String)
})
export type PrepaymentInput = typeof PrepaymentInput.Type

/** UNCL4461 payment means. */
export const PaymentMeans = Schema.Literals(["cash", "credit", "bank-transfer", "card", "other"])
export type PaymentMeans = typeof PaymentMeans.Type

/** `means` as callers write it: a name, or the UNTDID 4461 code itself (10, 30, 42, 48 or 1 for other; BR-KSA-16). */
export const PaymentMeansInput = Schema.Literals([...PaymentMeans.literals, "10", "30", "42", "48", "1"])

/** One tender. `terms` (PaymentTerms) is invoice-wide: the first one given is written. */
export const PaymentInput = Schema.Struct({
  means: PaymentMeansInput,
  terms: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(Schema.String)
})
export type PaymentInput = typeof PaymentInput.Type

export const Payment = Schema.Struct({
  means: PaymentMeans,
  terms: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(Schema.String)
})
export type Payment = typeof Payment.Type

export const Flags = Schema.Struct({
  thirdParty: Schema.optionalKey(Schema.Boolean),
  nominal: Schema.optionalKey(Schema.Boolean),
  /** Standard only (BR-KSA-07). */
  export: Schema.optionalKey(Schema.Boolean),
  summary: Schema.optionalKey(Schema.Boolean),
  /** Standard only, not with export (BR-KSA-07). */
  selfBilled: Schema.optionalKey(Schema.Boolean)
})
export type Flags = typeof Flags.Type

export const Input = Schema.Struct({
  number: Schema.String,
  /** Default: generated v4 UUID. */
  uuid: Schema.optionalKey(Schema.String),
  /** Default: now (Clock), in Asia/Riyadh. */
  issueDate: Schema.optionalKey(IsoDate),
  issueTime: Schema.optionalKey(IsoTime),
  type: Schema.optionalKey(DocumentType),
  /** Credit/debit notes: the invoice being corrected (BR-KSA-56). */
  original: Schema.optionalKey(Schema.Union([InvoiceRef, Schema.Array(InvoiceRef)])),
  /** Credit/debit notes: why (BR-KSA-17, written to PaymentMeans/InstructionNote). */
  reason: Schema.optionalKey(Schema.String),
  flags: Schema.optionalKey(Flags),
  /** Document currency, default "SAR". Non-SAR needs a SAR exchange rate. */
  currency: Schema.optionalKey(Schema.Union([
    Schema.String,
    Schema.Struct({ code: Schema.String, rate: AmountInput })
  ])),
  /** Usually filled from the EGS when signing. */
  seller: Schema.optionalKey(Seller),
  /** Required on standard invoices. */
  buyer: Schema.optionalKey(Buyer),
  /** Actual delivery date (BT-72). Required on standard invoices (BR-KSA-15). */
  supplyDate: Schema.optionalKey(IsoDate),
  /** Summary invoices (BR-KSA-71/72) or continuous supplies. */
  supplyPeriod: Schema.optionalKey(Schema.Struct({ start: IsoDate, end: IsoDate })),
  lines: Schema.NonEmptyArray(LineInput),
  allowances: Schema.optionalKey(Schema.Array(AdjustmentInput)),
  charges: Schema.optionalKey(Schema.Array(AdjustmentInput)),
  prepayments: Schema.optionalKey(Schema.Array(PrepaymentInput)),
  /** Already paid amount (BT-113), excluding prepayment invoices. */
  paid: Schema.optionalKey(AmountInput),
  /** Payable rounding amount (BT-114). */
  rounding: Schema.optionalKey(AmountInput),
  /** One tender; the same as `payments: [payment]`. Give at most one of `payment` and `payments`. */
  payment: Schema.optionalKey(PaymentInput),
  /** A sale paid several ways: one PaymentMeans per distinct `means`, in this order. */
  payments: Schema.optionalKey(Schema.NonEmptyArray(PaymentInput)),
  /** Free text notes (BT-22). */
  notes: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Purchase order (BT-13) and contract (BT-12) references. */
  orderReference: Schema.optionalKey(Schema.String),
  contractReference: Schema.optionalKey(Schema.String)
})
export type Input = typeof Input.Type

// ---------------------------------------------------------------------------
// Info: normalized, every amount computed. Produced by the constructors and by
// Invoice.parse. All amounts are decimal strings with 2 fraction digits unless
// noted.
// ---------------------------------------------------------------------------

export const Line = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  quantity: Amount, // as given, up to 6 decimals
  unitCode: Schema.String,
  unitPrice: Amount, // net price (BT-146), as given
  baseQuantity: Amount,
  priceDiscount: Schema.optionalKey(Amount),
  vat: Vat,
  allowance: Schema.optionalKey(Schema.Struct({ amount: Amount, reason: Schema.optionalKey(Schema.String), reasonCode: Schema.optionalKey(Schema.String) })),
  charge: Schema.optionalKey(Schema.Struct({ amount: Amount, reason: Schema.optionalKey(Schema.String), reasonCode: Schema.optionalKey(Schema.String) })),
  /** BT-131 = qty × price / baseQty − allowance + charge. */
  netAmount: Amount,
  /** KSA-11 line VAT amount. */
  vatAmount: Amount,
  /** KSA-12 line amount with VAT. */
  totalAmount: Amount,
  sellerItemId: Schema.optionalKey(Schema.String),
  buyerItemId: Schema.optionalKey(Schema.String),
  standardItemId: Schema.optionalKey(Schema.String),
  /**
   * Set on prepayment-deduction lines (spec ch. 5): the prepayment invoice
   * reference (KSA-26/28/29) plus its VAT breakdown on this line, taxable
   * amount (KSA-31) and tax amount (KSA-32), in the document currency.
   */
  prepayment: Schema.optionalKey(Schema.Struct({
    ...InvoiceRef.fields,
    taxableAmount: Amount,
    taxAmount: Amount
  }))
})
export type Line = typeof Line.Type

export const Adjustment = Schema.Struct({
  amount: Amount,
  reason: Schema.optionalKey(Schema.String),
  reasonCode: Schema.optionalKey(Schema.String),
  vat: Vat
})
export type Adjustment = typeof Adjustment.Type

/** One VAT breakdown row (BG-23). */
export const VatBreakdown = Schema.Struct({
  vat: Vat,
  taxableAmount: Amount,
  taxAmount: Amount
})
export type VatBreakdown = typeof VatBreakdown.Type

export const Totals = Schema.Struct({
  lineExtension: Amount, // BT-106
  allowances: Amount, // BT-107
  charges: Amount, // BT-108
  taxExclusive: Amount, // BT-109
  vat: Amount, // BT-110, document currency
  vatInSar: Amount, // BT-111, SAR
  taxInclusive: Amount, // BT-112
  prepaid: Amount, // BT-113
  rounding: Amount, // BT-114
  payable: Amount // BT-115
})
export type Totals = typeof Totals.Type

export class Info extends Schema.Class<Info>("fatoora-kit/Invoice/Info")({
  kind: Kind,
  type: DocumentType,
  number: Schema.String,
  uuid: Schema.String,
  issueDate: IsoDate,
  issueTime: IsoTime,
  flags: Schema.Struct({
    thirdParty: Schema.Boolean,
    nominal: Schema.Boolean,
    export: Schema.Boolean,
    summary: Schema.Boolean,
    selfBilled: Schema.Boolean
  }),
  currency: Schema.String,
  /** SAR per 1 unit of `currency`; "1" for SAR. */
  exchangeRate: Amount,
  seller: Schema.optionalKey(Seller),
  buyer: Schema.optionalKey(Buyer),
  original: Schema.Array(InvoiceRef),
  reason: Schema.optionalKey(Schema.String),
  supplyDate: Schema.optionalKey(IsoDate),
  supplyPeriod: Schema.optionalKey(Schema.Struct({ start: IsoDate, end: IsoDate })),
  lines: Schema.NonEmptyArray(Line),
  allowances: Schema.Array(Adjustment),
  charges: Schema.Array(Adjustment),
  vatBreakdown: Schema.Array(VatBreakdown),
  totals: Totals,
  /** Distinct tenders in payment order; empty when none was given. */
  payments: Schema.Array(Payment),
  notes: Schema.Array(Schema.String),
  orderReference: Schema.optionalKey(Schema.String),
  contractReference: Schema.optionalKey(Schema.String),
  /** Chain fields, set by `egs.sign`. */
  icv: Schema.optionalKey(Schema.Int),
  pih: Schema.optionalKey(Schema.String)
}) {}

// ---------------------------------------------------------------------------
// Signed / cleared results
// ---------------------------------------------------------------------------

/** An invoice signed by an EGS: ready to hand out (simplified) or clear (standard). */
export class Signed extends Schema.Class<Signed>("fatoora-kit/Invoice/Signed")({
  invoice: Info,
  /** Signed UBL XML (UTF-8 string). */
  xml: Schema.String,
  /** Base64 SHA-256 invoice hash: the next invoice's PIH. */
  hash: Schema.String,
  /** Base64 TLV QR payload. */
  qr: Schema.String,
  egsId: Schema.String
}) {}

/** ZATCA's answer to reporting or clearance. */
export class Submitted extends Schema.Class<Submitted>("fatoora-kit/Invoice/Submitted")({
  status: Schema.Literals(["REPORTED", "CLEARED", "ACCEPTED_WITH_WARNINGS", "ALREADY_SUBMITTED"]),
  /** HTTP status: 200, 202 (warnings), 208/409 (already submitted). */
  httpStatus: Schema.Number,
  warnings: Schema.Array(Issue),
  /** Clearance only: the ZATCA-stamped XML, which is the legal invoice. */
  clearedXml: Schema.optionalKey(Schema.String),
  /** Clearance only: QR taken from the cleared XML. */
  clearedQr: Schema.optionalKey(Schema.String)
}) {}
