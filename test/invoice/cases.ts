/**
 * Oracle cases: every official sample plus extra cases that exercise what the
 * samples do not (all VAT categories mixed, allowances and charges, price
 * discount, base quantity, every valid flag combination, foreign currency,
 * prepayments, notes, summaries). `scripts/oracle-invoice.ts` runs each one
 * through the SDK; the golden XML and the SDK output live in
 * `test/fixtures/invoice`.
 */
import type { Input, Kind } from "../../src/Invoice/index.js"
import * as Vat from "../../src/Vat.js"
import { buyer, PIH_SEED, samples, seller } from "./samples.js"

export interface Case {
  readonly name: string
  readonly kind: Kind
  readonly input: Input
  readonly icv: number
  /** Rule ids the SDK is allowed to warn about for this case. */
  readonly warnings?: ReadonlyArray<string>
}

const base = {
  number: "INV-1001",
  uuid: "6e3b1c9a-3f1d-4b2a-9d3e-0a5f6b7c8d90",
  issueDate: "2026-12-01",
  issueTime: "10:30:00",
  seller,
  payment: { means: "cash" }
} as const satisfies Partial<Input>

const exportBuyer = {
  name: "Gulf Imports FZE",
  otherId: { scheme: "OTH", value: "AE12345678" },
  address: { street: "Sheikh Zayed Rd", city: "Dubai", postalCode: "12345", country: "AE" }
} as const

const line = { name: "Latte | لاتيه", quantity: 2, unitPrice: "14.00" } as const

const flagCases = (): Array<Case> => {
  const cases: Array<Case> = []
  const names = ["thirdParty", "nominal", "export", "summary", "selfBilled"] as const
  for (let mask = 0; mask < 32; mask++) {
    const flags = Object.fromEntries(names.map((name, bit) => [name, (mask & (1 << bit)) !== 0])) as Record<(typeof names)[number], boolean>
    const code = names.map((name) => (flags[name] ? "1" : "0")).join("")
    const summary = flags.summary
    const period = summary ? { supplyPeriod: { start: "2026-11-01", end: "2026-11-30" } } : {}
    if (!(flags.export && flags.selfBilled)) {
      // standard: all five flags, except export together with selfBilled (BR-KSA-07)
      cases.push({
        name: `flags-standard-${code}`,
        kind: "standard",
        icv: 100 + mask,
        input: {
          ...base,
          flags,
          buyer: flags.export ? exportBuyer : buyer,
          ...(summary ? {} : { supplyDate: "2026-12-01" }),
          ...period,
          lines: [flags.export ? { ...line, vat: Vat.zero("VATEX-SA-32") } : line]
        }
      })
    }
    if (!flags.export && !flags.selfBilled) {
      // simplified: thirdParty, nominal and summary only (BR-KSA-31)
      cases.push({
        name: `flags-simplified-${code}`,
        kind: "simplified",
        icv: 200 + mask,
        input: { ...base, flags, ...(summary ? { buyer: { name: "Walk-in account 88" } } : {}), ...period, lines: [line] }
      })
    }
  }
  return cases
}

const { crn: _crn, ...sellerWithoutCrn } = seller

const extras: ReadonlyArray<Case> = [
  {
    name: "all-vat-categories",
    kind: "standard",
    icv: 301,
    input: {
      ...base,
      buyer,
      supplyDate: "2026-12-01",
      lines: [
        { name: "Phone", quantity: 1, unitPrice: 2000, discount: { amount: "100", reason: "Promo" } },
        { name: "Medicine", quantity: 3, unitPrice: "9.50", vat: Vat.zero("VATEX-SA-35") },
        { name: "Rent", quantity: 1, unitPrice: 5000, vat: Vat.exempt("VATEX-SA-30") },
        { name: "Government fee", quantity: 1, unitPrice: 50, vat: Vat.outOfScope("Government fee") },
        { name: "Legacy 5% supply", quantity: 2, unitPrice: "100.00", vat: { category: "S", rate: "5" } }
      ],
      allowances: [{ amount: "20", reason: "Loyalty", vat: Vat.standard }],
      charges: [{ amount: "15", reasonCode: "CG", reason: "Delivery", vat: Vat.standard }]
    }
  },
  {
    name: "repeated-exemption-codes",
    kind: "standard",
    icv: 302,
    input: {
      ...base,
      buyer,
      supplyDate: "2026-12-01",
      lines: [
        { name: "Loan interest", quantity: 1, unitPrice: 300, vat: Vat.exempt("VATEX-SA-29") },
        { name: "Loan fee", quantity: 1, unitPrice: 20, vat: Vat.exempt("VATEX-SA-29") },
        { name: "Medicine", quantity: 1, unitPrice: 50, vat: Vat.zero("VATEX-SA-35") },
        { name: "Bandages", quantity: 4, unitPrice: "2.50", vat: Vat.zero("VATEX-SA-35") }
      ],
      allowances: [{ amount: "5", reason: "Promo", vat: Vat.zero("VATEX-SA-35") }]
    }
  },
  {
    name: "line-and-document-adjustments",
    kind: "simplified",
    icv: 303,
    input: {
      ...base,
      lines: [
        {
          name: "Cleaning service",
          quantity: 10,
          unitPrice: 100,
          discount: { amount: "100", reasonCode: "95", reason: "Discount" },
          charge: { amount: "25", reasonCode: "CG", reason: "Cleaning" }
        },
        { name: "Spare part", quantity: 3, unitPrice: "33.333" }
      ],
      allowances: [
        { amount: "10", reasonCode: "95", reason: "Discount" },
        { amount: "5.5", reason: "Coupon" }
      ],
      charges: [
        { amount: "12", reasonCode: "FC", reason: "Freight" },
        { amount: "3", reasonCode: "CG", reason: "Cleaning" }
      ]
    }
  },
  {
    name: "price-discount",
    kind: "standard",
    icv: 304,
    input: {
      ...base,
      buyer,
      supplyDate: "2026-12-01",
      lines: [{ name: "Chair", quantity: 4, unitPrice: 450, priceDiscount: 50 }]
    }
  },
  {
    name: "base-quantity",
    kind: "simplified",
    icv: 305,
    input: {
      ...base,
      lines: [
        { name: "Sand (per 2 tons)", quantity: 10, unitPrice: 400, baseQuantity: 2, unitCode: "TNE" },
        { name: "Cable (per 100 m)", quantity: "250", unitPrice: "37.5", baseQuantity: "100", unitCode: "MTR" }
      ]
    }
  },
  {
    name: "foreign-currency",
    kind: "standard",
    icv: 306,
    input: {
      ...base,
      buyer,
      supplyDate: "2026-12-01",
      currency: { code: "EUR", rate: "4.0832" },
      lines: [
        { name: "Consulting", quantity: 7, unitPrice: "123.45" },
        { name: "Licence", quantity: 1, unitPrice: "999.99", vat: Vat.zero("VATEX-SA-33") }
      ],
      charges: [{ amount: "13.37", reasonCode: "FC", reason: "Handling" }]
    }
  },
  {
    name: "prepayment-two-categories",
    kind: "standard",
    icv: 307,
    input: {
      ...base,
      buyer,
      supplyDate: "2026-12-01",
      lines: [
        { name: "Order 77 goods", quantity: 1, unitPrice: 4000 },
        { name: "Order 77 export fee", quantity: 1, unitPrice: 200, vat: Vat.zero("VATEX-SA-32") }
      ],
      prepayments: [
        { invoice: { number: "PP-0007", issueDate: "2026-11-20", issueTime: "09:15:00" }, amount: "1000" },
        {
          invoice: { number: "PP-0008", uuid: "b0e5b1f8-0f0b-4f3e-8c34-9a1c2d3e4f50", issueDate: "2026-11-21", issueTime: "11:00:00" },
          amount: "100",
          vat: Vat.zero("VATEX-SA-32"),
          name: "Advance for export fee"
        }
      ]
    }
  },
  {
    name: "paid-amount",
    kind: "simplified",
    icv: 316,
    // BT-113 must equal the sum of the prepayment lines (BR-KSA-80) and a prepaid amount needs
    // prepayment references (BR-KSA-73), so a plain paid amount makes the SDK warn.
    warnings: ["BR-KSA-73", "BR-KSA-80"],
    input: { ...base, paid: "20", lines: [{ name: "Table", quantity: 1, unitPrice: 200 }] }
  },
  {
    name: "type-prepayment-standard",
    kind: "standard",
    icv: 308,
    input: { ...base, type: "prepayment", buyer, supplyDate: "2026-12-01", lines: [{ name: "Advance, order 77", quantity: 1, unitPrice: 1000 }] }
  },
  {
    name: "type-prepayment-simplified",
    kind: "simplified",
    icv: 309,
    input: { ...base, type: "prepayment", lines: [{ name: "Advance, order 78", quantity: 1, unitPrice: 500 }] }
  },
  {
    name: "credit-note-standard-multi-ref",
    kind: "standard",
    icv: 310,
    input: {
      ...base,
      number: "CN-0042",
      type: "credit-note",
      original: [{ number: "INV-2001", issueDate: "2026-11-10" }, { number: "INV-2002", uuid: "d9a9c0de-1c2b-4f7a-8f0a-6b1e2d3c4b5a" }],
      reason: "Goods returned by customer",
      buyer,
      supplyDate: "2026-12-01",
      lines: [{ name: "Consulting", quantity: 2, unitPrice: 500 }, { name: "Medicine", quantity: 1, unitPrice: 20, vat: Vat.zero("VATEX-SA-35") }]
    }
  },
  {
    name: "debit-note-simplified-with-flags",
    kind: "simplified",
    icv: 311,
    input: {
      ...base,
      number: "DN-0007",
      type: "debit-note",
      flags: { thirdParty: true },
      original: { number: "INV-1001" },
      reason: "Price adjustment",
      payment: { means: "card" },
      lines: [{ name: "Latte", quantity: 1, unitPrice: "3.00" }]
    }
  },
  {
    name: "summary-simplified-third-party",
    kind: "simplified",
    icv: 312,
    input: {
      ...base,
      flags: { summary: true, thirdParty: true },
      buyer: { name: "Walk-in account 88" },
      supplyPeriod: { start: "2026-11-01", end: "2026-11-30" },
      lines: [{ name: "November sales", quantity: 1, unitPrice: "12000.50" }]
    }
  },
  {
    name: "rounding-half-up",
    kind: "simplified",
    icv: 313,
    input: {
      ...base,
      lines: [
        { name: "Edge A", quantity: 3, unitPrice: "0.335" },
        { name: "Edge B", quantity: "0.5", unitPrice: "1.01" },
        { name: "Edge C", quantity: 7, unitPrice: "0.7143" },
        { name: "Edge D", quantity: 1, unitPrice: "0.03" }
      ],
      rounding: "0.01"
    }
  },
  {
    name: "many-lines-vat-rounded-per-category",
    kind: "simplified",
    icv: 314,
    input: {
      ...base,
      lines: [
        { name: "Item 1", quantity: 1, unitPrice: "33.33" },
        ...Array.from({ length: 11 }, (_, index) => ({ name: `Item ${index + 2}`, quantity: 1, unitPrice: "33.33" }))
      ]
    }
  },
  {
    name: "identifiers-references-payment",
    kind: "standard",
    icv: 315,
    input: {
      ...base,
      seller: { ...sellerWithoutCrn, otherId: { scheme: "MOM", value: "MOM998877" } },
      buyer: {
        name: "Client Co",
        otherId: { scheme: "NAT", value: "1048293756" },
        address: { street: "King Fahd Rd", building: "1234", district: "Al Olaya", city: "Riyadh", postalCode: "12345", additionalNumber: "5678", province: "Riyadh" }
      },
      supplyDate: "2026-12-01",
      orderReference: "PO-2026-77",
      contractReference: "CT-9",
      notes: ["Thank you", "شكراً لكم"],
      payment: { means: "bank-transfer", terms: "Net 30", account: "SA0380000000608010167519" },
      lines: [
        {
          name: "Widget",
          quantity: 5,
          unitPrice: 20,
          sellerItemId: "SKU-1",
          buyerItemId: "B-9",
          standardItemId: "6281000000017"
        }
      ]
    }
  }
]

/** Every official sample, then the extras and the flag combinations. */
export const cases: ReadonlyArray<Case> = [
  ...samples.map((entry): Case => ({
    name: `sample-${entry.file.replace(/\.xml$/, "").replace(/[/ ]+/g, "-")}`,
    kind: entry.kind,
    input: entry.input,
    icv: entry.icv
  })),
  ...extras,
  ...flagCases()
]

export { PIH_SEED }
