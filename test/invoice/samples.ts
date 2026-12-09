/**
 * One `Input` per official SDK sample (R3.4.8, `test/fixtures/sdk`). Building
 * each input and writing its XML must reproduce the official sample, apart
 * from the quirks listed per sample.
 */
import type { Input, Kind } from "../../src/Invoice/index.js"
import * as Vat from "../../src/Vat.js"

export const PIH_SEED = "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ=="

/** A known difference between our output and the official sample. */
export interface Quirk {
  /** Canonical lines only the sample has. */
  readonly sample: ReadonlyArray<string>
  /** Canonical lines only we write. */
  readonly ours: ReadonlyArray<string>
  readonly why: string
}

export interface Sample {
  readonly file: string
  readonly kind: Kind
  readonly input: Input
  readonly icv: number
  readonly quirks?: ReadonlyArray<Quirk>
}

export const seller = {
  name: "شركة توريد التكنولوجيا بأقصى سرعة المحدودة | Maximum Speed Tech Supply LTD",
  vatNumber: "399999999900003",
  crn: "1010010000",
  address: {
    street: "الامير سلطان | Prince Sultan",
    building: "2322",
    district: "المربع | Al-Murabba",
    city: "الرياض | Riyadh",
    postalCode: "23333"
  }
}

export const buyer = {
  name: "شركة نماذج فاتورة المحدودة | Fatoora Samples LTD",
  vatNumber: "399999999800003",
  address: {
    street: "صلاح الدين | Salah Al-Din",
    building: "1111",
    district: "المروج | Al-Murooj",
    city: "الرياض | Riyadh",
    postalCode: "12222"
  }
}

const UUID = "8d487816-70b8-4ade-a618-9d620b73814a"
const ADVANCE_UUID = "a79760f7-2f48-4da9-85a5-40459a147c80"
const cash = { means: "cash" } as const
const zeroDiscount = [{ amount: "0.00", reason: "discount" }]
const common = { number: "123456", uuid: UUID, issueDate: "2022-09-07", issueTime: "12:21:28", seller, payment: cash } as const

const REFUND = "In case of goods or services refund | عند ترجيع السلع أو الخدمات"
const AMEND = "Amendment of the supply value which is pre-agreed upon between the supplier and consumer | تم الاتفاق على تعديل قيمة التوريد مسبقاً"

const advance = (name: string, vat?: Input["lines"][number]["vat"]): NonNullable<Input["prepayments"]> => [
  {
    invoice: { number: "46531", uuid: ADVANCE_UUID, issueDate: "2022-08-15", issueTime: "12:28:17" },
    amount: "1000",
    name,
    ...(vat === undefined ? {} : { vat })
  }
]
const ADVANCE_NAME = "Advance received for Laptop | دفعة مقدمة لحاسوب محمول"

export const samples: ReadonlyArray<Sample> = [
  {
    file: "Simplified/Credit/Simplified_Credit_Note.xml",
    kind: "simplified",
    icv: 15,
    input: {
      ...common,
      number: "SME00015",
      uuid: "322efd74-5b1b-41e0-843c-1d13bec4475e",
      issueDate: "2022-09-05",
      issueTime: "16:50:40",
      type: "credit-note",
      original: { number: "SME00002" },
      reason: REFUND,
      supplyDate: "2022-09-05",
      allowances: zeroDiscount,
      lines: [{ name: "Pencil | قلم", quantity: 2, unitPrice: 2 }]
    }
  },
  {
    file: "Simplified/Debit/Simplified_Debit_Note.xml",
    kind: "simplified",
    icv: 16,
    input: {
      ...common,
      number: "SME00016",
      uuid: "ad2c3a8b-1cc8-4060-8a35-0d6aa8ff6fcc",
      issueDate: "2022-09-05",
      issueTime: "16:57:02",
      type: "debit-note",
      original: { number: "SME00002" },
      reason: "Amendment of the supply value which is pre-agreed upon between the supplier and consumer|تم الاتفاق على تعديل قيمة التوريد مسبقاً",
      supplyDate: "2022-09-05",
      allowances: zeroDiscount,
      lines: [{ name: "Pencil | قلم", quantity: 12, unitPrice: 2 }]
    }
  },
  {
    file: "Simplified/Invoice/Nominal supply invoice.xml",
    kind: "simplified",
    icv: 23,
    input: { ...common, flags: { nominal: true }, lines: [{ name: "Gift | هدية", quantity: 1, unitPrice: 300 }] }
  },
  {
    file: "Simplified/Invoice/Simplified Tax Invoice with Zero Rated Item.xml",
    kind: "simplified",
    icv: 23,
    input: {
      ...common,
      lines: [
        { name: "Medicine | الدواء", quantity: 1, unitPrice: 50, vat: Vat.zero("VATEX-SA-35") },
        { name: "Shampoo | شامبو", quantity: 1, unitPrice: 21.74 }
      ]
    }
  },
  {
    file: "Simplified/Invoice/Simplified_Invoice.xml",
    kind: "simplified",
    icv: 10,
    input: {
      ...common,
      number: "SME00010",
      uuid: "8e6000cf-1a98-4174-b3e7-b5d5954bc10d",
      issueDate: "2022-08-17",
      issueTime: "17:41:08",
      notes: ["ABC"],
      allowances: zeroDiscount,
      lines: [
        { name: "كتاب", quantity: 33, unitPrice: 3 },
        { name: "قلم", quantity: 3, unitPrice: 34 }
      ]
    }
  },
  {
    file: "Standard/Credit/Standard_Credit_Note.xml",
    kind: "standard",
    icv: 15,
    input: {
      ...common,
      number: "SME00015",
      uuid: "322efd74-5b1b-41e0-843c-1d13bec4475e",
      issueDate: "2022-09-05",
      issueTime: "16:50:40",
      type: "credit-note",
      original: { number: "SME00002" },
      reason: REFUND,
      buyer,
      supplyDate: "2022-09-05",
      allowances: zeroDiscount,
      lines: [{ name: " Pencil | قلم", quantity: 2, unitPrice: 2 }]
    }
  },
  {
    file: "Standard/Debit/Standard_Debit_Note.xml",
    kind: "standard",
    icv: 16,
    input: {
      ...common,
      number: "SME00016",
      uuid: "ad2c3a8b-1cc8-4060-8a35-0d6aa8ff6fcc",
      issueDate: "2022-09-05",
      issueTime: "16:57:02",
      type: "debit-note",
      original: { number: "SME00002" },
      reason: AMEND,
      buyer,
      supplyDate: "2022-09-05",
      allowances: zeroDiscount,
      lines: [{ name: "Pen| قلم", quantity: 12, unitPrice: 2 }]
    }
  },
  {
    file: "Standard/Invoice/Advance Payment adjustments with foreign currency invoice.xml",
    kind: "standard",
    icv: 2,
    input: {
      ...common,
      uuid: ADVANCE_UUID,
      issueTime: "15:23:55",
      currency: { code: "USD", rate: "3.75" },
      buyer,
      supplyDate: "2022-09-05",
      allowances: [{ amount: "100" }],
      lines: [{ name: "Laptop | حاسوب محمول", quantity: 1, unitPrice: 2000 }],
      prepayments: advance(ADVANCE_NAME)
    }
  },
  {
    file: "Standard/Invoice/Advance Payment adjustments with rate change scenarios.xml",
    kind: "standard",
    icv: 2,
    input: {
      ...common,
      uuid: ADVANCE_UUID,
      issueTime: "15:23:55",
      buyer,
      supplyDate: "2022-09-05",
      allowances: [{ amount: "100" }],
      lines: [{ name: " Laptop |حاسوب محمول", quantity: 1, unitPrice: 2000 }],
      prepayments: advance(ADVANCE_NAME, { category: "S", rate: "5" })
    }
  },
  {
    file: "Standard/Invoice/Advance Payment adjustments.xml",
    kind: "standard",
    icv: 2,
    input: {
      ...common,
      uuid: ADVANCE_UUID,
      issueTime: "15:23:55",
      buyer,
      supplyDate: "2022-09-05",
      allowances: [{ amount: "100" }],
      lines: [{ name: "Laptop | حاسوب محمول", quantity: 1, unitPrice: 2000 }],
      prepayments: advance(ADVANCE_NAME)
    }
  },
  {
    file: "Standard/Invoice/Exempt Tax Invoice.xml",
    kind: "standard",
    icv: 23,
    input: {
      ...common,
      seller: { ...seller, name: "شركة ABC للتأمين | ABC Insurance company" },
      buyer,
      supplyPeriod: { start: "2022-09-01", end: "2023-08-31" },
      lines: [
        { name: "Medical insurance | تأمين طبي", quantity: 1, unitPrice: 2000 },
        { name: "Life Insurance Premium | خدمات التأمين على الحياة المتميزة", quantity: 1, unitPrice: 1000, vat: Vat.exempt("VATEX-SA-29-7") }
      ]
    }
  },
  {
    file: "Standard/Invoice/Export invoice.xml",
    kind: "standard",
    icv: 23,
    input: {
      ...common,
      flags: { export: true },
      currency: { code: "USD", rate: "3.75" },
      payment: { means: "credit" },
      buyer: {
        name: "مصنع فلوریدا للحدید| Florida Steel Factory",
        otherId: { scheme: "OTH", value: "USxxxxxxxx1" },
        address: { street: "شارع الكندي| Canadian Street", city: "ھیوستن| Houston", postalCode: "12222", country: "US" }
      },
      supplyDate: "2022-09-05",
      lines: [{ name: "Printing equipment | آلة طباعة", quantity: 1, unitPrice: 15000, vat: Vat.zero("VATEX-SA-32") }]
    }
  },
  {
    file: "Standard/Invoice/Out of Scope Standard Tax Invoice.xml",
    kind: "standard",
    icv: 23,
    input: {
      ...common,
      buyer,
      supplyDate: "2022-09-05",
      lines: [
        {
          name: "Disbursement of Exit and Re-entry VISA Fees paid to MOI | تعويض عن رسوم اصدار تأشيرة الخروج والعودة",
          quantity: 1,
          unitPrice: 500,
          vat: Vat.outOfScope(Vat.reasonText["VATEX-SA-OOS"])
        },
        { name: "Service Fee | رسوم الخدمة", quantity: 1, unitPrice: 43.48 }
      ]
    }
  },
  {
    file: "Standard/Invoice/Self-billing invoice.xml",
    kind: "standard",
    icv: 23,
    input: {
      ...common,
      flags: { selfBilled: true },
      buyer,
      supplyDate: "2022-09-05",
      allowances: [{ amount: "50", reason: "discount" }],
      lines: [{ name: "Laundry services for a shirt | خدمات غسیل قمیص", quantity: 10, unitPrice: 25 }]
    }
  },
  {
    file: "Standard/Invoice/Standard Invoice with Document Level Charge.xml",
    kind: "standard",
    icv: 23,
    input: {
      ...common,
      buyer,
      supplyDate: "2022-09-05",
      charges: [{ amount: "60", reasonCode: "LF", reason: "Legalisation fee" }],
      lines: [{ name: "Legal services |خدمات قانونية", quantity: 1, unitPrice: 2000 }]
    }
  },
  {
    file: "Standard/Invoice/Standard Invoice with Payable Rounding Adjustment.xml",
    kind: "standard",
    icv: 23,
    input: {
      ...common,
      buyer,
      supplyDate: "2022-09-05",
      rounding: "-0.01",
      lines: [{ name: "Laptop |حاسوب محمول", quantity: 1, unitPrice: 869.57, unitCode: "PCS" }]
    },
    quirks: [
      {
        sample: [
          "Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]/cbc:TaxAmount[1] = 130.43 {currencyID=SAR}",
          "Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]/cbc:RoundingAmount[1] = 1000 {currencyID=SAR}"
        ],
        ours: [
          "Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]/cbc:TaxAmount[1] = 130.44 {currencyID=SAR}",
          "Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]/cbc:RoundingAmount[1] = 1000.01 {currencyID=SAR}"
        ],
        why: "869.57 x 15% = 130.4355. The sample writes the line VAT as 130.43 (truncated); half-up gives 130.44, which is what its own document total (130.44) uses."
      }
    ]
  },
  {
    file: "Standard/Invoice/Standard_Invoice.xml",
    kind: "standard",
    icv: 23,
    input: {
      ...common,
      number: "SME00023",
      supplyDate: "2022-09-07",
      buyer,
      allowances: zeroDiscount,
      lines: [{ name: "قلم رصاص", quantity: 2, unitPrice: 2 }]
    }
  },
  {
    file: "Standard/Invoice/Summary Invoice.xml",
    kind: "standard",
    icv: 23,
    input: {
      ...common,
      flags: { summary: true },
      buyer,
      supplyPeriod: { start: "2022-08-01", end: "2022-08-31" },
      lines: [
        { name: "Equipment Hire (1 August – 31 August 2022) | تأجير المعدات (1 أغسطس - 31 أغسطس 2022)", quantity: 1, unitPrice: 5000 },
        { name: "Spare parts | قطع غيار", quantity: 2, unitPrice: 800 },
        { name: "Urgent Call-out Fee | رسوم الاستدعاء العاجل", quantity: 1, unitPrice: 600 }
      ]
    }
  },
  {
    file: "Standard/Invoice/Third party billing.xml",
    kind: "standard",
    icv: 23,
    input: {
      ...common,
      flags: { thirdParty: true },
      buyer,
      supplyDate: "2022-09-05",
      allowances: [{ amount: "20", reason: "discount" }],
      lines: [{ name: "E-Book | الكتاب الاليكتروني", quantity: 1, unitPrice: 150 }]
    }
  }
]
