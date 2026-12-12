# Invoices

```ts
import { Effect } from "effect"
import { Invoice, Vat } from "fatoora-kit"

export const build = Effect.gen(function* () {
  const info = yield* Invoice.simplified({
    number: "INV-1001",
    lines: [
      { name: "Latte", quantity: 2, unitPrice: "14.00" },
      { name: "Medicine", quantity: 1, unitPrice: "30.00", vat: Vat.zero("VATEX-SA-35") }
    ],
    payment: { means: "card" }
  })
  console.log(info.totals.taxExclusive, info.totals.vat, info.totals.payable)
})
```

`Invoice.simplified`, `Invoice.standard` and `Invoice.make` validate the input, compute every amount and return an `Info`. They fail with `InvalidInput`, listing every problem with its rule id, `path` and `fix`.

| Builder | Use for |
|---|---|
| `Invoice.simplified(input)` | B2C: reported |
| `Invoice.standard(input)` | B2B: cleared |
| `Invoice.make({ kind, ...input })` | JSON, CLI and MCP callers that pick the kind at run time |

Defaults: `uuid` is a random v4, `issueDate` and `issueTime` are now in Asia/Riyadh (UTC+3), `currency` is `SAR`, `type` is `invoice`. `seller` is filled in by `egs.sign`.

Amounts are decimal strings (`"14.00"`) or finite numbers. Strings are exact.

## 📋 Input

| Field | Type | Notes |
|---|---|---|
| `number` | string | Your invoice number. Required |
| `lines` | non-empty array | See [Lines](#-lines) |
| `uuid`, `issueDate`, `issueTime` | string | `YYYY-MM-DD`, `HH:mm:ss` (Saudi local time) |
| `type` | `"invoice"` \| `"credit-note"` \| `"debit-note"` \| `"prepayment"` | Default `"invoice"` |
| `original` | ref or array of refs | Credit/debit notes: the invoice(s) corrected |
| `reason` | string | Credit/debit notes: why |
| `buyer` | `Buyer` | Required on standard invoices |
| `supplyDate` | `YYYY-MM-DD` | Required on standard invoices |
| `supplyPeriod` | `{ start, end }` | Summary invoices, continuous supply |
| `currency` | `"SAR"` or `{ code, rate }` | See [Currencies](#-currencies) |
| `allowances`, `charges` | arrays | Document level. See [Allowances](#-allowances-and-charges) |
| `prepayments` | array | See [Prepayments](#-prepayments) |
| `paid` | amount | Already paid, excluding prepayment invoices (BT-113) |
| `rounding` | amount | Payable rounding (BT-114) |
| `payment` | `{ means, terms?, account? }` | `means`: `cash`, `credit`, `bank-transfer`, `card`, `other`, or the UNTDID 4461 code itself (`"10"`, `"30"`, `"42"`, `"48"`, `"1"`; BR-KSA-16) |
| `payments` | array of `payment` | A sale paid several ways: one `PaymentMeans` per distinct `means`, in this order. Not together with `payment`. `terms` is invoice-wide: the first one given is written |
| `flags` | object | `thirdParty`, `nominal`, `summary`; standard also `export`, `selfBilled` |
| `notes` | string[] | Free text (BT-22) |
| `orderReference`, `contractReference` | string | BT-13, BT-12 |
| `seller` | `Seller` | Usually omitted. If given it must equal the EGS seller |

### Seller and buyer

```ts
import { Invoice } from "fatoora-kit"

export const seller: Invoice.Seller = {
  name: "Maximum Speed Tech Supply LTD",
  vatNumber: "399999999900003", // 15 digits, starts and ends with 3
  crn: "1010010000", // or otherId: { scheme: "MOM", value: "..." }
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
}

export const buyer: Invoice.Buyer = {
  name: "Fatoora Samples LTD",
  vatNumber: "399999999800003",
  address: { street: "Salah Al-Din", building: "1111", district: "Al-Murooj", city: "Riyadh", postalCode: "12222" }
}
```

| Field | Rule |
|---|---|
| Seller `address` parts | All optional: `street`, `building`, `district`, `city`, `postalCode`. ZATCA only warns (BR-KSA-09/37/66), so the invoice builds and signs, and `PreSubmit.validate` / `egs.check` list those warnings. Fill all of them when you have them |
| `building` | 4 digits for Saudi addresses (BR-KSA-37, a warning on the seller) |
| `postalCode` | 5 digits for Saudi addresses (BR-KSA-66, a warning on the seller) |
| `address.country` | ISO alpha-2, default `SA` |
| Seller ID | `crn`, or `otherId` with scheme `CRN`, `MOM`, `MLS`, `700`, `SAG`, `OTH` |
| Buyer ID | `vatNumber`, or `otherId` with scheme `TIN`, `CRN`, `MOM`, `MLS`, `700`, `SAG`, `NAT`, `GCC`, `IQA`, `PAS`, `OTH` |
| `groupVatNumber` | VAT groups: the group number goes in the certificate |

Paid with cash and card:

```ts
Invoice.simplified({ number: "POS-1", lines, payments: [{ means: "cash" }, { means: "card" }] }) // codes 10 and 48
```

`Invoice.decode(plain)` turns a plain object (an `Info` that went through JSON) back into an `Info`, failing with `InvalidInput` instead of throwing.

## 🧱 Lines

```ts
import { Invoice } from "fatoora-kit"

export const lines: Invoice.StandardInput["lines"] = [
  {
    id: "1",
    name: "Consulting",
    quantity: 10,
    unitPrice: "500.00", // net, VAT exclusive
    unitCode: "HUR", // UN/ECE rec 20, default "PCE"
    discount: { amount: "50.00", reason: "Volume" }, // line allowance
    charge: { amount: "5.00", reason: "Travel", reasonCode: "FC" } // line charge
  }
]
```

| Field | Notes |
|---|---|
| `name`, `quantity`, `unitPrice` | Required. `unitPrice` is the net price per unit |
| `id` | Default `1..n` |
| `unitCode` | Default `PCE` |
| `vat` | Default `Vat.standard` (S, 15%) |
| `discount`, `charge` | Line-level amount, with optional `reason`, `reasonCode` |
| `priceDiscount` | Discount on the gross unit price (BT-147) |
| `baseQuantity` | Quantity the price applies to (BT-149), default 1 |
| `sellerItemId`, `buyerItemId`, `standardItemId` | Item identifiers |

The computed `Info` has `lines[i].netAmount`, `vatAmount` and `totalAmount`, plus `vatBreakdown` and `totals`.

## 🧮 VAT categories and exemptions

| Helper | Category | Rate | When |
|---|---|---|---|
| `Vat.standard` | `S` | 15 | Default |
| `Vat.zero(code)` | `Z` | 0 | Zero-rated supply, needs a VATEX code |
| `Vat.exempt(code)` | `E` | 0 | Exempt supply, needs a VATEX code |
| `Vat.outOfScope(reason)` | `O` | 0 | Not subject to VAT, code `VATEX-SA-OOS` |

```ts
import { Vat } from "fatoora-kit"

export const medicine = Vat.zero("VATEX-SA-35") // reason text defaults to the official one
export const rent = Vat.exempt("VATEX-SA-30", "Residential lease")
export const outside = Vat.outOfScope("Services outside the scope of VAT")
export const reduced = { category: "S", rate: "5" } as const // a custom rate is a plain Vat value
```

| Code group | Codes |
|---|---|
| Zero rated (`Vat.zero`) | `VATEX-SA-32`, `-33`, `-34-1` to `-34-5`, `-35`, `-36`, `-EDU`, `-HEA`, `-MLTRY` |
| Exempt (`Vat.exempt`) | `VATEX-SA-29`, `-29-7`, `-30` |
| Out of scope | `VATEX-SA-OOS` |

`Vat.reasonText[code]` has the official English | Arabic reason. `Vat.categoryOfCode[code]` gives the category. `VATEX-SA-EDU` and `VATEX-SA-HEA` need the buyer national ID (`buyer.otherId: { scheme: "NAT", value }`, BR-KSA-49) and, on simplified invoices, `buyer.name` (BR-KSA-25).

## 🏷️ Allowances and charges

Document-level discounts and fees:

```ts
import { Effect } from "effect"
import { Invoice, Vat } from "fatoora-kit"

export const withAdjustments = Effect.gen(function* () {
  return yield* Invoice.simplified({
    number: "INV-2001",
    lines: [{ name: "Chair", quantity: 4, unitPrice: "250.00" }],
    allowances: [{ amount: "100.00", reason: "Loyalty discount" }],
    charges: [{ amount: "25.00", reason: "Delivery", reasonCode: "FC", vat: Vat.standard }]
  })
})
```

| Field | Notes |
|---|---|
| `amount` | Required, VAT exclusive |
| `reason` | Required on charges (BR-KSA-21/22) |
| `reasonCode` | UNCL 5189 (allowance) / UNCL 7161 (charge). Required on charges (BR-KSA-19/20) |
| `vat` | Default `Vat.standard` |

## 💸 Prepayments

Issue the advance as an invoice of type `prepayment`, then deduct it on the final invoice:

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"

declare const buyer: Invoice.Buyer

export const flow = Effect.gen(function* () {
  const advance = yield* Invoice.standard({
    number: "PP-0007",
    type: "prepayment",
    buyer,
    supplyDate: "2026-12-01",
    lines: [{ name: "Advance, order 77", quantity: 1, unitPrice: 1000 }]
  })
  // sign and clear `advance` first, then:
  return yield* Invoice.standard({
    number: "INV-3001",
    buyer,
    supplyDate: "2026-12-09",
    lines: [{ name: "Order 77", quantity: 1, unitPrice: 5000 }],
    prepayments: [{ invoice: advance, amount: "1000.00" }]
  })
})
```

`invoice` is a reference: `{ number, uuid?, issueDate?, issueTime? }`. A signed or built `Info` fits.

| Field | Notes |
|---|---|
| `amount` | Prepaid amount excluding VAT, per VAT category |
| `vat` | Default `Vat.standard`. One entry per category |
| `name` | Deduction line name. Default `"Prepayment adjustment"` |

Each prepayment becomes a zero-amount deduction line that carries the prepayment reference. `totals.prepaid` is the VAT-inclusive total, and `totals.payable` is what remains. Use `paid` only for money received without a prepayment invoice.

## ↩️ Credit and debit notes

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"

declare const original: Invoice.Info

export const creditNote = Effect.gen(function* () {
  return yield* Invoice.simplified({
    number: "CN-42",
    type: "credit-note", // or "debit-note"
    original, // an Info, a { number, ... } ref, or an array of refs
    reason: "Goods returned by customer",
    lines: [{ name: "Latte", quantity: 1, unitPrice: "14.00" }]
  })
})
```

| Rule | Input |
|---|---|
| BR-KSA-17 | `reason` is required |
| BR-KSA-56 | `original` is required |
| Payment means | Default `cash` on notes; with `payments`, each `PaymentMeans` carries the reason (`InstructionNote`) |

Notes take part in the PIH chain like any invoice: sign them with `egs.sign`.

## 💱 Currencies

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"

export const euro = Effect.gen(function* () {
  const info = yield* Invoice.standard({
    number: "INV-4001",
    currency: { code: "EUR", rate: "4.0832" }, // SAR per 1 EUR
    buyer: { name: "Acme GmbH", otherId: { scheme: "OTH", value: "DE123" }, address: { street: "Hauptstr. 1", city: "Berlin", country: "DE" } },
    supplyDate: "2026-12-09",
    lines: [{ name: "License", quantity: 1, unitPrice: "82.33" }]
  })
  console.log(info.totals.vat, info.totals.vatInSar) // 12.35 EUR, 50.43 SAR
})
```

| Case | Input |
|---|---|
| SAR (default) | `currency` omitted or `"SAR"`. Rate is 1 |
| Other currency | `{ code, rate }`. Without a rate you get `INPUT-EXCHANGE-RATE` |

Totals stay in the document currency. `totals.vatInSar` is the VAT total converted to SAR (BT-111), rounded half up.

## 🔍 Reading what was computed

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"

declare const info: Invoice.Info

export const show = Effect.sync(() => {
  const { totals, vatBreakdown, lines } = info
  console.log(totals.lineExtension, totals.taxExclusive, totals.vat, totals.taxInclusive, totals.payable)
  for (const row of vatBreakdown) console.log(row.vat.category, row.taxableAmount, row.taxAmount)
  console.log(lines.map((line) => line.totalAmount))
})
```

`Invoice.toXml(info)` writes unsigned UBL 2.1. `Invoice.parse(xml)` reads any UBL invoice back into an `Info`; an `IssueTime` ending in `Z` (older stored invoices) is kept as written.

Next: [Submitting](05-submitting.md), [Validation](06-validation.md), [Exports](07-exports.md)
