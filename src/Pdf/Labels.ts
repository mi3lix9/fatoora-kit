/**
 * Bilingual (English / Arabic) labels. Titles and the field names follow the
 * wording of ZATCA's own sample PDFs (SDK R3.4.8 `Data/Samples/PDF-A3`).
 */

/** One English + Arabic label pair. */
export interface Label {
  readonly en: string
  readonly ar: string
}

const L = (en: string, ar: string): Label => ({ en, ar })

export const defaultLabels = {
  // titles
  taxInvoice: L("Tax Invoice", "فاتورة ضريبية"),
  simplifiedInvoice: L("Simplified Tax Invoice", "فاتورة ضريبية مبسطة"),
  creditNote: L("Credit Note", "إشعار دائن"),
  debitNote: L("Debit Note", "إشعار مدين"),
  selfBilledInvoice: L("Self Billed Tax Invoice", "فاتورة ذاتية ضريبية"),
  // document flags
  prepayment: L("Prepayment invoice", "فاتورة دفعة مقدمة"),
  export: L("Export invoice", "فاتورة تصدير"),
  summary: L("Summary invoice", "فاتورة ملخصة"),
  nominal: L("Nominal supply", "توريد اسمي"),
  thirdParty: L("Third party billing", "فاتورة طرف ثالث"),
  // header fields
  invoiceNumber: L("Invoice Reference Number (IRN)", "الرقم التسلسلي"),
  issueDate: L("Issue Date", "تاريخ إصدار الفاتورة"),
  issueTime: L("Issue Time", "وقت الإصدار"),
  supplyDate: L("Supply Date", "تاريخ التوريد"),
  supplyPeriod: L("Supply Period", "فترة التوريد"),
  currency: L("Currency", "العملة"),
  exchangeRate: L("Exchange Rate", "سعر الصرف"),
  originalInvoice: L("Original Invoice", "الفاتورة الأصلية"),
  reason: L("Reason", "السبب"),
  paymentMeans: L("Payment Means", "طريقة الدفع"),
  paymentTerms: L("Payment Terms", "شروط الدفع"),
  paymentAccount: L("Payment Account", "حساب الدفع"),
  orderReference: L("Purchase Order", "أمر الشراء"),
  contractReference: L("Contract", "العقد"),
  notes: L("Notes", "ملاحظات"),
  // parties
  seller: L("Seller", "المورد"),
  buyer: L("Buyer", "العميل"),
  name: L("Name", "الاسم"),
  vatNumber: L("VAT Registration Number", "رقم تسجيل ضريبة القيمة المضافة"),
  groupVatNumber: L("VAT Group Number", "رقم مجموعة ضريبة القيمة المضافة"),
  address: L("Address", "العنوان"),
  // lines
  lineItems: L("Line Items", "بنود الفاتورة"),
  item: L("Product or Service", "وصف السلعة أو الخدمة"),
  quantity: L("Quantity", "الكمية"),
  unitPrice: L("Unit Price", "سعر الوحدة"),
  discount: L("Discount", "الخصم"),
  taxableAmount: L("Taxable Amount", "المبلغ الخاضع للضريبة"),
  vatRate: L("VAT Rate", "معدل الضريبة"),
  vatAmount: L("VAT Amount", "مبلغ الضريبة"),
  total: L("Total (incl. VAT)", "الإجمالي (شامل الضريبة)"),
  prepaymentRef: L("Prepayment invoice", "فاتورة الدفعة المقدمة"),
  charge: L("Charge", "رسوم"),
  allowances: L("Document Discounts", "خصومات الفاتورة"),
  charges: L("Document Charges", "رسوم الفاتورة"),
  // VAT breakdown
  vatBreakdown: L("VAT Breakdown", "تفاصيل ضريبة القيمة المضافة"),
  category: L("Category", "الفئة"),
  exemptionReason: L("Exemption Reason", "سبب الإعفاء"),
  vatStandard: L("Standard rate", "النسبة الأساسية"),
  vatZero: L("Zero rated", "خاضع لنسبة الصفر"),
  vatExempt: L("Exempt", "معفى من الضريبة"),
  vatOutOfScope: L("Out of scope", "خارج نطاق الضريبة"),
  // totals
  totals: L("Totals", "الإجماليات"),
  lineExtension: L("Total (excl. VAT)", "الإجمالي (غير شامل الضريبة)"),
  allowanceTotal: L("Discounts", "إجمالي الخصومات"),
  chargeTotal: L("Charges", "إجمالي الرسوم"),
  taxExclusive: L("Taxable Total (excl. VAT)", "الإجمالي الخاضع للضريبة"),
  vatTotal: L("Total VAT", "إجمالي ضريبة القيمة المضافة"),
  vatTotalSar: L("Total VAT (SAR)", "إجمالي الضريبة (بالريال)"),
  taxInclusive: L("Total (incl. VAT)", "الإجمالي (شامل الضريبة)"),
  prepaid: L("Prepaid Amount", "المبلغ المدفوع مقدمًا"),
  rounding: L("Rounding", "التقريب"),
  payable: L("Amount Due", "المبلغ المستحق"),
  // payment means
  cash: L("Cash", "نقدًا"),
  credit: L("Credit", "آجل"),
  bankTransfer: L("Bank Transfer", "حوالة بنكية"),
  card: L("Payment Card", "بطاقة"),
  other: L("Other", "أخرى"),
  // misc
  page: L("Page", "صفحة"),
  of: L("of", "من"),
  vatShort: L("VAT No.", "الرقم الضريبي"),
  // other-ID schemes (BR-KSA-08 / BR-KSA-14)
  idCRN: L("Commercial Registration", "السجل التجاري"),
  idMOM: L("MOMRAH License", "رخصة وزارة الشؤون البلدية والقروية"),
  idMLS: L("MHRSD License", "رخصة وزارة الموارد البشرية"),
  id700: L("700 Number", "الرقم المميز"),
  idSAG: L("MISA License", "رخصة وزارة الاستثمار"),
  idOTH: L("Other ID", "معرف آخر"),
  idTIN: L("Tax Identification Number", "رقم التعريف الضريبي"),
  idNAT: L("National ID", "الهوية الوطنية"),
  idGCC: L("GCC ID", "هوية مواطن خليجي"),
  idIQA: L("Iqama Number", "رقم الإقامة"),
  idPAS: L("Passport Number", "رقم جواز السفر")
} as const satisfies Record<string, Label>

export type LabelKey = keyof typeof defaultLabels

/** Override any label, in either language. */
export type LabelOverrides = { readonly [K in LabelKey]?: Partial<Label> }

export type Labels = { readonly [K in LabelKey]: Label }

/** Merge caller overrides over the defaults. */
export const resolveLabels = (overrides: LabelOverrides = {}): Labels => {
  const out: Record<string, Label> = { ...defaultLabels }
  for (const key of Object.keys(overrides) as Array<LabelKey>) {
    const o = overrides[key]
    if (o) out[key] = { en: o.en ?? defaultLabels[key].en, ar: o.ar ?? defaultLabels[key].ar }
  }
  return out as Labels
}
