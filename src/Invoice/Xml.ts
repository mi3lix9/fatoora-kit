/**
 * `Info` to unsigned UBL 2.1 XML.
 *
 * The element order follows the UBL 2.1 `Invoice` XSD. The output has no
 * `ext:UBLExtensions`, no `cac:Signature` and no QR reference: the signer
 * inserts `ext:UBLExtensions` as the first child of `Invoice`, the QR
 * `AdditionalDocumentReference` right after the PIH one, and `cac:Signature`
 * right before `cac:AccountingSupplierParty`.
 *
 * @internal
 */
import * as D from "../internal/decimal.js"
import type { Info, Line } from "./Model.js"

interface Node {
  readonly name: string
  readonly attrs?: ReadonlyArray<readonly [string, string]>
  readonly text?: string
  readonly children?: ReadonlyArray<Node>
}

type Maybe<A> = A | undefined | false

const escapeText = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

const escapeAttr = (value: string): string => escapeText(value).replace(/"/g, "&quot;")

/** A leaf element with text. */
const leaf = (name: string, text: string, attrs?: ReadonlyArray<readonly [string, string]>): Node => ({
  name,
  text,
  ...(attrs === undefined ? {} : { attrs })
})

/** A group element; `undefined` and `false` children are dropped. */
const group = (name: string, children: ReadonlyArray<Maybe<Node>>): Node => ({
  name,
  children: children.filter((child): child is Node => child !== undefined && child !== false)
})

const amount = (name: string, value: string, currency: string): Node => leaf(name, value, [["currencyID", currency]])

const serialize = (node: Node, depth: number): string => {
  const pad = "    ".repeat(depth)
  const attrs = (node.attrs ?? []).map(([key, value]) => ` ${key}="${escapeAttr(value)}"`).join("")
  if (node.text !== undefined) return `${pad}<${node.name}${attrs}>${escapeText(node.text)}</${node.name}>`
  const children = node.children ?? []
  if (children.length === 0) return `${pad}<${node.name}${attrs}/>`
  return `${pad}<${node.name}${attrs}>\n${children.map((child) => serialize(child, depth + 1)).join("\n")}\n${pad}</${node.name}>`
}

const TYPE_CODES = { invoice: "388", "credit-note": "381", "debit-note": "383", prepayment: "386" } as const

const PAYMENT_CODES = { cash: "10", credit: "30", "bank-transfer": "42", card: "48", other: "1" } as const

const typeName = (info: Info): string => {
  const f = info.flags
  const bit = (value: boolean): string => (value ? "1" : "0")
  return `${info.kind === "standard" ? "01" : "02"}${bit(f.thirdParty)}${bit(f.nominal)}${bit(f.export)}${bit(f.summary)}${bit(f.selfBilled)}`
}

/** A rate with at least two fraction digits: `15` becomes `15.00`, `7.5` becomes `7.50`. */
const percent = (rate: string): string => {
  const [int = "0", frac = ""] = rate.split(".")
  return `${int}.${frac.padEnd(2, "0")}`
}

const taxCategory = (
  name: string,
  vat: Info["lines"][number]["vat"],
  withReason: boolean
): Node =>
  group(name, [
    leaf("cbc:ID", vat.category),
    leaf("cbc:Percent", percent(vat.rate)),
    withReason && vat.exemptionCode !== undefined && leaf("cbc:TaxExemptionReasonCode", vat.exemptionCode),
    withReason && vat.exemptionReason !== undefined && leaf("cbc:TaxExemptionReason", vat.exemptionReason),
    group("cac:TaxScheme", [leaf("cbc:ID", "VAT")])
  ])

const party = (
  info: Info,
  who: "seller" | "buyer"
): Node => {
  const wrapper = who === "seller" ? "cac:AccountingSupplierParty" : "cac:AccountingCustomerParty"
  const data = who === "seller" ? info.seller : info.buyer
  if (data === undefined) return group(wrapper, [])
  const seller = who === "seller" ? info.seller : undefined
  const identification =
    seller === undefined
      ? data.otherId
      : seller.otherId ?? (seller.crn === undefined ? undefined : { scheme: "CRN", value: seller.crn })
  const a = data.address
  return group(wrapper, [
    group("cac:Party", [
      identification !== undefined && group("cac:PartyIdentification", [leaf("cbc:ID", identification.value, [["schemeID", identification.scheme]])]),
      a !== undefined &&
        group("cac:PostalAddress", [
          a.street !== undefined && leaf("cbc:StreetName", a.street),
          a.building !== undefined && leaf("cbc:BuildingNumber", a.building),
          a.additionalNumber !== undefined && leaf("cbc:PlotIdentification", a.additionalNumber),
          a.district !== undefined && leaf("cbc:CitySubdivisionName", a.district),
          a.city !== undefined && leaf("cbc:CityName", a.city),
          a.postalCode !== undefined && leaf("cbc:PostalZone", a.postalCode),
          a.province !== undefined && leaf("cbc:CountrySubentity", a.province),
          group("cac:Country", [leaf("cbc:IdentificationCode", a.country ?? "SA")])
        ]),
      data.vatNumber !== undefined &&
        group("cac:PartyTaxScheme", [leaf("cbc:CompanyID", data.vatNumber), group("cac:TaxScheme", [leaf("cbc:ID", "VAT")])]),
      data.name !== undefined && group("cac:PartyLegalEntity", [leaf("cbc:RegistrationName", data.name)])
    ])
  ])
}

const documentAdjustment = (indicator: boolean, a: Info["allowances"][number], currency: string): Node =>
  group("cac:AllowanceCharge", [
    leaf("cbc:ChargeIndicator", String(indicator)),
    a.reasonCode !== undefined && leaf("cbc:AllowanceChargeReasonCode", a.reasonCode),
    a.reason !== undefined && leaf("cbc:AllowanceChargeReason", a.reason),
    amount("cbc:Amount", a.amount, currency),
    taxCategory("cac:TaxCategory", a.vat, true)
  ])

const lineAdjustment = (
  indicator: boolean,
  a: NonNullable<Line["allowance"]>,
  currency: string
): Node =>
  group("cac:AllowanceCharge", [
    leaf("cbc:ChargeIndicator", String(indicator)),
    a.reasonCode !== undefined && leaf("cbc:AllowanceChargeReasonCode", a.reasonCode),
    a.reason !== undefined && leaf("cbc:AllowanceChargeReason", a.reason),
    amount("cbc:Amount", a.amount, currency)
  ])

const subtotal = (taxable: string, tax: string, vat: Line["vat"], currency: string): Node =>
  group("cac:TaxSubtotal", [
    amount("cbc:TaxableAmount", taxable, currency),
    amount("cbc:TaxAmount", tax, currency),
    taxCategory("cac:TaxCategory", vat, true)
  ])

const invoiceLine = (line: Line, currency: string): Node => {
  const p = line.prepayment
  const priceDiscount = line.priceDiscount
  return group("cac:InvoiceLine", [
    leaf("cbc:ID", line.id),
    leaf("cbc:InvoicedQuantity", line.quantity, [["unitCode", line.unitCode]]),
    amount("cbc:LineExtensionAmount", line.netAmount, currency),
    p !== undefined &&
      group("cac:DocumentReference", [
        leaf("cbc:ID", p.number),
        p.uuid !== undefined && leaf("cbc:UUID", p.uuid),
        p.issueDate !== undefined && leaf("cbc:IssueDate", p.issueDate),
        p.issueTime !== undefined && leaf("cbc:IssueTime", p.issueTime),
        leaf("cbc:DocumentTypeCode", "386")
      ]),
    line.allowance !== undefined && lineAdjustment(false, line.allowance, currency),
    line.charge !== undefined && lineAdjustment(true, line.charge, currency),
    group("cac:TaxTotal", [
      amount("cbc:TaxAmount", line.vatAmount, currency),
      amount("cbc:RoundingAmount", line.totalAmount, currency),
      p !== undefined && subtotal(p.taxableAmount, p.taxAmount, line.vat, currency)
    ]),
    group("cac:Item", [
      leaf("cbc:Name", line.name),
      line.buyerItemId !== undefined && group("cac:BuyersItemIdentification", [leaf("cbc:ID", line.buyerItemId)]),
      line.sellerItemId !== undefined && group("cac:SellersItemIdentification", [leaf("cbc:ID", line.sellerItemId)]),
      line.standardItemId !== undefined &&
        group("cac:StandardItemIdentification", [leaf("cbc:ID", line.standardItemId, [["schemeID", "GTIN"]])]),
      taxCategory("cac:ClassifiedTaxCategory", line.vat, false)
    ]),
    group("cac:Price", [
      amount("cbc:PriceAmount", line.unitPrice, currency),
      line.baseQuantity !== "1" && leaf("cbc:BaseQuantity", line.baseQuantity, [["unitCode", line.unitCode]]),
      priceDiscount !== undefined &&
        group("cac:AllowanceCharge", [
          leaf("cbc:ChargeIndicator", "false"),
          amount("cbc:Amount", priceDiscount, currency),
          amount("cbc:BaseAmount", D.format(D.add(D.parse(line.unitPrice), D.parse(priceDiscount)), 2), currency)
        ])
    ])
  ])
}

/**
 * Render an `Info` as unsigned UBL 2.1 XML.
 *
 * Without a seller the supplier party is written empty; the EGS fills the
 * seller before signing.
 *
 * @param info the computed invoice
 * @returns the XML document as a string
 */
export const toXml = (info: Info): string => {
  const currency = info.currency
  const t = info.totals
  const isNote = info.type === "credit-note" || info.type === "debit-note"
  const hasPrepayment = info.lines.some((line) => line.prepayment !== undefined)
  const paymentCode = info.payment === undefined ? undefined : PAYMENT_CODES[info.payment.means]

  const root: Node = {
    name: "Invoice",
    attrs: [
      ["xmlns", "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"],
      ["xmlns:cac", "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"],
      ["xmlns:cbc", "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"],
      ["xmlns:ext", "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2"]
    ],
    children: [
      leaf("cbc:ProfileID", "reporting:1.0"),
      leaf("cbc:ID", info.number),
      leaf("cbc:UUID", info.uuid),
      leaf("cbc:IssueDate", info.issueDate),
      leaf("cbc:IssueTime", info.issueTime),
      leaf("cbc:InvoiceTypeCode", TYPE_CODES[info.type], [["name", typeName(info)]]),
      ...info.notes.map((note) => leaf("cbc:Note", note)),
      leaf("cbc:DocumentCurrencyCode", currency),
      leaf("cbc:TaxCurrencyCode", "SAR"),
      info.orderReference !== undefined && group("cac:OrderReference", [leaf("cbc:ID", info.orderReference)]),
      ...info.original.map((ref) =>
        group("cac:BillingReference", [
          group("cac:InvoiceDocumentReference", [
            leaf("cbc:ID", ref.number),
            ref.uuid !== undefined && leaf("cbc:UUID", ref.uuid),
            ref.issueDate !== undefined && leaf("cbc:IssueDate", ref.issueDate),
            ref.issueTime !== undefined && leaf("cbc:IssueTime", ref.issueTime)
          ])
        ])
      ),
      info.contractReference !== undefined && group("cac:ContractDocumentReference", [leaf("cbc:ID", info.contractReference)]),
      info.icv !== undefined && group("cac:AdditionalDocumentReference", [leaf("cbc:ID", "ICV"), leaf("cbc:UUID", String(info.icv))]),
      info.pih !== undefined &&
        group("cac:AdditionalDocumentReference", [
          leaf("cbc:ID", "PIH"),
          group("cac:Attachment", [leaf("cbc:EmbeddedDocumentBinaryObject", info.pih, [["mimeCode", "text/plain"]])])
        ]),
      party(info, "seller"),
      party(info, "buyer"),
      (info.supplyPeriod !== undefined || info.supplyDate !== undefined) &&
        group("cac:Delivery", [
          leaf("cbc:ActualDeliveryDate", info.supplyPeriod?.start ?? info.supplyDate ?? ""),
          info.supplyPeriod !== undefined && leaf("cbc:LatestDeliveryDate", info.supplyPeriod.end)
        ]),
      paymentCode !== undefined &&
        group("cac:PaymentMeans", [
          leaf("cbc:PaymentMeansCode", paymentCode),
          isNote && info.reason !== undefined && leaf("cbc:InstructionNote", info.reason),
          info.payment?.account !== undefined && group("cac:PayeeFinancialAccount", [leaf("cbc:ID", info.payment.account)])
        ]),
      info.payment?.terms !== undefined && group("cac:PaymentTerms", [leaf("cbc:Note", info.payment.terms)]),
      ...info.allowances.map((a) => documentAdjustment(false, a, currency)),
      ...info.charges.map((c) => documentAdjustment(true, c, currency)),
      group("cac:TaxTotal", [amount("cbc:TaxAmount", t.vatInSar, "SAR")]),
      group("cac:TaxTotal", [
        amount("cbc:TaxAmount", t.vat, currency),
        ...info.vatBreakdown.map((row) => subtotal(row.taxableAmount, row.taxAmount, row.vat, currency))
      ]),
      group("cac:LegalMonetaryTotal", [
        amount("cbc:LineExtensionAmount", t.lineExtension, currency),
        amount("cbc:TaxExclusiveAmount", t.taxExclusive, currency),
        amount("cbc:TaxInclusiveAmount", t.taxInclusive, currency),
        info.allowances.length > 0 && amount("cbc:AllowanceTotalAmount", t.allowances, currency),
        info.charges.length > 0 && amount("cbc:ChargeTotalAmount", t.charges, currency),
        (hasPrepayment || t.prepaid !== "0.00") && amount("cbc:PrepaidAmount", t.prepaid, currency),
        t.rounding !== "0.00" && amount("cbc:PayableRoundingAmount", t.rounding, currency),
        amount("cbc:PayableAmount", t.payable, currency)
      ]),
      ...info.lines.map((line) => invoiceLine(line, currency))
    ].filter((child): child is Node => child !== undefined && child !== false)
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serialize(root, 0)}`
}
