/** The PDFs the proof is run on: built from official sample XML plus hand-edited variants. */
import { readFileSync } from "node:fs"
import { Effect } from "effect"
import { Info, type Line, Signed } from "../../src/Invoice/Model.js"
import * as Pdf from "../../src/Pdf/index.js"
import { readSample } from "../crypto/samples.js"
import { clearedOf, signedFromXml } from "./fromXml.js"

const logo = new Uint8Array(readFileSync(new URL("../fixtures/pdf/logo.png", import.meta.url)))

const arabic: Pdf.ArabicOptions = {
  seller: {
    name: "شركة توريد التكنولوجيا بأقصى سرعة المحدودة",
    address: { street: "الأمير سلطان", district: "المربع", city: "الرياض" }
  },
  buyer: { name: "شركة نماذج فاتورة المحدودة", address: { street: "صلاح الدين", district: "المروج", city: "الرياض" } },
  lines: { "1": "منتج تجريبي رقم واحد", "2": "خدمة استشارية" }
}

const withInfo = (signed: Signed, patch: Partial<ConstructorParameters<typeof Info>[0]>): Signed =>
  new Signed({ ...signed, invoice: new Info({ ...signed.invoice, ...patch } as never) })

/** Mixed VAT categories on the foreign-currency prepayment sample. */
const mixedVat = (): Signed => {
  const base = signedFromXml(readSample("Standard/Invoice/Advance Payment adjustments with foreign currency invoice.xml"))
  const extra = (id: string, name: string, vat: Line["vat"]): Line => ({
    id,
    name,
    quantity: "2.000000",
    unitCode: "PCE",
    unitPrice: "100.00",
    baseQuantity: "1",
    vat,
    netAmount: "200.00",
    vatAmount: "0.00",
    totalAmount: "200.00"
  })
  const lines = [
    ...base.invoice.lines,
    extra("3", "Exported spare parts | قطع غيار مصدرة", { category: "Z", rate: "0", exemptionCode: "VATEX-SA-32", exemptionReason: "Export of goods" }),
    extra("4", "Residential rent | إيجار سكني", { category: "E", rate: "0", exemptionCode: "VATEX-SA-29-7", exemptionReason: "Life insurance" })
  ] as unknown as Info["lines"]
  return withInfo(base, {
    lines,
    vatBreakdown: [
      ...base.invoice.vatBreakdown,
      { vat: { category: "Z", rate: "0", exemptionCode: "VATEX-SA-32", exemptionReason: "Export of goods" }, taxableAmount: "200.00", taxAmount: "0.00" },
      { vat: { category: "E", rate: "0", exemptionCode: "VATEX-SA-29-7", exemptionReason: "Life insurance" }, taxableAmount: "200.00", taxAmount: "0.00" }
    ]
  })
}

/** 60 lines (long names included) so the table runs over several pages. */
const sixtyLines = (): Signed => {
  const base = signedFromXml(readSample("Standard/Invoice/Standard_Invoice.xml"))
  const lines = Array.from({ length: 60 }, (_, i): Line => ({
    id: String(i + 1),
    name: i % 7 === 0 ? `Heavy duty industrial widget assembly kit, type ${i + 1}, with extended warranty and on-site installation | طقم تجميع صناعي ثقيل رقم ${i + 1}` : `Item ${i + 1} | صنف ${i + 1}`,
    quantity: "1",
    unitCode: "PCE",
    unitPrice: "10.00",
    baseQuantity: "1",
    vat: { category: "S", rate: "15" },
    netAmount: "10.00",
    vatAmount: "1.50",
    totalAmount: "11.50"
  }))
  return withInfo(base, {
    lines: lines as unknown as Info["lines"],
    vatBreakdown: [{ vat: { category: "S", rate: "15" }, taxableAmount: "600.00", taxAmount: "90.00" }],
    totals: { lineExtension: "600.00", allowances: "0.00", charges: "0.00", taxExclusive: "600.00", vat: "90.00", vatInSar: "90.00", taxInclusive: "690.00", prepaid: "0.00", rounding: "0.00", payable: "690.00" }
  })
}

export interface Scenario {
  readonly name: string
  readonly run: Effect.Effect<Uint8Array, import("../../src/Errors.js").PdfError>
}

const standard = (path: string, options: Pdf.MakeOptions = {}) => {
  const signed = signedFromXml(readSample(path))
  return Pdf.make({ signed, submitted: clearedOf(signed) }, options)
}

export const scenarios: ReadonlyArray<Scenario> = [
  { name: "simplified-invoice", run: Pdf.make(signedFromXml(readSample("Simplified/Invoice/Simplified_Invoice.xml")), { arabic, logo, notes: "Thank you for your business | شكرًا لتعاملكم معنا" }) },
  { name: "standard-cleared-invoice", run: standard("Standard/Invoice/Standard_Invoice.xml", { arabic, logo }) },
  { name: "credit-note", run: standard("Standard/Credit/Standard_Credit_Note.xml", { arabic }) },
  { name: "prepayment-foreign-currency-mixed-vat", run: Pdf.make({ signed: mixedVat(), submitted: clearedOf(mixedVat()) }, { arabic, notes: ["Prepayment deducted | تم خصم الدفعة المقدمة"] }) },
  { name: "multi-page-60-lines", run: Pdf.make({ signed: sixtyLines(), submitted: clearedOf(sixtyLines()) }, { arabic }) },
  { name: "receipt-80mm", run: Pdf.receipt(signedFromXml(readSample("Simplified/Invoice/Simplified_Invoice.xml")), { width: "80mm", arabic, logo, notes: "Thank you | شكرًا لزيارتكم" }) },
  { name: "receipt-58mm", run: Pdf.receipt(signedFromXml(readSample("Simplified/Invoice/Simplified Tax Invoice with Zero Rated Item.xml")), { width: "58mm" }) }
]
