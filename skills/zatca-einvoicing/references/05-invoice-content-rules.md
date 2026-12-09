# Invoice content rules

Sources: `.agents/skills/zatca-fatoora/references/{xml-standard/invoice-structure.md,xml-standard/business-rules.md,xml-standard/credit-debit-notes.md,data-dictionary/codes.md,spec/04-calculations.md,spec/05-prepayment-calculation.md,spec/06-vat-calculation-and-rounding.md,spec/09-ksa-validation-rules.md}`, `docs/04-invoices.md`, `skills/fatoora-kit-troubleshooting/references/codes.md`, `skills/fatoora-kit/references/{api.md,recipes.md}`, `src/Invoice/*`; forum threads cited inline (`internal/zatca/forum/`). Official: XML Implementation Standard v1.2 (https://zatca.gov.sa/ar/E-Invoicing/SystemsDevelopers/Documents/20230519_ZATCA_Electronic_Invoice_XML_Implementation_Standard_%20vF.pdf), Data Dictionary v1.2 (https://zatca.gov.sa/ar/E-Invoicing/SystemsDevelopers/Documents/20230519_EInvoice_Data_Dictionary%20vF.xlsx), both in `internal/zatca/official/`.

With `Invoice.simplified/standard` and `egs.sign` most of these rules are enforced for you: a violation is an `InvalidInput` with the rule id, the input `path` and a `fix`. Hand-written or foreign XML hits them at `egs.check` or at ZATCA.

## Contents

- [Precedence of rules](#precedence-of-rules)
- [Required fields by type](#required-fields-by-type)
- [Seller](#seller)
- [Buyer](#buyer)
- [VAT categories and VATEX codes](#vat-categories-and-vatex-codes)
- [Amounts, rounding, decimals](#amounts-rounding-decimals)
- [Allowances and charges](#allowances-and-charges)
- [Lines and units](#lines-and-units)
- [Credit and debit notes](#credit-and-debit-notes)
- [Prepayments](#prepayments)
- [Currency](#currency)
- [Dates and times](#dates-and-times)
- [Flags and special invoices](#flags-and-special-invoices)
- [Payment means](#payment-means)
- [Most common rejections and fixes](#most-common-rejections-and-fixes)

## Precedence of rules

KSA rules (`BR-KSA-*`) override EN 16931 (`BR-*`, `BR-CO-*`, `BR-S-*`...) which override UBL. Validation order (local `egs.check`): XSD, EN 16931, KSA, QR, SIGNATURE, PIH. Rule families:

| Prefix | Family |
|---|---|
| `BR-nn`, `BR-CO-nn`, `BR-CL-nn`, `BR-DEC-nn` | EN 16931 core, calculations, code lists, decimals |
| `BR-S/Z/E/O-nn` | per VAT category |
| `BR-KSA-nn` | ZATCA business rule |
| `BR-KSA-F-nn` | format rule |
| `BR-KSA-DEC-nn`, `BR-KSA-CL-nn`, `BR-KSA-EN16931-nn` | KSA decimals, code lists, tightened EN rules |

## Required fields by type

| Field | Simplified | Standard | Rule / kit input |
|---|---|---|---|
| Invoice number | yes | yes | BR-02 / `number` |
| UUID | yes | yes | BR-KSA-03 / `uuid` (default random v4) |
| Issue date, time | yes | yes | BR-KSA-04, 70, F-01 / defaults now (Riyadh) |
| Type code and 7-character name `NNPNESB` | yes | yes | BR-KSA-05, 06 / `type`, `flags` |
| Profile id `reporting:1.0` | yes | yes | fixed |
| Currency, tax currency | yes | yes | BR-KSA-68 / `currency` |
| Seller name, id, VAT number, address | yes | yes | BR-KSA-08, 09, 39, 40 / EGS `seller` |
| Buyer name, address, VAT or other id | no | **yes** | BR-KSA-42, 63, 81... / `buyer` |
| Supply date | no | **yes** | BR-KSA-15 / `supplyDate` |
| Lines: name, quantity, net price, VAT category and rate | yes | yes | `lines` |
| Totals, VAT breakdown | yes | yes | computed |
| ICV, PIH, QR | yes | yes | `egs.sign` |
| Cryptographic stamp (signature) | **yes** (BR-KSA-60) | no (ZATCA stamps it on clearance); the kit signs both | `egs.sign` |
| Reason, original invoice reference | notes only | notes only | BR-KSA-17, 56 |

## Seller

| Field | Rule |
|---|---|
| VAT number (BT-31) | 15 digits, first and last `3` (BR-KSA-39/40). **Must equal the certificate's** (else `certificate-permissions`) |
| Seller id (BT-29) | exactly one scheme: `CRN`, `MOM`, `MLS`, `700`, `SAG`, `OTH` (BR-KSA-08) |
| Id format warnings | `BR-KSA-F-07..11`: TIN 10 digits starting 3; CRN 10 digits; `700` 10 digits starting 7; NAT starts 1; IQA starts 2 (warnings since SDK 3.4.4, 2025-08-26) |
| Address | street, building number (**4 digits**), district, city, postal code (**5 digits**), country `SA`; additional number, if given, 4 digits (BR-KSA-09/37/66) |
| VAT group | group VAT number goes in the certificate (`groupVatNumber`); the CSR organization unit holds the 10-digit TIN |
| Name | Registered name as with ZATCA. QR tag 1 and XML name must match (`sellerName`) |

The seller comes from the EGS record; do not set `seller` on invoices.

## Buyer

| Case | Needed | Rule |
|---|---|---|
| Simplified B2C | nothing; if given, must be valid | optional |
| Standard (B2B/B2G) | `name`, `address`, and either `vatNumber` (15 digits `3…3`) or `otherId` | BR-KSA-42, 14, 81, 44, 63, 67, 10 |
| Standard, Saudi address | street, building (4 digits), district, city, postal code (5 digits) | BR-KSA-63, 67 |
| Standard, non-Saudi address | street, city, country | BR-KSA-10 |
| Export invoice | no buyer VAT number; use `otherId` | BR-KSA-46 |
| Summary invoice | buyer name and supply period `{ start, end }` | BR-KSA-71, 72 |
| `VATEX-SA-EDU` / `VATEX-SA-HEA` | buyer national id (`otherId: { scheme: "NAT", value }`), and buyer name on simplified | BR-KSA-49, 25 |
| B2G (contract flag) | `contractReference` | BR-KSA-92 |
| Buyer phone | starts with `0` or `+`, then 4 to 15 digits | BR-KSA-85 |
| Buyer emails | several separated by `;` | BR-KSA-86 |

Buyer `otherId` schemes: `TIN`, `CRN`, `MOM`, `MLS`, `700`, `SAG`, `NAT`, `GCC`, `IQA`, `PAS`, `OTH`. Format checks BR-KSA-F-07..F-13 (10 digits and prefixes; no spaces; not a repeated digit or sequence). **Real-world**: BR-KSA-F-07 warnings on valid TINs and BR-KSA-100 warnings on valid buyer VAT numbers were reported (forum 8156, 10953, 10981): they are warnings; invoices are accepted (202).

## VAT categories and VATEX codes

| Category | Meaning | Rate | Needs | kit helper |
|---|---|---|---|---|
| `S` | Standard | 15% (BR-KSA-84 limits `S` to 5% or 15%; kit default 15) | nothing | `Vat.standard` |
| `Z` | Zero-rated | 0 | VATEX code and reason (BR-KSA-23/CL-04) | `Vat.zero(code)` |
| `E` | Exempt | 0 | VATEX code and reason | `Vat.exempt(code)` |
| `O` | Out of scope / not subject | **0 required** (BR-KSA-11/12/13); tax amount 0 | reason text (BR-O-10, BR-KSA-24) with `VATEX-SA-OOS` | `Vat.outOfScope(reason)` |

Only `S`, `Z`, `E`, `O` are valid (BR-KSA-18).

Zero-rated (`Z`): `VATEX-SA-32` export of goods; `-33` export of services; `-34-1` international transport of goods; `-34-2` international passenger transport; `-34-3` services connected to international passenger transport; `-34-4` qualifying means of transport; `-34-5` services relating to goods/passenger transport (Art. 25); `-35` medicines and medical equipment; `-36` qualifying metals; `-EDU` private education to citizens; `-HEA` private healthcare to citizens; `-MLTRY` qualified military goods.
Exempt (`E`): `VATEX-SA-29` financial services; `-29-7` life insurance; `-30` real estate transactions.
Out of scope (`O`): `VATEX-SA-OOS` (free-text reason required).

Do not invent codes: the `34-` series stops at `34-5`; `VATEX-SA-34-6`, `-34-7` and `VATEX-SA-DUTYFREE` are not valid. Codes such as `VATEX-SA-ROYALDECREE` seen in single sources need checking against the current standard (**verify on zatca.gov.sa**). `VATEX-SA-EDU` and `-HEA` are not allowed on simplified invoices per the kit docs (the rule BR-KSA-25 requires buyer name on simplified; check the current rule text before relying on either).

One VAT breakdown per distinct (category, rate) pair among lines, document allowances and charges. `Invoice.*` builds it. Taxable amount (BT-116) = sum of line net amounts + document charges - document allowances. Tax amount (BT-117) = taxable amount x rate / 100.

```ts
import { Invoice, Vat } from "fatoora-kit"

export const mixed = Invoice.simplified({
  number: "INV-9",
  payment: { means: "card" },
  lines: [
    { name: "Latte", quantity: 2, unitPrice: "14.00" }, // S 15%
    { name: "Paracetamol", quantity: 1, unitPrice: "9.50", vat: Vat.zero("VATEX-SA-35") }, // Z
    { name: "Lease", quantity: 1, unitPrice: "100.00", vat: Vat.exempt("VATEX-SA-30") }, // E
    { name: "Government fee", quantity: 1, unitPrice: "20.00", vat: Vat.outOfScope("Government fee") } // O
  ]
})
```

## Amounts, rounding, decimals

Official rules (spec section 10):

- Rounding is **half-up**.
- All document totals rounded to **2 decimals**; rounding only on **final** results, never on intermediate values.
- The VAT total is rounded at document level, **not** as a sum of rounded line VAT amounts.
- Line net amount (BT-131) = (item net price BT-146 / base quantity BT-149) x quantity BT-129, rounded to 2 decimals; allowance and charge amounts are rounded separately.
- Amounts: max 2 decimals (BR-DEC, BR-KSA-DEC-*). Percentages 0 to 100, max 2 decimals. Prices may use more decimals (up to 4 per the standard's rounding table) but the line net is 2.
- No negative amounts, quantities or prices (BR-KSA-F-04, BR-27): reverse a sale with a credit note.

In the kit: amounts are decimal **strings** (`"14.00"`), exact. Numbers are accepted but floats can hide errors. `Invoice.*` computes lines, allowances, charges, VAT breakdown and totals together, so BR-CO-10/13/15/16 and BR-S-08 hold. Do not recompute or patch totals.

Real-world: BR-KSA-EN16931-11 and BR-S-08 warnings and errors appear when prices with many decimals, per-line vs per-document VAT, or discounts applied twice disagree (forum 1151, 1421, 2253, 2629, 3703, 7654, 7827). ZATCA staff answers: keep line amounts to 2 decimals and compute from the line net amounts. In the kit the fix is: build the invoice with `Invoice.*` and never edit XML.

## Allowances and charges

| Level | Input | Rules |
|---|---|---|
| Line | `discount: { amount, reason?, reasonCode? }`, `charge: { amount, reason, reasonCode }` | amount VAT-exclusive |
| Price | `priceDiscount` (discount on the gross unit price, BT-147), `baseQuantity` (BT-149) | `baseQuantity` > 0 |
| Document | `allowances: [{ amount, reason?, reasonCode?, vat? }]`, `charges: [{ amount, reason, reasonCode, vat? }]` | `vat` default standard |

Rules: charge reason code from UNTDID 7161 (for example `CG`, `FC`) and reason text are mandatory on charges (BR-KSA-19/20/21/22, BR-KSA-CL-06); allowance codes from UNTDID 5189. Document-level allowances and charges are included in the taxable amount of their VAT group.

## Lines and units

- Unit code: UN/ECE Recommendation 20 (`PCE`, `HUR`, `KGM`, ...), default `PCE`. Codes not in Rec 20 are rejected (forum 4672).
- Item name is required; seller, buyer, standard item ids optional.
- Keep field lengths reasonable: BR-KSA-F-06-Cnn rules reject over-long or short fields; the message names the field (forum 9427).
- Arabic text is fine; keep XML as UTF-8 and never re-encode a signed invoice.

## Credit and debit notes

| Rule | Input |
|---|---|
| Type | `type: "credit-note"` (381) or `"debit-note"` (383) |
| Reason (BR-KSA-17) | `reason: "..."`, written in `PaymentMeans/InstructionNote` |
| Reference (BR-KSA-56) | `original: signed.invoice` or `{ number, issueDate? }` (array allowed) |
| Subtype | follows the invoice it amends: standard note is cleared, simplified note is reported and signed |
| Chain | next ICV on the same EGS; PIH = hash of the previous document in time, not of the original invoice |
| Payment means | default `cash` on notes |
| Amounts | positive; a credit note represents the reduction |

Notes of a simplified invoice may need buyer data if the original did. A note for a standard invoice needs `buyer` and `supplyDate`.

## Prepayments

- An advance-payment invoice has type code `386` (`type: "prepayment"`). It is a normal invoice (standard or simplified flow) for the advance.
- The **final invoice** deducts it: for every prepayment VAT category it adds a zero-amount deduction line referencing the prepayment invoice (id, date, time, type 386: BR-KSA-73 to 82), and sets the prepaid amount BT-113 = sum of prepayment taxable amounts (KSA-31) + sum of prepayment VAT amounts (KSA-32). The payable amount is the remainder.
- Kit: `prepayments: [{ invoice: advance.invoice, amount: "1000.00", vat?, name? }]`, `amount` **excluding VAT**, one entry per VAT category. `totals.prepaid` is the VAT-inclusive total. Use `paid` only for money received without a prepayment invoice (BR-KSA-80 requires BT-113 to equal the prepayments).
- Sign and submit the prepayment invoice **first**; the final invoice references it by number, date and time.

## Currency

- Document currency is any ISO 4217 code; the tax currency is SAR (BR-KSA-68). Totals stay in the document currency; the VAT total in SAR is also written (BT-111, rounded half up).
- Kit: `currency: { code: "USD", rate: "3.75" }` (SAR per 1 unit). No rate gives `INPUT-EXCHANGE-RATE`. Exchange-rate block rules BR-KSA-87/88/89/90/97 are generated for you.

## Dates and times

- `YYYY-MM-DD`, **Gregorian only** (BR-KSA-F-01, enforced 2025-06-22; Hijri dates are rejected). Applies to issue date, supply dates and prepayment dates.
- Issue date not in the future (BR-KSA-04): keep the signing host on NTP. Time `HH:mm:ss` (BR-KSA-70), Saudi local time (UTC+3) by default in the kit. QR tag 3 is UTC with `Z` and is derived for you.
- Supply date (standard) on or before the end of the supply period (BR-KSA-35/36).
- Simplified invoices must be reported within 24 hours of issue (BR-KSA-98, a warning that appears in the response when late).

## Flags and special invoices

| Flag | Standard | Simplified | Notes |
|---|---|---|---|
| `thirdParty` | yes | yes | issued by a third party for the seller; the certificate only allows its own VAT number (`certificate-permissions`, forum 668), so a third party needs a CSID per seller VAT number. A forum question on exactly this (668) got no definitive answer: **verify on zatca.gov.sa** |
| `nominal` | yes | yes | supply without consideration |
| `summary` | yes | yes | needs buyer name and `supplyPeriod` |
| `export` | yes | no | zero-rated; no buyer VAT number; not with `selfBilled` |
| `selfBilled` | yes | no | B2B only |

## Payment means

`payment.means`: `cash`, `credit`, `bank-transfer`, `card`, `other` (mapped to UNTDID 4461 codes: BR-KSA-16). `terms` free text; `account` for bank details.

## Most common rejections and fixes

| Code | Cause | Fix |
|---|---|---|
| BR-KSA-17 | note without reason | `reason` |
| BR-KSA-56 | note without original | `original` |
| BR-KSA-15 | standard without supply date | `supplyDate` |
| BR-KSA-42 / 81 / 14 / 10 / 63 / 67 | standard buyer incomplete | `buyer: { name, vatNumber or otherId, address }` |
| BR-KSA-39 / 40 | seller VAT number format | 15 digits `3…3` |
| BR-KSA-08 | seller id missing or several | exactly one of `crn` / `otherId` |
| BR-KSA-84 | VAT rate not allowed | use `Vat.standard` (15) or a plain 5 |
| BR-KSA-11 / 12 / 13 | `O` with rate not 0 | `Vat.outOfScope(reason)` |
| BR-KSA-23 / 24 / 69 / CL-04 / 83 | `E` / `O` / `Z` without VATEX code or reason | `Vat.exempt/zero/outOfScope` |
| BR-KSA-49 / 25 | `VATEX-SA-EDU/HEA` without buyer id or name | `buyer.otherId` NAT, `buyer.name` |
| BR-KSA-19 to 22, CL-06 | charge without reason code or text | `reasonCode`, `reason` |
| BR-KSA-F-01 | date not Gregorian ISO | `YYYY-MM-DD` |
| BR-KSA-04 | issue date in the future | keep clock correct |
| BR-KSA-80 | prepaid total differs from prepayments | use `prepayments`, not `paid` |
| BR-CO-15, BR-S-08, BR-KSA-EN16931-11 | totals or taxable amount differ (rounding) | build with `Invoice.*`; 2-decimal line amounts |
| BR-KSA-98 | simplified reported after 24 h (warning) | report sooner; use an Outbox |
| BR-KSA-F-07..11, BR-KSA-100 | id format / registration status (warnings) | check ids; accepted with warnings |

More codes with causes and fixes: [07-troubleshooting.md](07-troubleshooting.md); fuller per-input list in skill `fatoora-kit-troubleshooting` (`references/codes.md`). Rule text: `.agents/skills/zatca-fatoora/references/spec/08-*.md` and `09-*.md`, the SDK schematrons in `internal/zatca/official/sdk/`.
