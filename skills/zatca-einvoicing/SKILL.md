---
name: zatca-einvoicing
description: >-
  End-to-end guide to Saudi e-invoicing (ZATCA / FATOORA Phase 2) with the `fatoora-kit` npm
  package: what ZATCA requires (Phase 1 vs Phase 2, waves, standard B2B clearance vs simplified
  B2C reporting, credit/debit notes, EGS, CSID, ICV/PIH chain, QR, PDF/A-3), how to get access
  (FATOORA portal, OTP, simulation portal, developer portal sandbox, API base URLs), and how to
  go from zero to production: onboarding, signing, submitting, exporting, renewal, outbox,
  testing. Covers every API endpoint and status (200/202/208/303/400/401/406/409/500), invoice
  content rules (VAT S/Z/E/O, VATEX, buyer rules, rounding, prepayments) and a troubleshooting
  index of real BR-KSA / BR- / QRCODE_INVALID / Invalid-OTP / certificate-permissions errors.
  Use for any task that mentions ZATCA, FATOORA, e-invoice Saudi, Phase 2, OTP, CSID, EGS,
  onboarding, clearance, reporting, QR, BR-KSA codes, or code that imports `fatoora-kit`.
---

# ZATCA e-invoicing with fatoora-kit

Goal: take a developer from zero to production Phase 2 invoicing. `fatoora-kit` is an unofficial TypeScript SDK (Effect v4 + Promise API). It handles the XML, hash chain, signing, QR, CSR and HTTP. You still own: getting an OTP from the taxpayer, valid business data, durable storage, retries, archiving and renewal.

Deeper skills for the package itself: `fatoora-kit` (API), `fatoora-kit-adapters` (store, KMS, outbox), `fatoora-kit-troubleshooting` (error tags). This skill covers the ZATCA side and the whole journey.

## What ZATCA requires (30-second model)

| Topic | Rule |
|---|---|
| Phase 1 (since 2021-12-04) | Generate and store e-invoices (UBL XML) with a QR (tags 1 to 5). No transmission |
| Phase 2 (from 2023-01-01, in waves) | Sign invoices, add QR tags 6 to 9, send to ZATCA. ZATCA notifies each taxpayer of its wave at least 6 months ahead |
| Standard invoice (B2B, subtype 01) | **Clearance**: send to ZATCA first; ZATCA stamps it; the returned XML is the legal invoice; only then give it to the buyer |
| Simplified invoice (B2C, subtype 02) | **Reporting**: sign locally, hand over now (QR is the proof), report within **24 hours** |
| Credit / debit notes | Same UBL `Invoice` root (type 381 / 383), need a reason and a reference to the original, same flow as the invoice they amend, same chain |
| EGS | One signing unit (POS, server, branch). Has its own key, certificates and ICV/PIH chain |
| CSID | Certificate + secret from ZATCA. Compliance CSID (samples) then Production CSID (live). Valid up to 5 years |
| Chain | Every document carries ICV (counter +1) and PIH (hash of the previous document), per EGS |
| Human copy | Standard: PDF/A-3 with the cleared XML embedded. Simplified: receipt with the QR |

Details: [references/01-zatca-basics.md](references/01-zatca-basics.md).

## Journey, step by step

1. **Pick the environment.** Start in the sandbox, then simulation, then production. [references/02-getting-access.md](references/02-getting-access.md)
2. **Get an OTP** (simulation and production): only the taxpayer's **main account** can generate it: log into https://fatoora.zatca.gov.sa/ with the main ERAD credentials, opens "Onboard new solution unit/device", generates one OTP per device. Valid **1 hour**, single use. Sandbox OTPs come from the Integration Sandbox page of the developer portal, https://sandbox.zatca.gov.sa/ (free developer account).
3. **Create and onboard the EGS** with `Egs.make` then `egs.onboard({ otp })`. It builds the CSR, gets the compliance CSID, sends the sample invoices, gets the production CSID.
4. **Build, sign, submit.** `Invoice.simplified` / `Invoice.standard` then `egs.sign` then `egs.submit`.
5. **Export.** Keep `Signed.xml` (simplified) or `submitted.clearedXml` (standard). Make PDF with `fatoora-kit/pdf`.
6. **Operate.** Durable store, outbox, renewal, monitoring. [references/06-operations.md](references/06-operations.md)

Full flow with Effect and Promise code: [references/03-onboard-sign-submit.md](references/03-onboard-sign-submit.md).

## Minimal working example (Promise)

```ts
import { Zatca, ZatcaError } from "fatoora-kit/promise"

await using zatca = await Zatca.create({ env: "sandbox", store: { path: "./.zatca" } })
const egs = await zatca.egs.make({
  id: "riyadh-pos-1",
  seller: {
    name: "Maximum Speed Tech Supply LTD",
    vatNumber: "399999999900003", // official sandbox test VAT number
    crn: "1010010000",
    address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
  },
  device: { solution: "Acme POS", model: "X1", serial: "0001" },
  branch: { name: "Riyadh Main", industry: "Retail" },
  issues: ["simplified"] // the certificate fixes which kinds this device may sign
})
await egs.onboard({ otp: "<OTP>" }) // sandbox: from the developer portal. Simulation / production: from the FATOORA portal
const info = await zatca.invoice.simplified({ number: "INV-1001", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }], payment: { means: "cash" } })
const signed = await egs.sign(info)
try {
  const result = await egs.submit(signed) // check, then report (simplified) or clear (standard)
  console.log(result.status)
} catch (e) {
  if (e instanceof ZatcaError && e.retryable) console.log("ZATCA down: resubmit the same `signed` later")
  else throw e
}
```

## API endpoints (what fatoora-kit calls)

Host `https://gw-fatoora.zatca.gov.sa/e-invoicing/<env>`; env path is `developer-portal` (sandbox), `simulation`, `core` (production). Headers: `Accept-Version: V2`, JSON, Basic auth with CSID token and secret.

| Call | Method and path | Auth | Kit method |
|---|---|---|---|
| Compliance CSID | `POST /compliance` (`OTP` header, body `{csr}`) | none | `egs.onboard` |
| Compliance invoice | `POST /compliance/invoices` | compliance CSID | `egs.onboard` |
| Production CSID | `POST /production/csids` (body `{compliance_request_id}`) | compliance CSID | `egs.onboard` |
| Renew CSID | `PATCH /production/csids` (`OTP` header, body `{csr}`) | production CSID | `egs.renew` |
| Reporting | `POST /invoices/reporting/single` | production CSID | `egs.report` |
| Clearance | `POST /invoices/clearance/single` (`Clearance-Status: 1`) | production CSID | `egs.clear` |

Statuses and the error each maps to: [references/04-api-endpoints-and-statuses.md](references/04-api-endpoints-and-statuses.md). In short: 200 ok, 202 ok with warnings, **208 / 409 duplicate = success**, 303 clearance switched off (kit falls back to reporting), 400 `InvoiceRejected`, 401/403 `Unauthorized`, 404 gateway / 5xx / 408 / 429 `FatooraUnavailable` (retry), 406 header problem.

## Rules that cause rejections

1. **New keys and CSRs are secp256k1**, not P-256 (ZATCA's default). Existing P-256 EGS keys with a ZATCA-issued certificate also sign and verify; the kit follows the key's curve. A new KMS key must be secp256k1.
2. **One chain per EGS.** `egs.sign` takes ICV and PIH atomically from the `EgsStore`. Never sign on two stores for one EGS. Never sign and discard (it advanced the chain).
3. **Never edit `Signed.xml`, `.hash`, `.qr`** or re-serialize the XML. Store it as text, byte for byte.
4. **Seller VAT number must equal the certificate's.** 15 digits, starts and ends with `3`. Sandbox: `399999999900003`. Mismatch gives `certificate-permissions`.
5. **Standard invoice:** hand the buyer `submitted.clearedXml`, not your own XML. **Simplified:** report within 24 h (use an outbox).
6. **208 and 409 are success.** Resubmit the same `Signed` after a crash; never re-sign.
7. **Only `FatooraUnavailable` is retried**, with the same bytes. A rejected invoice is fixed and re-issued as a new document.
8. **Dates are Gregorian `YYYY-MM-DD`** (BR-KSA-F-01, enforced 2025-06-22); issue date not in the future; times Riyadh local by default.
9. **The kind (`standard` / `simplified`) is fixed by the certificate** (CSR title flags). Another kind needs another EGS and onboarding.
10. **An EGS lives in one environment.** Sandbox to simulation to production means new EGS records, new OTPs, new CSIDs.
11. **Do not pin ZATCA TLS certificates**; use the system trust store. The old host `gw-apic-gov.gazt.gov.sa` is gone (since 2025-09-14).
12. **Secrets:** `egs.record`, store rows and KMS refs hold private keys and CSID secrets. Encrypt, never log, never commit.

## Invoice content cheat sheet

| Need | Do |
|---|---|
| 15% VAT | default `Vat.standard` |
| Zero-rated / exempt / out of scope | `Vat.zero("VATEX-SA-35")`, `Vat.exempt("VATEX-SA-30")`, `Vat.outOfScope("reason")` |
| Standard invoice | `buyer` (name, VAT or other id, address) and `supplyDate` |
| Credit / debit note | `type`, `original`, `reason` (BR-KSA-17, BR-KSA-56) |
| Prepayment | `type: "prepayment"`, later `prepayments: [{ invoice, amount }]` |
| Foreign currency | `currency: { code: "USD", rate: "3.75" }` (SAR per unit) |
| Amounts | decimal strings, never floats; the kit rounds half-up at the document level |

Field-level rules, VATEX list, rounding, common BR-KSA fixes: [references/05-invoice-content-rules.md](references/05-invoice-content-rules.md).

## Operating in production

| Concern | Use |
|---|---|
| Persist EGS records and chain | `EgsStore.layerSql` / `layerFile` with `encryptionKey`, or your own store proven with `conformance` |
| Key custody | KMS/HSM `Signer` (secp256k1, DER, uncompressed 65-byte public key) |
| ZATCA outage (simplified) | `Outbox` + one scheduled `drain` |
| Certificate expiry | `egs.status.warnings` (30 days ahead) then `egs.renew({ otp })` |
| Archive | keep signed or cleared XML, PDF/A-3, and the QR; do not rely on ZATCA to return them later |
| Tests | `ZatcaTest.layer(...)` from `fatoora-kit/testing`, no network |

Detail: [references/06-operations.md](references/06-operations.md).

## When something fails

Read the error tag and `issues[].fix` first, then look up the code. Index of real-world errors (Invalid-OTP, certificate-permissions, QRCODE_INVALID, BR-KSA-98, BR-KSA-F-07, BR-KSA-EN16931-11 and more) with cause and fix: [references/07-troubleshooting.md](references/07-troubleshooting.md).

## References

| File | Read when |
|---|---|
| [references/01-zatca-basics.md](references/01-zatca-basics.md) | Explaining or deciding anything about ZATCA obligations, invoice types, chain, QR, PDF, retention |
| [references/02-getting-access.md](references/02-getting-access.md) | Getting OTPs, portals, base URLs, certificate templates, moving between environments |
| [references/03-onboard-sign-submit.md](references/03-onboard-sign-submit.md) | Writing the code: onboarding, signing, submitting, exporting, promotion to production |
| [references/04-api-endpoints-and-statuses.md](references/04-api-endpoints-and-statuses.md) | Raw API shapes, status codes, how the kit maps them |
| [references/05-invoice-content-rules.md](references/05-invoice-content-rules.md) | Building valid invoices: fields, VAT, buyers, rounding, notes, prepayments |
| [references/06-operations.md](references/06-operations.md) | Stores, KMS, outbox, renewal, monitoring, testing, release checklist |
| [references/07-troubleshooting.md](references/07-troubleshooting.md) | Any rejection or onboarding failure |
| [references/08-internals-and-changelog.md](references/08-internals-and-changelog.md) | How hash, signature, QR and CSR work; ZATCA announcements timeline; unconfirmed facts |

Everything not confirmed in ZATCA's published documents or the developer forum is marked **verify on zatca.gov.sa**. When ZATCA's current documents disagree with this skill, trust ZATCA.
