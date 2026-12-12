# Rule codes by cause

Codes come from the official SDK (R3.4.8) schematron, so local and ZATCA codes match. Each `Issue.fix` already holds a one-line fix; this page groups them by what you change in `fatoora-kit` input. Source: `src/Validation/Fixes.ts`, `src/Invoice/Check.ts`, `src/Egs/Checks.ts`. In SDK output and the forum a rule often appears as `KSA-13` or `KSA-17` for `BR-KSA-13/17`; only `KSA-13` (PIH) is a code of its own.

When you build with `Invoice.simplified/standard` and sign with `egs.sign`, most of these cannot occur: they show up when XML is produced elsewhere, edited, or the input is incomplete.

## Document type and flags

| Code | Cause | Change |
|---|---|---|
| BR-KSA-03 | UUID has characters other than letters, digits, dashes, dots | omit `uuid` (random v4) |
| BR-KSA-04 | issue date in the future | `issueDate` today or earlier (default is now, Riyadh) |
| BR-KSA-05, BR-KSA-06 | invoice type code or `name` (NNPNESB) malformed | use `type` and the constructor of the right kind; do not hand-write |
| BR-KSA-07 | self-billed together with export | one of `flags.export`, `flags.selfBilled` |
| BR-KSA-31 | simplified with `export`/`selfBilled` | those flags exist on `Invoice.standard` only |
| BR-KSA-17 | credit/debit note without reason | `reason` |
| BR-KSA-56 | note without original invoice reference | `original` |
| BR-KSA-15 | standard without supply date | `supplyDate` |
| BR-KSA-35, BR-KSA-36 | latest delivery before / without actual delivery | `supplyDate` before or equal to `supplyPeriod.end` |
| BR-KSA-71, BR-KSA-72 | summary invoice without buyer name / supply period | `buyer.name`, `supplyPeriod: { start, end }` (end not before start) |
| BR-KSA-92 | B2G (contract flag) without contract reference | `contractReference` |
| BR-KSA-98 | **warning**: reported more than 24 h after issue | report sooner; use an `Outbox` |

## Parties

| Code | Cause | Change |
|---|---|---|
| BR-KSA-08 | seller id missing or more than one | exactly one of `seller.crn` / `seller.otherId` |
| BR-KSA-09, BR-KSA-37, BR-KSA-66 | seller address incomplete; building not 4 digits; postal code not 5 digits | `seller.address` (ZATCA warns only: the invoice still builds and signs; fill the missing parts to clear the warning) |
| BR-KSA-39, BR-KSA-40 | seller VAT number missing / not 15 digits starting and ending with 3 | `seller.vatNumber` |
| BR-KSA-42 | standard buyer without name | `buyer.name` |
| BR-KSA-14, BR-KSA-81 | buyer without VAT number needs another id | `buyer.vatNumber` or `buyer.otherId: { scheme, value }` |
| BR-KSA-44, BR-KSA-99 | buyer VAT number malformed / empty | valid 15 digits, or omit the field |
| BR-KSA-10 | non-SA buyer address incomplete | `buyer.address: { street, city, country }` |
| BR-KSA-63, BR-KSA-67 | SA buyer address incomplete; postal code not 5 digits | street, building, district, city, postalCode |
| BR-KSA-46 | export invoice with buyer VAT number | remove `buyer.vatNumber`, use `otherId` |
| BR-KSA-85 | buyer phone format | starts with 0 or +, then 4 to 15 digits |
| BR-KSA-F-07 / F-08 / F-09 / F-10 / F-11 | other-id format: TIN 10 digits starting 3; CRN 10 digits; 700 10 digits starting 7; NAT 10 digits starting 1; IQA 10 digits starting 2 | correct `otherId.value` |
| BR-KSA-F-12, BR-KSA-F-13 | scheme id has spaces; id repeats one digit or is a sequence | fix `otherId` |
| BR-KSA-F-06-Cnn | field longer or shorter than the allowed length | shorten the named field (message names it) |
| BR-KSA-100 | **warning** from ZATCA about the buyer VAT registration status (BT-48), seen on valid numbers too (forum 10953, 10981) | verify the buyer's number; accepted with warnings |

## VAT, exemptions, amounts

| Code | Cause | Change |
|---|---|---|
| BR-KSA-18 | VAT category not S, Z, E, O | use the `Vat.*` helpers |
| BR-KSA-84, BR-KSA-DEC-01, BR-KSA-DEC-02 | rate or percentage not a plain 0 to 100 number (standard must be 15) | `Vat.standard`; no `%` signs |
| BR-KSA-11 / 12 / 13 | category O with rate not 0 | `Vat.outOfScope(reason)` |
| BR-KSA-23 / 24 / 69 / CL-04 / 83 | E, O, Z without VATEX code or reason | `Vat.exempt(code)`, `Vat.outOfScope(reason)`, `Vat.zero(code)` (reason defaults to the official text) |
| BR-O-10 | out of scope without reason | `Vat.outOfScope("Government fee")` |
| BR-KSA-25, BR-KSA-49 | `VATEX-SA-EDU`/`HEA`: buyer name (simplified) and buyer national id missing | `buyer.name`, `buyer.otherId: { scheme: "NAT", value }` |
| BR-KSA-19 / 20 / 21 / 22 | charge without reason code or reason | `charges: [{ amount, reason, reasonCode: "CG" }]` |
| BR-KSA-CL-06 | charge reason code not UNTDID 7161 | valid `reasonCode` |
| BR-KSA-F-04, BR-27, BR-KSA-DEC-01 | negative amount, quantity or price | positive values; reverse a sale with a credit note |
| BR-02, BR-22, BR-26, BR-DEC-01 | empty number; non-numeric quantity, price or amount | decimal strings such as `"14.00"` |
| BR-KSA-CL-01 / CL-02 / 68 / EN16931-01 / 02 | currency code, `currencyID` mismatch, tax currency, profile id | use the constructor; non-SAR via `currency: { code, rate }` |
| BR-KSA-87 / 88 / 89 / 90 / 97 | exchange rate block incomplete or wrong | `currency: { code: "USD", rate: "3.75" }` (SAR per unit) |
| INPUT-EXCHANGE-RATE, INPUT-BASE-QUANTITY | missing/invalid rate; base quantity not above 0 | pass them |
| BR-KSA-F-01 | date not `YYYY-MM-DD` Gregorian | Gregorian ISO date |
| BR-KSA-70, BR-KSA-F-02, F-05 | time format, charge indicator | `HH:mm:ss` |

## Totals and arithmetic (EN 16931)

`BR-CO-10`, `BR-CO-11`, `BR-CO-13`, `BR-CO-14`, `BR-CO-15`, `BR-CO-16`, `BR-S-08` (and `BR-Z-*`, `BR-E-*`, `BR-O-*` analogues), `BR-KSA-EN16931-03/07/11`, `BR-KSA-51/52/53`, `BR-KSA-DEC-03/04`: totals, taxable amounts or line amounts do not add up. Causes seen in the forum: rounding of prices with many decimals, tax per line vs per document, discounts applied twice (threads 1151, 7827, 1421, 2950).

Fix: build with `Invoice.*` and do not touch the XML: it computes line, allowance, charge, VAT-breakdown and total amounts together. `BR-KSA-EN16931-11` is usually a warning (line net amount); a mismatch there after hand edits means the XML was changed. If you must import foreign XML, `Invoice.parse(xml)` then rebuild.

## Prepayments

| Code | Cause | Change |
|---|---|---|
| BR-KSA-73 | prepayment reference lacks number, issue date or time | `prepayments: [{ invoice: advance.invoice, amount }]` (a `Signed.invoice` has them) |
| BR-KSA-79, BR-KSA-DEC-06 | prepaid amount not a number / negative / not 2 decimals | positive `amount` excluding VAT |
| BR-KSA-80 | prepaid total (BT-113) differs from the sum of prepayments | pass advances through `prepayments`, not `paid` |
| BR-KSA-74, 75, 76, 77, 78, 82, 93, 94, 95, 96 | prepayment line details | let `Invoice.*` write the deduction lines |

## QR (category QR)

| Code | Cause | Fix |
|---|---|---|
| `QRCODE_INVALID` | QR missing or not valid TLV/base64 | sign with `egs.sign`; do not rebuild the QR |
| `sellerName`, `vatRegistrationNumber`, `timeStamp` (warning), `invoiceTotal`, `vatTotal` | QR tags 1 to 5 differ from the invoice | invoice or QR was edited: re-sign |
| `hashedXml` | QR tag 6 differs from the invoice hash | invoice edited after signing: re-sign |
| `digital signature`, `publicKey`, `certificate signature` | QR tags 7, 8, 9 not those of the signature or certificate | re-sign; ZATCA reports the same as `CERTIFICATE_SIGNATURE_QRCODE_INVALID` / `INVOICE_SIGNATURE_VALUE_QRCODE_INVALID` |
| `QR-MISMATCH` | `Signed.qr` differs from the QR in `Signed.xml` | use the QR of the same `Signed` value |
| BR-KSA-27, BR-CL-KSA-14 | QR reference missing; attachment over 1000 chars | do not hand-write XML |

Simplified QR carries tags 1 to 9, standard tags 1 to 6 (standard QR to show customers: `submitted.clearedQr`).

## Signature and certificate (category SIGNATURE)

`invoiceSignedDataDigestValue` (invoice digest differs), `signatureValue` (ECDSA over SignedInfo fails), `xadesSignedPropertiesDigestValue`, `signingCertificateDigestValue`, `SIGNATURE-MISSING`, `SIGNATURE-INCOMPLETE`, `SIGNATURE-PROPERTIES-MISSING`, `SIGNATURE-INVALID`, `SIGNATURE-HASH-FIELD` (`Signed.hash` is not the XML's hash), BR-KSA-28/29/30/60 (signature block, simplified not signed). In the **sandbox**, `signatureValue` right after a successful onboarding means you signed with your own key: the sandbox production CSID is the SDK sample certificate, so use the SDK sample key there (`Signer.layerSandbox(pem)`; the issue's `fix` says so in the sandbox). Otherwise the cause is almost always a changed XML, serialization by another tool (re-indenting, re-ordering, re-encoding) after signing, or a certificate of another EGS. Fix: keep `Signed.xml` byte for byte (store as text, never re-serialize), or `egs.sign` again.

ZATCA-side signature errors: `certificate-permissions` / `SIGNATURE_ERROR` (seller VAT number differs from the certificate's, or a sandbox certificate used against another environment), `invalid-signing-certificate` (certificate expired, revoked, wrong environment).

## Chain (category PIH)

| Code | Cause | Fix |
|---|---|---|
| `KSA-13` | PIH differs from the previous invoice's hash (also BR-KSA-26/61 for a missing PIH) | sign through `egs.sign`; never reuse a PIH; one writer per EGS through a locking store |
| `ICV-INVALID` | ICV missing or not a number | sign through `egs.sign` |
| `ICV-AHEAD` | invoice ICV is beyond the chain head of this EGS | wrong EGS id or a store that lost writes |
| `PIH-HEAD-HASH` | invoice is the head ICV but its hash differs from the head's | invoice altered or re-signed after entering the chain |
| BR-KSA-33, BR-KSA-34 | ICV reference missing / not digits | do not hand-write XML |

`egs.check(signed, { previousHash })` takes the hash of the invoice just before; without it the chain head is used. For a duplicate ICV (two invoices with the same number in the chain) see `EgsStore.advance` in skill `fatoora-kit-adapters`.

## Schema (category XSD)

`XSD-UNAVAILABLE` (warning): the runtime cannot run WebAssembly (Cloudflare Workers, React Native), so the schema check was skipped and every other check ran. Not an invoice problem; check foreign XML on Node.

`XSD`: the XML is not valid UBL 2.1 (element order, missing element, bad type). One issue per schema error, with `xpath`. Only possible for XML not produced by `Invoice.toXml` / `egs.sign`: regenerate it with the SDK.
