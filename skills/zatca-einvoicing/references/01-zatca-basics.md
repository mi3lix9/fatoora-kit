# ZATCA e-invoicing basics

Sources: `internal/zatca/official/pdf/E-Invoicing-Regulations-en.txt`, `E-Invoicing-Implementation-Resolution-en-2023-05-19.txt`, `E-Invoicing-Detailed-Technical-Guideline-en.txt`, `E-Invoicing-Detailed-Guideline-en.txt`, `Security-Features-Implementation-Standards-v1.2-2023-05-19.txt`, `internal/zatca/official/html/Roll-out-phases-en-2026-12-09.md`; `.agents/skills/zatca-fatoora/references/{xml-standard,spec/01}`. Public: https://zatca.gov.sa/en/E-Invoicing/Introduction/Pages/Roll-out-phases.aspx, https://zatca.gov.sa/en/E-Invoicing/Introduction/LawsAndRegulations/Documents/E-invoicing-Regulations.pdf, https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Documents/E-invoicing-Detailed-Technical-Guideline.pdf

## Contents

- [Vocabulary](#vocabulary)
- [Phases and waves](#phases-and-waves)
- [Who must comply](#who-must-comply)
- [Invoice types and flows](#invoice-types-and-flows)
- [Credit and debit notes](#credit-and-debit-notes)
- [The EGS](#the-egs)
- [CSIDs](#csids)
- [The ICV / PIH chain](#the-icv--pih-chain)
- [QR code](#qr-code)
- [Human-readable copy and PDF/A-3](#human-readable-copy-and-pdfa-3)
- [Record keeping](#record-keeping)
- [What fatoora-kit does for you](#what-fatoora-kit-does-for-you)

## Vocabulary

| Term | Meaning |
|---|---|
| ZATCA | Zakat, Tax and Customs Authority, the regulator |
| FATOORA | ZATCA's e-invoicing platform (portal + APIs) |
| ERAD | ZATCA's taxation portal; its credentials (TIN or registered email + password) are the single sign-on for the FATOORA portal |
| EGS | E-invoicing Generation Solution (unit): the software/device that creates and signs invoices |
| CSR | Certificate Signing Request, built by the EGS |
| CSID | Cryptographic Stamp Identifier: an X.509 certificate issued by ZATCA plus an API secret |
| CCSID / PCSID | Compliance CSID (for ZATCA's sample checks) / Production CSID (for live invoices) |
| OTP | One-time password from the FATOORA portal, needed to get a CSID (onboarding) or renew one |
| ICV | Invoice Counter Value, the per-EGS sequence number |
| PIH | Previous Invoice Hash: hash of the previous document of the same EGS |
| Clearance | Submit a standard invoice before delivery; ZATCA validates and stamps it |
| Reporting | Submit a simplified invoice after issuing it (within 24 h) |
| BR-KSA-nn | ZATCA business rule id (KSA rules override EN 16931, which overrides UBL) |
| VATEX-SA-* | ZATCA VAT exemption / zero-rating reason codes |

## Phases and waves

| Phase | From | What |
|---|---|---|
| Phase 1, Generation | 2021-12-04 (all resident taxpayers) | Issue e-invoices in the specified format, store them, include a QR (tags 1 to 5). No transmission |
| Phase 2, Integration | 2023-01-01, in waves | Integrate with FATOORA: sign (cryptographic stamp), QR tags 6 to 9 for simplified, clearance and reporting |

- ZATCA assigns each taxpayer group to a wave and **notifies taxpayers at least six months before** their wave starts (roll-out page).
- The wave table (which turnover threshold in which wave, with dates) is an image on the ZATCA page and **was not captured**: **verify on zatca.gov.sa** (roll-out phases page) which wave a taxpayer is in. Do not state wave dates from memory.
- Phase 2 can be tested before the wave date; ZATCA publishes an end-to-end onboarding video for developers (see [08](08-internals-and-changelog.md)).

## Who must comply

From the E-invoicing Regulation (art. 3) and the Resolution (clause First):

| Subject | Obligation |
|---|---|
| Taxable person resident in the Kingdom | Issue e-invoices for every transaction that needs a tax invoice, plus e-notes where the VAT law requires |
| A customer or third party issuing tax invoices on behalf of a resident taxable person (self-billing, third-party billing) | Same obligation |
| Persons not resident in the Kingdom | Not required to issue e-invoices or notes for supplies taxed in KSA |

In scope (Resolution): taxable supplies (standard or zero rate), exports, intra-GCC supplies, nominal supplies, and payments received before a supply (prepayments). **Out of scope**: fully exempt supplies (and prepayments for them), reverse-charge supplies, imports.

To use the FATOORA portal a taxpayer's VAT (TRN) status must be **Active** or **Reactive**. Deregistered or suspended taxpayers lose access (a 90-day read-only buffer applies after a status change) (Detailed Technical Guideline 3.3.1).

Whether a specific company is in scope is a legal question: **verify on zatca.gov.sa** or with the company's tax adviser.

## Invoice types and flows

| | Standard tax invoice | Simplified tax invoice |
|---|---|---|
| Typical use | B2B, B2G | B2C |
| UBL type code | `388`, name `01xxxxx` | `388`, name `02xxxxx` |
| Phase 2 flow | **Clearance** (before sharing with the buyer) | **Reporting** (within 24 h of issue) |
| Who signs | You sign; ZATCA validates and adds its own stamp and QR | You sign; ZATCA does **not** stamp it |
| Legal document | The cleared XML returned by ZATCA | Your signed XML (QR is the carrier) |
| Buyer data | Required (name, address, VAT or other id) and supply date | Optional (more needed for summary invoices and VATEX-SA-EDU/HEA) |
| QR tags | 1 to 8 when signed locally (ZATCA SDK; older text says 1 to 6); buyers get the cleared QR | 1 to 9 |
| Endpoint | `POST /invoices/clearance/single` | `POST /invoices/reporting/single` |
| If ZATCA is down | Cannot hand over the invoice (queue is not allowed by kit) | Hand over, queue, report within 24 h |

Invoice flags (7-character type name `NNPNESB`): third party, nominal, export, summary, self-billed. Self-billing is B2B only and forbidden together with export (BR-KSA-07). Standard invoices may carry all flags; simplified only third party, nominal, summary (BR-KSA-31).

When ZATCA switches clearance off (HTTP 303 or a 400 "Clearance is deactivated"), standard invoices are sent to the reporting endpoint instead; no ZATCA stamp is returned. fatoora-kit handles this (see [04](04-api-endpoints-and-statuses.md#clearance-off-303)).

## Credit and debit notes

- Same UBL root `Invoice`; type code `381` (credit) or `383` (debit); subtype `01` / `02` follows the invoice amended.
- Mandatory: the reason (BR-KSA-17, written into `PaymentMeans/InstructionNote`) and a billing reference to the original invoice (BR-KSA-56).
- A note against a standard invoice is **cleared**; against a simplified invoice is **reported** and signed (BR-KSA-60).
- They join the **same ICV/PIH chain** as invoices: next ICV, PIH = hash of whatever document came immediately before (not the referenced invoice).
- Prepayment (advance) invoices use type `386`; the final invoice deducts them (BR-KSA-73 to 82). See [05](05-invoice-content-rules.md#prepayments).

## The EGS

One EGS = one signing unit with its own private key, certificates and chain. Typical mappings: one POS terminal, one branch server, or one server per tenant branch. Rules:

- Two EGS never share ICV/PIH. Do not copy keys between devices to "share a chain".
- The kind it may sign (standard, simplified, both) is fixed when its CSR is made (title flags `1000`, `0100`, `1100`).
- Each EGS is onboarded with its own OTP. Revoking a CSID in the portal deactivates that EGS permanently; onboard a new one.
- The FATOORA portal lists all EGS onboarded by the taxpayer and shows statistics (accepted, accepted with warnings, rejected, last 12 months).

## CSIDs

| | Compliance CSID (CCSID) | Production CSID (PCSID) |
|---|---|---|
| Obtained by | CSR + OTP | the compliance CSID plus passing ZATCA's compliance checks |
| Used for | sending sample invoices to `/compliance/invoices` | clearance, reporting, renewal |
| Validity | short working credential | certificate `NotAfter` up to 60 months (Security Features standard) |

- A CSID is a **certificate** (the API returns it base64 as `binarySecurityToken`) plus a **secret**. API auth is HTTP Basic with token as user and secret as password.
- It is created **once** per device, not per invoice, and renewed before expiry with a fresh OTP.
- A sandbox/test CSID cannot be used in the core solution, and the VAT number used to get a test CSID must match the VAT number in every later invoice and QR signed with it (Developer Portal Manual 2.3.8 / 2.3.9).

## The ICV / PIH chain

- ICV: 1 for the first document of the EGS, then +1.
- PIH: base64 SHA-256 of the previous document (invoice or note). The first document uses the seed: the hash of the string `"0"` (the kit's `INITIAL_PIH`).
- The hash is computed over canonical XML with three nodes removed (extensions, `cac:Signature`, the QR reference), so it equals the XAdES digest and QR tag 6.
- The chain is stateful and must be saved atomically with the issued invoice. A skipped or reused ICV, or a PIH that does not match, is rejected (KSA-13, BR-KSA-33/34).
- ZATCA deduplicates by hash for 24 hours: a repeated submit returns 208 (clearance) or 409 (reporting) (see [04](04-api-endpoints-and-statuses.md)).

## QR code

Base64 TLV (tag, one length byte or BER long form, value) embedded in the invoice and printed on the human copy.

| Tag | Content | Simplified | Standard |
|---|---|---|---|
| 1 | Seller name | yes | yes |
| 2 | Seller VAT number | yes | yes |
| 3 | Issue timestamp, ISO 8601 UTC with `Z` | yes | yes |
| 4 | Invoice total with VAT | yes | yes |
| 5 | VAT total | yes | yes |
| 6 | Invoice hash (= `ds:DigestValue`) | yes | yes |
| 7 | ECDSA signature (= `ds:SignatureValue`) | yes | no |
| 8 | Public key (DER SPKI) | yes | no |
| 9 | ZATCA CA signature over the stamp key | yes | no |

For a standard invoice the QR to show the buyer comes from the **cleared** XML (`submitted.clearedQr`). Tags 6 and 7 are copied from the signed XML, never recomputed. `fatoora-kit` builds and verifies all of this; never rebuild a QR by hand.

## Human-readable copy and PDF/A-3

| Invoice | Deliverable |
|---|---|
| Standard | PDF/A-3 with the **cleared** XML embedded (PDF/A-3 is the profile that allows embedded files; a plain PDF does not satisfy it) |
| Simplified | Printed or PDF receipt with the QR; keep the signed XML |

The printed fields follow the Data Dictionary visibility columns (v1.2 reduced what must be printed on simplified copies). Arabic labels are common; plan for RTL. `fatoora-kit/pdf` produces a bilingual PDF/A-3b and thermal receipts, with the right XML embedded.

## Record keeping

- The Resolution requires the solution to protect invoices from alteration or deletion and to let the taxpayer **save and archive** them in the specified format **without an internet connection**.
- Record-keeping rules come from VAT Implementing Regulation art. 66 (cited by the E-invoicing Regulation). **The retention period is not stated in the sources we hold: verify on zatca.gov.sa** before setting a deletion policy. Never delete before verifying.
- ZATCA monitors repeated 208 responses and may contact taxpayers: the cleared invoice must be stored on first receipt, not fetched again.
- Archive per invoice: the signed XML, the cleared XML (standard), the PDF, the ZATCA response (status and warnings), the ICV and hash.

## What fatoora-kit does for you

| Requirement | Package |
|---|---|
| UBL 2.1 XML, totals, VAT breakdown, rounding | `Invoice.simplified/standard` |
| ICV, PIH, canonical hash, XAdES ECDSA signature, QR | `egs.sign` |
| CSR (secp256k1, template per environment, title flags) | `egs.onboard` |
| Compliance samples, PCSID, renewal | `egs.onboard`, `egs.renew` |
| XSD, EN 16931, KSA, QR, signature, PIH checks | `egs.check` (also run by `egs.submit`) |
| Reporting, clearance, duplicates, 303 fallback | `egs.submit` |
| PDF/A-3b, receipts, QR PNG/SVG | `fatoora-kit/pdf`, `Qr` |
| Not done for you | OTP, durable storage, scheduling, archiving, legal retention, monitoring |
