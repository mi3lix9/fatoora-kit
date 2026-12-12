# Troubleshooting index

Sources: forum archive `internal/zatca/forum/` (index `errors-index.md`; threads cited by number, e.g. "forum 668" = `clearance/668-certificate-permissions.md`; ZATCA staff replies are those marked admin/moderator), `skills/fatoora-kit-troubleshooting/{SKILL.md,references/codes.md,references/http-and-onboarding.md}`, `docs/11-errors.md`, `src/Fatoora/Layer.ts`, `.agents/skills/zatca-fatoora/references/{xml-standard/business-rules.md,operations/changelog.md}`; official docs `internal/zatca/official/pdf/`. Public forum: https://zatca1.discourse.group/ (thread URLs are `https://zatca1.discourse.group/t/<slug>/<id>`).

No keys, certificates, tokens or real taxpayer data are reproduced here; never paste yours into forums or tickets either.

How to read the tables: the **Forum** column lists threads where the symptom appears. A cause is ZATCA's own answer only where the row says "staff"; otherwise causes and fixes come from the SDK rules, the kit's local checks and its docs (`fatoora-kit-troubleshooting`), and are the likeliest explanation, not a ZATCA statement.

## Contents

- [How to read an error](#how-to-read-an-error)
- [Onboarding and CSR](#onboarding-and-csr)
- [Authentication, environment, certificates](#authentication-environment-certificates)
- [Chain, hash, signature, QR](#chain-hash-signature-qr)
- [Validation rules (BR-)](#validation-rules-br-)
- [Totals and rounding](#totals-and-rounding)
- [HTTP and gateway](#http-and-gateway)
- [fatoora-kit specific](#fatoora-kit-specific)
- [Getting help from ZATCA](#getting-help-from-zatca)

## How to read an error

1. Take the **error tag** (`InvalidInput`, `ValidationFailed`, `InvoiceRejected`, `Unauthorized`, `FatooraUnavailable`, `UnexpectedResponse`, `EgsNotReady`, `EgsStoreError`, `CryptoError`, `PdfError`, `OutboxError`). Promise: `ZatcaError._tag`, `.code`, `.issues`, `.fix`, `.status`, `.retryable`.
2. Read `issues[].fix` first; `category` says who found it: `INPUT`, `XSD`, `EN`, `KSA`, `QR`, `SIGNATURE`, `PIH` (local checks) or `SERVER` (ZATCA).
3. Run `egs.check(signed)`: it uses the same rules as ZATCA's SDK and never fails on errors.
4. Never patch signed XML. Fix the input, build a new invoice, sign again. A rejected invoice is re-issued; only `FatooraUnavailable` is resubmitted unchanged.

| Tag | Retry? | First move |
|---|---|---|
| `InvalidInput` | no | fix input at `path` |
| `ValidationFailed` | no | fix and re-sign (nothing was sent) |
| `InvoiceRejected` | no | read `errors[].code`; fix and re-issue |
| `Unauthorized` | no | OTP, credentials, environment, certificate |
| `FatooraUnavailable` | **yes** | resubmit same `Signed`; add an Outbox |
| `UnexpectedResponse` | no | read `body`; custom HTTP client following redirects? |
| `EgsNotReady` | no | follow `fix` (onboard, env, kind, renew) |

## Onboarding and CSR

| Symptom (code, message) | Cause | Fix | Forum |
|---|---|---|---|
| `Invalid-OTP` "The provided OTP is invalid" on `POST /compliance` | OTP wrong, older than 1 hour, already used, generated for another environment, or a sandbox value used on simulation/production | Get a fresh OTP from https://fatoora.zatca.gov.sa/ (simulation: switch to "FATOORA Portal Simulation") for **this** environment; `onboard({ otp, restart: true })` | 2337, 4028, 6974, 10311 |
| Invalid-OTP only on simulation while sandbox works | Sandbox and simulation OTPs are separate; simulation needs one from the FATOORA portal and the taxpayer's real data | real simulation OTP; same VAT number in CSR | 6974, 2337 |
| Invalid-OTP in production | reported repeatedly with no staff root cause in the archive; likely the same causes as above (expired, reused, wrong tile, wrong environment) | generate a fresh OTP of the right type, one per device, use it within the hour; if it persists contact ZATCA support | 7402, 8652, 9506 |
| `Invalid-CSR` / `CSR_VALIDATION` / `NOT_COMPLIANT` "provided CSR is invalid" | wrong certificate template for the environment, wrong curve, VAT number format, bad subject fields | use kit (`egs.onboard` picks template and secp256k1); check `seller.vatNumber` (15 digits `3…3`) | 960, 6071, 5626 |
| `EXCEED_CHARACTER_LIMIT` "Maximum number of characters for Serial Number / Location Address ... should be less than or equal to 64" | CSR fields have a **64-character limit** since Nov 2025 (common name, serial number, organization identifier, organization unit, organization name, country, invoice type, location address, industry/business category) | shorten `device.solution/model/serial`, `branch.name`, `branch.industry`, `seller.name` (name in one language only if needed: CSR text is back-end only, invoices allow 1000 characters), seller address | 9188, 9184, 9208, 960 |
| Sample rejected during `onboard` ("Compliance check of the <kind> <type> sample failed") | seller data fails a business rule (address, CRN, VAT number, building/postal code) | read `errors[].code`, fix `Egs.make` input, `onboard` again (resumable) | 3319, 9259, 9266 |
| `onboard` stops after the first call | outage or rejected sample | call `onboard` again with the same OTP; the compliance CSID is kept | docs/onboarding |
| HTTP 406 "already submitted" on a compliance sample | the sample was accepted earlier | treated as done by the kit | 8432, 8996, 8219 |
| `Missing-ComplianceRequestId` on renew | wrong credentials used for the call | `egs.renew` uses the production CSID; make sure the EGS reached `production` | |
| HTTP 428 after renewal | CSID renewed but not compliant yet | run the compliance checks with the returned compliance CSID, then the production CSID call (or onboard a new EGS) | 524, 3905 |
| Cannot find "Onboard new solution" in the Developer Portal | sandbox OTPs are on the Integration Sandbox page, not under "Onboard new solution" (that is the FATOORA portal, for simulation and production) | log into https://sandbox.zatca.gov.sa/ and open Integration Sandbox | 2337 |
| `EgsNotReady` "created in X but runs against Y" | `ZatcaEnv` differs from the EGS's | provide the layer of the EGS's environment | |
| No access to the FATOORA portal | TRN not Active/Reactive, or no ERAD login | taxpayer fixes registration (**verify on zatca.gov.sa**) | 4796 |

## Authentication, environment, certificates

| Symptom | Cause | Fix | Forum |
|---|---|---|---|
| `certificate-permissions` "User only allowed to use the vat number that exists in the authentication certificate" (category `CERTIFICATE_ERRORS`) | seller VAT number in the invoice differs from the certificate's (also third-party invoicing for another seller) | `seller.vatNumber` must equal the CSR/CSID VAT number (sandbox: `399999999900003`); use a CSID per seller VAT number | 668 |
| `invalid-signing-certificate`, `certificate-issuer-name`, `SIGNATURE_ERROR` | certificate expired, revoked, issued by another environment's CA, or not the one the invoice was signed with | right environment layer; `egs.status`; `egs.renew`; sign only through `egs.sign` | 6833, 8937, 695, 2867 |
| HTTP 401 on clearance/reporting | wrong or expired token/secret, wrong environment, revoked CSID | check env, `egs.status`, renew or onboard again; compliance CSID cannot report | 9521 |
| HTTP 401 on compliance sample after switching CSID | sample must use the compliance CSID, live calls the production CSID | the kit does this; custom clients must switch credentials | |
| Sandbox CSID rejected in simulation or production | test CSIDs cannot be used in the core solution | new EGS per environment | Developer Portal Manual 2.3.8 |
| `EgsNotReady` "certificate expired" | production certificate past `NotAfter` | `egs.renew({ otp })` with a renewal OTP | |
| `EgsNotReady` "cannot sign a standard invoice" | kind not in `issues` (title flags fixed by the certificate) | new EGS with that kind and onboard it | |
| Works on the sandbox, rejected in simulation or production | sandbox is lenient (dummy data, some address checks only warn); core adds referential and security validations | rehearse in simulation with the taxpayer's real data | Developer Portal Manual 2.3.8, 2.3.11 |

## Chain, hash, signature, QR

| Code / symptom | Cause | Fix | Forum |
|---|---|---|---|
| `KSA-13` / PIH mismatch (`PIH`) | previous-hash differs from the previous document's hash: concurrent signing without a lock, restored backup, edited XML, invoice not signed on the current head | sign only via `egs.sign`; one durable store per EGS; run `conformance` | 2647, 1664, 2080 |
| `ICV-AHEAD`, `ICV-INVALID`, duplicate ICV (`BR-KSA-33/34`) | store lost writes, two writers, hand-written XML | locking `advance`; never share a record between machines | 1307, 1202 |
| "The invoice hash API body does not match the (calculated) Hash of the XML" (`invoiceHash`) | request `invoiceHash` is not the hash of the XML sent: signed XML re-serialized, re-indented or changed after signing, or hash recomputed over a different canonical form | send `Signed.xml` and `Signed.hash` unchanged; never reformat | 3578, 2287 |
| `SIGNATURE-HASH-FIELD`, `hashedXml`, `QR-MISMATCH` | `Signed.xml/hash/qr` edited, or hash and QR from different `Signed` values | never edit; sign again | |
| `invoiceSignedDataDigestValue`, `signatureValue`, `xadesSignedPropertiesDigestValue`, `signingCertificateDigestValue` | XML changed after signing, or another tool re-serialized it, or signed with a certificate of another EGS | keep XML byte for byte, store as text; re-sign | 3667, 6905, 8608, 3124 |
| `X509Certificate/X509IssuerName/X509SerialNumber` errors, `INVOICE_SIGNATURE_VALUE_QRCODE_INVALID`, `CERTIFICATE_SIGNATURE_QRCODE_INVALID` | signature or certificate fields in the XAdES block or QR tags 7 to 9 do not match the certificate | handled by the kit; for foreign XML regenerate with `egs.sign` | 6014, 2867, 1376 |
| `QRCODE_INVALID`, `QR-MISMATCH`, `sellerName`, `vatRegistrationNumber`, `invoiceTotal`, `vatTotal` | QR missing, not TLV/base64, or tags differ from the invoice (QR rebuilt or invoice edited) | `egs.sign` builds it; standard invoice: show `clearedQr` | 8892, 4256, 3360 |
| QR tags 6 and 7 wrong | recomputed instead of copied from the signed XML | the kit copies them | |
| Simplified invoice not signed (`BR-KSA-60`) | unsigned XML sent for reporting | use `egs.sign` | |
| Signature fails only on the web validator | validator/SDK expects its own conventions; compare with `egs.check` and the SDK (see [08](08-internals-and-changelog.md#official-tooling)) | | 1376, 6905 |

## Validation rules (BR-)

| Code | Meaning | Fix in fatoora-kit | Forum |
|---|---|---|---|
| `BR-KSA-98` (warning) | simplified reported more than 24 hours after issue; ZATCA compares receipt time with issue date and time. A corrected and re-submitted invoice also triggers it. Staff: keep logs proving the first submission was on time | report sooner; Outbox | 7533, 9462, 6645 |
| `BR-KSA-F-07` / `F-08` / `F-09` / `F-10` / `F-11` (warning) | TIN 10 digits starting 3 / CRN 10 digits / `700` / NAT / IQA format | a **15-digit VAT number goes in `buyer.vatNumber` (BT-48), not in `otherId` (BT-46)**; fix id digits | 8156 |
| `BR-KSA-F-06-Cnn` | a field is too long or short (message names it) | shorten; check the named field | 9427, 9213 |
| `BR-KSA-17`, `56` | note without reason or original | `reason`, `original` | |
| `BR-KSA-15` | standard invoice without supply date | `supplyDate` | |
| `BR-KSA-42/81/14/10/63/67` | standard buyer incomplete | full buyer | |
| `BR-KSA-80` | prepaid total differs from prepayments | `prepayments`, not `paid` | |
| `BR-KSA-73` to `82`, `93` to `96` | prepayment details | `prepayments: [{ invoice, amount }]` | |
| `BR-KSA-84` | VAT rate not allowed | `Vat.standard` (15) | |
| `BR-KSA-23/24/CL-04/69/83` | missing VATEX code or reason | `Vat.zero/exempt/outOfScope` | 3750 |
| `BR-KSA-49` | EDU/HEA exemption without buyer national id | `buyer.otherId` NAT | |
| `BR-KSA-F-01` | non-Gregorian or not `YYYY-MM-DD` date | ISO Gregorian date | |
| `BR-KSA-04` | issue date in the future | fix the clock | |
| `BR-KSA-100` (warning) | buyer VAT registration status; seen on valid numbers too | verify the number; accepted with warnings | 10953, 10981 |
| `BR-KSA-86`, `85` | buyer email(s) / phone format | `;`-separated emails; phone starts 0 or + | |
| `XSD_ZATCA_INVALID`, `XSD_SCHEMA_ERROR` | XML not valid UBL 2.1 (order, missing element) | only for XML not made by the kit: regenerate with `Invoice.toXml`/`egs.sign` | 4168, 1085, 3613 |
| `BR-KSA-EN16931-11` (warning) | line net amount vs price x quantity differs after discounts and decimals | see below | 2253, 3703, 7654 |

Full rule list and per-input fixes: [05](05-invoice-content-rules.md), skill `fatoora-kit-troubleshooting/references/codes.md`.

## Totals and rounding

| Code | Cause | Fix | Forum |
|---|---|---|---|
| `BR-CO-13`, `BR-CO-15`, `BR-CO-16`, `BR-S-08`, `BR-Z-08`, `BR-E-08`, `BR-O-08` | taxable or tax amounts do not add up: discount applied twice, per-line vs document VAT, charges added twice, prices with more than 2 decimals | build with `Invoice.*` (computes everything together); line amounts at 2 decimals; do not touch XML | 1151, 1421, 2950, 7827, 4046 |
| `BR-KSA-EN16931-11` | warning on line net amount with allowances/charges or many decimals | usually harmless (202) but fix by using 2-decimal prices or `baseQuantity` | 2629, 7210 |
| `BR-CO-10/11/14/17` | line, allowance or VAT totals mismatch | same | |
| Negative amount errors (`BR-KSA-F-04`, `BR-27`) | negative quantity, price or amount | positive values; credit note for reversals | |

## HTTP and gateway

| Symptom | Meaning | Action |
|---|---|---|
| 200 | cleared or reported | store results |
| 202 | accepted with warnings | read `warnings`, fix at source |
| 208 / 409 | already submitted within 24 h | success; do not loop; investigate why you resubmit |
| 303 / 400 "Clearance is deactivated" | clearance is off | kit reports instead; no `clearedXml`; keep `redirect: "manual"` |
| 400 | validation error | fix and re-issue; never retry |
| 401 / 403 | credentials, environment, certificate | see above |
| 404 with `httpCode`/`httpMessage`/`moreInformation` | gateway intermittent | resubmit same XML (staff: forum 922, 1102, 8549, 10011); if constant, wrong `baseUrl` |
| 406 | header problem (`Accept`/`Accept-Version`) | client bug, or already-submitted compliance sample |
| 413 | too large | smaller attachments/notes |
| 429, 500, 503, timeouts | busy or down | retry with backoff; slow responses seen Jan 2026 (forum 9462) |
| `UnexpectedResponse` on clearance | HTTP client followed a redirect or no FATOORA verdict | use `Zatca.defaultHttp`, `redirect: "manual"` |
| Old host `gw-apic-gov.gazt.gov.sa` fails | decommissioned 2025-09-14 | `gw-fatoora.zatca.gov.sa` |
| TLS errors after a ZATCA rotation | pinned certificate | use the system trust store, no pinning |

## fatoora-kit specific

| Symptom | Fix |
|---|---|
| `EGS-DUPLICATE` | `Egs.load(id)` or a new id |
| `EGS-SELLER-MISMATCH` | omit `seller` on the invoice |
| `WRONG-ENDPOINT`, `EGS-MISMATCH` | use `egs.submit`; invoice belongs to another EGS |
| `INPUT-EXCHANGE-RATE` | `currency: { code, rate }` |
| `PdfError NotSigned` | standard invoice: `Pdf.make({ signed, submitted })`; clearance-off fallback has no `clearedXml` |
| `EgsStoreError` "stale version" | concurrent save; re-read and retry (kit retries its own updates up to 5 times) |
| Memory store lost after restart | use a durable store; the EGS must be recreated and onboarded again |
| `CryptoError` | KMS misconfigured, key neither secp256k1 nor P-256, bad PEM, local key with a Ref-only signer |
| Items stuck `rejected` in the outbox | fix the cause, **re-issue**; do not requeue the same invoice |
| Duplicate ICV across instances | store `advance` not serialized: run `conformance` |

## Getting help from ZATCA

ZATCA staff on the developer forum (https://zatca1.discourse.group/) asked for the full API request (endpoint, body, response) and pointed to the service-provider support channels: **19993** or **SP_Support@zatca.gov.sa** (forum 3360, 524). Redact secrets and personal data first. For ZATCA-side incidents (slowness, gateway 404) check the forum announcements before debugging your code.
