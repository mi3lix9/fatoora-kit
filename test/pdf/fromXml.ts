/**
 * Test helper: read an official signed sample XML into a `Signed` (and the
 * `Submitted` that clearance would return). The invoice parser is another slice,
 * so this reads only what the PDF needs.
 */
import { DOMParser, type Element as XmlElement } from "@xmldom/xmldom"
import { readFileSync } from "node:fs"
import { Info, Signed, Submitted } from "../../src/Invoice/Model.js"

type El = XmlElement

const children = (el: El, name: string): Array<El> =>
  Array.from(el.childNodes).filter((n): n is El => n.nodeType === 1 && n.nodeName === name)
const child = (el: El | undefined, ...path: Array<string>): El | undefined =>
  path.reduce<El | undefined>((cur, name) => (cur === undefined ? undefined : children(cur, name)[0]), el)
const textOf = (el: El | undefined): string | undefined => el?.textContent?.trim() || undefined

/** "15.00" -> "15", "0.00" -> "0". */
const rate = (s: string | undefined): string => String(Number(s ?? "0"))
/** Pad to two fraction digits. */
const fix2 = (s: string | undefined): string => {
  if (s === undefined) return "0.00"
  const [i, f = ""] = s.split(".")
  return f.length >= 2 ? s : `${i}.${f.padEnd(2, "0")}`
}
const strip = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

const MEANS: Record<string, string> = { "10": "cash", "30": "credit", "42": "bank-transfer", "58": "bank-transfer", "48": "card" }

const party = (root: El, wrapper: string) => {
  const p = child(root, wrapper, "cac:Party")
  const addr = child(p, "cac:PostalAddress")
  const id = child(p, "cac:PartyIdentification", "cbc:ID")
  return strip({
    name: textOf(child(p, "cac:PartyLegalEntity", "cbc:RegistrationName")),
    vatNumber: textOf(child(p, "cac:PartyTaxScheme", "cbc:CompanyID")),
    otherId: id !== undefined ? { scheme: id.getAttribute("schemeID") ?? "OTH", value: textOf(id)! } : undefined,
    address:
      addr !== undefined
        ? strip({
            street: textOf(child(addr, "cbc:StreetName")),
            building: textOf(child(addr, "cbc:BuildingNumber")),
            district: textOf(child(addr, "cbc:CitySubdivisionName")),
            city: textOf(child(addr, "cbc:CityName")),
            postalCode: textOf(child(addr, "cbc:PostalZone")),
            country: textOf(child(addr, "cac:Country", "cbc:IdentificationCode"))
          })
        : undefined
  })
}

const vatOf = (cat: El | undefined) =>
  strip({
    category: textOf(child(cat, "cbc:ID")) ?? "S",
    rate: rate(textOf(child(cat, "cbc:Percent"))),
    exemptionCode: textOf(child(cat, "cbc:TaxExemptionReasonCode")),
    exemptionReason: textOf(child(cat, "cbc:TaxExemptionReason"))
  })

export const readSample = (path: string): string => readFileSync(new URL(`../fixtures/sdk/${path}`, import.meta.url), "utf8")

export const signedFromXml = (xml: string): Signed => {
  const root = new DOMParser().parseFromString(xml, "text/xml").documentElement!
  const typeEl = child(root, "cbc:InvoiceTypeCode")!
  const flagBits = typeEl.getAttribute("name") ?? "0200000"
  const code = textOf(typeEl)
  const currency = textOf(child(root, "cbc:DocumentCurrencyCode")) ?? "SAR"
  const taxTotals = children(root, "cac:TaxTotal")
  const vatSar = textOf(child(taxTotals[0], "cbc:TaxAmount")) ?? "0"
  const detail = taxTotals[taxTotals.length - 1]!
  const vatDoc = textOf(child(detail, "cbc:TaxAmount")) ?? "0"
  const monetary = child(root, "cac:LegalMonetaryTotal")!
  const m = (name: string) => textOf(child(monetary, name))
  const delivery = child(root, "cac:Delivery")
  const supplyStart = textOf(child(delivery, "cbc:ActualDeliveryDate"))
  const supplyEnd = textOf(child(delivery, "cbc:LatestDeliveryDate"))

  const lines = children(root, "cac:InvoiceLine").map((l) => {
    const ref = child(l, "cac:DocumentReference")
    const allowance = children(l, "cac:AllowanceCharge").find((a) => textOf(child(a, "cbc:ChargeIndicator")) === "false")
    return strip({
      id: textOf(child(l, "cbc:ID"))!,
      name: textOf(child(l, "cac:Item", "cbc:Name"))!,
      quantity: textOf(child(l, "cbc:InvoicedQuantity"))!,
      unitCode: child(l, "cbc:InvoicedQuantity")!.getAttribute("unitCode") ?? "PCE",
      unitPrice: textOf(child(l, "cac:Price", "cbc:PriceAmount"))!,
      baseQuantity: textOf(child(l, "cac:Price", "cbc:BaseQuantity")) ?? "1",
      vat: vatOf(child(l, "cac:Item", "cac:ClassifiedTaxCategory")),
      allowance: allowance !== undefined ? strip({ amount: fix2(textOf(child(allowance, "cbc:Amount"))), reason: textOf(child(allowance, "cbc:AllowanceChargeReason")) }) : undefined,
      netAmount: fix2(textOf(child(l, "cbc:LineExtensionAmount"))),
      vatAmount: fix2(textOf(child(l, "cac:TaxTotal", "cbc:TaxAmount"))),
      totalAmount: fix2(textOf(child(l, "cac:TaxTotal", "cbc:RoundingAmount"))),
      prepayment: ref !== undefined ? strip({ number: textOf(child(ref, "cbc:ID"))!, uuid: textOf(child(ref, "cbc:UUID")), issueDate: textOf(child(ref, "cbc:IssueDate")) }) : undefined
    })
  })

  const adjustments = (charge: boolean) =>
    children(root, "cac:AllowanceCharge")
      .filter((a) => (textOf(child(a, "cbc:ChargeIndicator")) === "true") === charge)
      .map((a) =>
        strip({
          amount: fix2(textOf(child(a, "cbc:Amount"))),
          reason: textOf(child(a, charge ? "cbc:AllowanceChargeReason" : "cbc:AllowanceChargeReason")),
          vat: vatOf(child(a, "cac:TaxCategory"))
        })
      )

  const original = children(root, "cac:BillingReference").map((r) => ({ number: textOf(child(r, "cac:InvoiceDocumentReference", "cbc:ID"))! }))
  const means = textOf(child(root, "cac:PaymentMeans", "cbc:PaymentMeansCode"))
  const qrRef = children(root, "cac:AdditionalDocumentReference").find((r) => textOf(child(r, "cbc:ID")) === "QR")

  const info = new Info(
    strip({
      kind: flagBits.startsWith("01") ? "standard" : "simplified",
      type: ({ "388": "invoice", "381": "credit-note", "383": "debit-note", "386": "prepayment" } as Record<string, string>)[code ?? "388"],
      number: textOf(child(root, "cbc:ID"))!,
      uuid: textOf(child(root, "cbc:UUID"))!,
      issueDate: textOf(child(root, "cbc:IssueDate"))!,
      issueTime: textOf(child(root, "cbc:IssueTime"))!,
      flags: {
        thirdParty: flagBits[2] === "1",
        nominal: flagBits[3] === "1",
        export: flagBits[4] === "1",
        summary: flagBits[5] === "1",
        selfBilled: flagBits[6] === "1"
      },
      currency,
      exchangeRate: currency === "SAR" ? "1" : (Number(vatSar) / Number(vatDoc)).toFixed(2),
      seller: party(root, "cac:AccountingSupplierParty"),
      buyer: party(root, "cac:AccountingCustomerParty"),
      original,
      reason: textOf(child(root, "cac:PaymentMeans", "cbc:InstructionNote")),
      supplyDate: supplyStart,
      supplyPeriod: supplyEnd !== undefined && supplyEnd !== supplyStart && supplyStart !== undefined ? { start: supplyStart, end: supplyEnd } : undefined,
      lines,
      allowances: adjustments(false),
      charges: adjustments(true),
      vatBreakdown: children(detail, "cac:TaxSubtotal").map((s) => ({
        vat: vatOf(child(s, "cac:TaxCategory")),
        taxableAmount: fix2(textOf(child(s, "cbc:TaxableAmount"))),
        taxAmount: fix2(textOf(child(s, "cbc:TaxAmount")))
      })),
      totals: {
        lineExtension: fix2(m("cbc:LineExtensionAmount")),
        allowances: fix2(m("cbc:AllowanceTotalAmount")),
        charges: fix2(m("cbc:ChargeTotalAmount")),
        taxExclusive: fix2(m("cbc:TaxExclusiveAmount")),
        vat: fix2(vatDoc),
        vatInSar: fix2(vatSar),
        taxInclusive: fix2(m("cbc:TaxInclusiveAmount")),
        prepaid: fix2(m("cbc:PrepaidAmount")),
        rounding: fix2(m("cbc:PayableRoundingAmount")),
        payable: fix2(m("cbc:PayableAmount"))
      },
      payment: means !== undefined ? { means: MEANS[means] ?? "other" } : undefined,
      notes: children(root, "cbc:Note").map((n) => textOf(n)!),
      orderReference: textOf(child(root, "cac:OrderReference", "cbc:ID"))
    }) as never
  )
  return new Signed({
    invoice: info,
    xml,
    hash: textOf(child(root, "cac:Signature")) ?? "hash",
    qr: textOf(child(qrRef, "cac:Attachment", "cbc:EmbeddedDocumentBinaryObject"))!,
    egsId: "test"
  })
}

/** What clearance would return for a standard sample: the same XML, as cleared. */
export const clearedOf = (signed: Signed): Submitted =>
  new Submitted({ status: "CLEARED", httpStatus: 200, warnings: [], clearedXml: signed.xml, clearedQr: signed.qr })
