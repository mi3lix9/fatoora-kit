/**
 * Read a UBL 2.1 invoice (unsigned, signed or ZATCA-cleared) into an `Info`.
 * Signature, QR and extension elements are ignored; ICV and PIH are kept.
 *
 * @internal
 */
import { DOMParser, type Element } from "@xmldom/xmldom"
import { Effect } from "effect"
import { XmlError } from "../Errors.js"
import * as D from "../internal/decimal.js"
import {
  type Adjustment,
  Info,
  type Line,
  type PaymentMeans,
  type Seller,
  type Vat,
  type VatBreakdown
} from "./Model.js"

const CAC = "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
const CBC = "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
const UBL = "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"

class Failure extends Error {}

function fail(message: string): never {
  throw new Failure(message)
}

/** Direct child elements with a local name in a namespace. */
const kids = (parent: Element | undefined, ns: string, local: string): Array<Element> => {
  const found: Array<Element> = []
  if (parent === undefined) return found
  for (let index = 0; index < parent.childNodes.length; index++) {
    const node = parent.childNodes.item(index)
    if (node !== null && node.nodeType === 1) {
      const element = node as Element
      if (element.localName === local && element.namespaceURI === ns) found.push(element)
    }
  }
  return found
}

const cac = (parent: Element | undefined, local: string): Element | undefined => kids(parent, CAC, local)[0]
const cbc = (parent: Element | undefined, local: string): Element | undefined => kids(parent, CBC, local)[0]

const text = (element: Element | undefined): string | undefined => {
  const value = element?.textContent?.trim()
  return value === undefined || value === "" ? undefined : value
}

const textOf = (parent: Element | undefined, local: string): string | undefined => text(cbc(parent, local))

const required = (value: string | undefined, what: string): string => value ?? fail(`missing ${what}`)

const amountText = (value: string | undefined, what: string): string => {
  const raw = required(value, what)
  try {
    return D.toFixed(D.parse(raw), 2)
  } catch {
    return fail(`${what} is not a number: "${raw}"`)
  }
}

const decimalText = (value: string | undefined, what: string, minScale: number): string => {
  const raw = required(value, what)
  try {
    return D.format(D.parse(raw), minScale)
  } catch {
    return fail(`${what} is not a number: "${raw}"`)
  }
}

const maybe = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: V }

const PAYMENT_MEANS: Record<string, PaymentMeans> = { "10": "cash", "30": "credit", "42": "bank-transfer", "48": "card" }

const SELLER_SCHEMES = new Set(["CRN", "MOM", "MLS", "700", "SAG", "OTH"])
const BUYER_SCHEMES = new Set(["TIN", "CRN", "MOM", "MLS", "700", "SAG", "NAT", "GCC", "IQA", "PAS", "OTH"])

const readVat = (category: Element | undefined, what: string): Vat => {
  const id = required(textOf(category, "ID"), `${what} VAT category`)
  if (id !== "S" && id !== "Z" && id !== "E" && id !== "O") fail(`${what} has unknown VAT category "${id}"`)
  const code = textOf(category, "TaxExemptionReasonCode")
  const reason = textOf(category, "TaxExemptionReason")
  return {
    category: id as Vat["category"],
    rate: decimalText(textOf(category, "Percent") ?? "0", `${what} VAT rate`, 0),
    ...maybe("exemptionCode", code as Vat["exemptionCode"]),
    ...maybe("exemptionReason", reason)
  }
}

const readAddress = (address: Element | undefined) => {
  if (address === undefined) return undefined
  return {
    ...maybe("street", textOf(address, "StreetName")),
    ...maybe("building", textOf(address, "BuildingNumber")),
    ...maybe("district", textOf(address, "CitySubdivisionName")),
    ...maybe("city", textOf(address, "CityName")),
    ...maybe("postalCode", textOf(address, "PostalZone")),
    ...maybe("additionalNumber", textOf(address, "PlotIdentification")),
    ...maybe("province", textOf(address, "CountrySubentity")),
    ...maybe("country", textOf(cac(address, "Country"), "IdentificationCode"))
  }
}

const readParty = (wrapper: Element | undefined) => {
  const party = cac(wrapper, "Party")
  if (party === undefined) return undefined
  const identification = cac(party, "PartyIdentification")
  const idElement = cbc(identification, "ID")
  return {
    id: idElement === undefined ? undefined : { scheme: idElement.getAttribute("schemeID") ?? "", value: required(text(idElement), "party ID") },
    address: readAddress(cac(party, "PostalAddress")),
    vatNumber: textOf(cac(party, "PartyTaxScheme"), "CompanyID"),
    name: textOf(cac(party, "PartyLegalEntity"), "RegistrationName")
  }
}

const readSeller = (wrapper: Element | undefined): Seller | undefined => {
  const party = readParty(wrapper)
  if (party === undefined || (party.name === undefined && party.vatNumber === undefined && party.address === undefined)) return undefined
  const a = party.address
  const address = {
    street: required(a?.street, "seller street"),
    building: required(a?.building, "seller building number"),
    district: required(a?.district, "seller district"),
    city: required(a?.city, "seller city"),
    postalCode: required(a?.postalCode, "seller postal code"),
    ...maybe("additionalNumber", a?.additionalNumber),
    ...maybe("province", a?.province),
    ...maybe("country", a?.country)
  }
  const id = party.id
  if (id !== undefined && !SELLER_SCHEMES.has(id.scheme)) fail(`unknown seller ID scheme "${id.scheme}"`)
  return {
    name: required(party.name, "seller name"),
    vatNumber: required(party.vatNumber, "seller VAT number"),
    address,
    ...(id === undefined
      ? {}
      : id.scheme === "CRN"
      ? { crn: id.value }
      : { otherId: { scheme: id.scheme as "MOM", value: id.value } })
  }
}

const readBuyer = (wrapper: Element | undefined): Info["buyer"] => {
  const party = readParty(wrapper)
  if (party === undefined) return undefined
  const id = party.id
  if (id !== undefined && !BUYER_SCHEMES.has(id.scheme)) fail(`unknown buyer ID scheme "${id.scheme}"`)
  const buyer = {
    ...maybe("name", party.name),
    ...maybe("vatNumber", party.vatNumber),
    ...(id === undefined ? {} : { otherId: { scheme: id.scheme as "TIN", value: id.value } }),
    ...maybe("address", party.address)
  }
  return Object.keys(buyer).length === 0 ? undefined : buyer
}

const readReference = (reference: Element | undefined) => ({
  number: required(textOf(reference, "ID"), "referenced invoice ID"),
  ...maybe("uuid", textOf(reference, "UUID")),
  ...maybe("issueDate", textOf(reference, "IssueDate")),
  ...maybe("issueTime", textOf(reference, "IssueTime"))
})

const readAdjustment = (element: Element, what: string) => ({
  amount: amountText(textOf(element, "Amount"), `${what} amount`),
  ...maybe("reason", textOf(element, "AllowanceChargeReason")),
  ...maybe("reasonCode", textOf(element, "AllowanceChargeReasonCode"))
})

const isCharge = (element: Element): boolean => textOf(element, "ChargeIndicator") === "true"

const readLine = (element: Element, breakdown: ReadonlyArray<VatBreakdown>): Line => {
  const id = required(textOf(element, "ID"), "line ID")
  const what = `line ${id}`
  const quantity = cbc(element, "InvoicedQuantity")
  const item = cac(element, "Item")
  const price = cac(element, "Price")
  const tax = cac(element, "TaxTotal")
  const reference = cac(element, "DocumentReference")
  const subtotal = cac(tax, "TaxSubtotal")
  const classified = readVat(cac(item, "ClassifiedTaxCategory"), what)
  const fromBreakdown = breakdown.find((row) => row.vat.category === classified.category && D.equals(D.parse(row.vat.rate), D.parse(classified.rate)))
  const vat: Vat =
    reference !== undefined && subtotal !== undefined
      ? readVat(cac(subtotal, "TaxCategory"), `${what} prepayment`)
      : fromBreakdown === undefined
      ? classified
      : { ...classified, ...maybe("exemptionCode", fromBreakdown.vat.exemptionCode), ...maybe("exemptionReason", fromBreakdown.vat.exemptionReason) }
  const adjustments = kids(element, CAC, "AllowanceCharge")
  const allowance = adjustments.find((a) => !isCharge(a))
  const charge = adjustments.find(isCharge)
  const priceDiscount = cac(price, "AllowanceCharge")
  return {
    id,
    name: required(textOf(item, "Name"), `${what} item name`),
    quantity: decimalText(text(quantity), `${what} quantity`, 2),
    unitCode: quantity?.getAttribute("unitCode") ?? "PCE",
    unitPrice: decimalText(textOf(price, "PriceAmount"), `${what} price`, 2),
    baseQuantity: decimalText(textOf(price, "BaseQuantity") ?? "1", `${what} base quantity`, 0),
    ...maybe("priceDiscount", priceDiscount === undefined ? undefined : decimalText(textOf(priceDiscount, "Amount"), `${what} price discount`, 2)),
    vat,
    ...(allowance === undefined ? {} : { allowance: readAdjustment(allowance, `${what} allowance`) }),
    ...(charge === undefined ? {} : { charge: readAdjustment(charge, `${what} charge`) }),
    netAmount: amountText(textOf(element, "LineExtensionAmount"), `${what} net amount`),
    vatAmount: amountText(textOf(tax, "TaxAmount"), `${what} VAT amount`),
    totalAmount: amountText(textOf(tax, "RoundingAmount"), `${what} amount with VAT`),
    ...maybe("sellerItemId", textOf(cac(item, "SellersItemIdentification"), "ID")),
    ...maybe("buyerItemId", textOf(cac(item, "BuyersItemIdentification"), "ID")),
    ...maybe("standardItemId", textOf(cac(item, "StandardItemIdentification"), "ID")),
    ...(reference === undefined
      ? {}
      : {
          prepayment: {
            ...readReference(reference),
            taxableAmount: amountText(textOf(subtotal, "TaxableAmount") ?? "0", `${what} prepayment taxable amount`),
            taxAmount: amountText(textOf(subtotal, "TaxAmount") ?? "0", `${what} prepayment tax amount`)
          }
        })
  }
}

const parseDocument = (xml: string): Info => {
  const problems: Array<string> = []
  let doc: ReturnType<DOMParser["parseFromString"]>
  try {
    doc = new DOMParser({
      onError: (level, message) => {
        if (level !== "warning") problems.push(message)
      }
    }).parseFromString(xml, "text/xml")
  } catch (cause) {
    return fail(`not well-formed XML: ${cause instanceof Error ? cause.message : String(cause)}`)
  }
  if (problems.length > 0) fail(`not well-formed XML: ${problems[0] ?? ""}`)
  const root = doc.documentElement
  if (root === null || root.localName !== "Invoice" || root.namespaceURI !== UBL) fail("the root element is not a UBL Invoice")
  const invoice = root

  const typeElement = cbc(invoice, "InvoiceTypeCode")
  const typeName = required(typeElement?.getAttribute("name") ?? undefined, "InvoiceTypeCode name")
  if (!/^0[12][01]{5}$/.test(typeName)) fail(`InvoiceTypeCode name "${typeName}" is not NNPNESB`)
  const typeCode = required(text(typeElement), "InvoiceTypeCode")
  const type = (
    { "388": "invoice", "381": "credit-note", "383": "debit-note", "386": "prepayment" } as Record<string, Info["type"] | undefined>
  )[typeCode] ?? fail(`unsupported InvoiceTypeCode ${typeCode}`)
  const bit = (index: number): boolean => typeName.charAt(index) === "1"

  // VAT breakdown and totals
  const taxTotals = kids(invoice, CAC, "TaxTotal")
  const detailed = taxTotals.find((total) => kids(total, CAC, "TaxSubtotal").length > 0) ?? taxTotals[0]
  const accounting = taxTotals.find((total) => total !== detailed)
  const breakdown: Array<VatBreakdown> = kids(detailed, CAC, "TaxSubtotal").map((row) => ({
    vat: readVat(cac(row, "TaxCategory"), "VAT breakdown"),
    taxableAmount: amountText(textOf(row, "TaxableAmount"), "VAT breakdown taxable amount"),
    taxAmount: amountText(textOf(row, "TaxAmount"), "VAT breakdown tax amount")
  }))
  const monetary = cac(invoice, "LegalMonetaryTotal") ?? fail("missing LegalMonetaryTotal")
  const optionalAmount = (local: string): string => (textOf(monetary, local) === undefined ? "0.00" : amountText(textOf(monetary, local), local))
  const vat = amountText(textOf(detailed, "TaxAmount"), "total VAT amount")
  const vatInSar = accounting === undefined ? vat : amountText(textOf(accounting, "TaxAmount"), "total VAT amount in SAR")

  const currency = required(textOf(invoice, "DocumentCurrencyCode"), "DocumentCurrencyCode")
  const exchangeRate =
    currency === "SAR" || D.isZero(D.parse(vat)) ? "1" : D.format(D.divRound(D.parse(vatInSar), D.parse(vat), 6), 0)

  const lines = kids(invoice, CAC, "InvoiceLine").map((line) => readLine(line, breakdown))
  if (lines.length === 0) fail("the invoice has no lines")

  const adjustments = (indicator: boolean): Array<Adjustment> =>
    kids(invoice, CAC, "AllowanceCharge")
      .filter((element) => isCharge(element) === indicator)
      .map((element, index) => ({
        ...readAdjustment(element, `document ${indicator ? "charge" : "allowance"} ${index + 1}`),
        vat: readVat(cac(element, "TaxCategory"), `document ${indicator ? "charge" : "allowance"} ${index + 1}`)
      }))

  const references = kids(invoice, CAC, "AdditionalDocumentReference")
  const reference = (id: string): Element | undefined => references.find((candidate) => textOf(candidate, "ID") === id)
  const icvText = textOf(reference("ICV"), "UUID")
  const pih = text(cbc(cac(reference("PIH"), "Attachment"), "EmbeddedDocumentBinaryObject"))

  const paymentMeans = cac(invoice, "PaymentMeans")
  const meansCode = textOf(paymentMeans, "PaymentMeansCode")
  const terms = textOf(cac(invoice, "PaymentTerms"), "Note")
  const account = textOf(cac(paymentMeans, "PayeeFinancialAccount"), "ID")
  const delivery = cac(invoice, "Delivery")
  const supplyStart = textOf(delivery, "ActualDeliveryDate")
  const supplyEnd = textOf(delivery, "LatestDeliveryDate")

  return new Info({
    kind: typeName.startsWith("01") ? "standard" : "simplified",
    type,
    number: required(textOf(invoice, "ID"), "invoice ID"),
    uuid: required(textOf(invoice, "UUID"), "UUID"),
    issueDate: required(textOf(invoice, "IssueDate"), "IssueDate"),
    issueTime: required(textOf(invoice, "IssueTime"), "IssueTime"),
    flags: { thirdParty: bit(2), nominal: bit(3), export: bit(4), summary: bit(5), selfBilled: bit(6) },
    currency,
    exchangeRate,
    ...maybe("seller", readSeller(cac(invoice, "AccountingSupplierParty"))),
    ...maybe("buyer", readBuyer(cac(invoice, "AccountingCustomerParty"))),
    original: kids(invoice, CAC, "BillingReference").map((ref) => readReference(cac(ref, "InvoiceDocumentReference"))),
    ...maybe("reason", textOf(paymentMeans, "InstructionNote")),
    ...(supplyStart !== undefined && supplyEnd !== undefined
      ? { supplyPeriod: { start: supplyStart, end: supplyEnd } }
      : supplyStart === undefined
      ? {}
      : { supplyDate: supplyStart }),
    lines: lines as [Line, ...Array<Line>],
    allowances: adjustments(false),
    charges: adjustments(true),
    vatBreakdown: breakdown,
    totals: {
      lineExtension: amountText(textOf(monetary, "LineExtensionAmount"), "LineExtensionAmount"),
      allowances: optionalAmount("AllowanceTotalAmount"),
      charges: optionalAmount("ChargeTotalAmount"),
      taxExclusive: amountText(textOf(monetary, "TaxExclusiveAmount"), "TaxExclusiveAmount"),
      vat,
      vatInSar,
      taxInclusive: amountText(textOf(monetary, "TaxInclusiveAmount"), "TaxInclusiveAmount"),
      prepaid: optionalAmount("PrepaidAmount"),
      rounding: optionalAmount("PayableRoundingAmount"),
      payable: amountText(textOf(monetary, "PayableAmount"), "PayableAmount")
    },
    ...(meansCode === undefined
      ? {}
      : { payment: { means: PAYMENT_MEANS[meansCode] ?? "other", ...maybe("terms", terms), ...maybe("account", account) } }),
    notes: kids(invoice, CBC, "Note").flatMap((note) => text(note) ?? []),
    ...maybe("orderReference", textOf(cac(invoice, "OrderReference"), "ID")),
    ...maybe("contractReference", textOf(cac(invoice, "ContractDocumentReference"), "ID")),
    ...(icvText === undefined ? {} : { icv: Number(icvText) }),
    ...maybe("pih", pih)
  })
}

/**
 * Parse a UBL 2.1 invoice, credit note or debit note into an `Info`. Works on
 * unsigned, signed and cleared XML; signature, QR and extensions are ignored.
 *
 * @param xml the invoice XML
 * @returns the invoice, or an `XmlError` saying what is wrong
 */
export const parse = (xml: string): Effect.Effect<Info, XmlError> =>
  Effect.try({
    try: () => parseDocument(xml),
    catch: (cause) =>
      new XmlError({
        message: cause instanceof Failure ? `Cannot read the invoice: ${cause.message}` : `Cannot read the invoice: ${String(cause)}`,
        cause
      })
  })
