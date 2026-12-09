---
name: fatoora-kit-troubleshooting
description: >-
  Diagnose and fix failures when using `fatoora-kit` (ZATCA / FATOORA e-invoicing SDK). Read
  ValidationReport and Issue objects (code, category, severity, path, fix), tell the error tags
  apart (InvalidInput, ValidationFailed, InvoiceRejected, Unauthorized, FatooraUnavailable,
  UnexpectedResponse, EgsNotReady, EgsStoreError, CryptoError), and map rejection codes to fixes:
  BR-KSA-*, BR-CO-*, BR-S-*, XSD, QR (QRCODE_INVALID), signature (signatureValue,
  invoiceSignedDataDigestValue, hashedXml), PIH/ICV (KSA-13), HTTP
  400/401/403/404/406/409/208/303/202, gateway 404, invalid OTP, certificate-permissions, expired
  certificate. Use when an invoice is rejected, a warning appears, a submit fails, onboarding
  fails, or a ZATCA response code needs explaining.
---

# fatoora-kit troubleshooting

Start from the error, not from the XML. Every error is tagged and carries enough to fix it: read `issues[].fix` first.

Related: `fatoora-kit` (usage), `fatoora-kit-adapters` (stores, outbox, HTTP).

## 1. Read the error

Effect: `Effect.catchTag("InvoiceRejected", (e) => ...)`, or `Effect.flip` in tests. Promise: `catch (e)` with `e instanceof ZatcaError` and `e._tag`, `e.code` (first rule id), `e.issues`, `e.fix`, `e.status`, `e.retryable`.

| Tag | Meaning | Where the problems are | Retry? |
|---|---|---|---|
| `InvalidInput` | Constructor input is wrong (`Invoice.*`, `Egs.make`); nothing was built | `issues` (category `INPUT`, with `path` into your input) | No: fix the input |
| `ValidationFailed` | `egs.submit` found local errors; **nothing was sent** | `report.errors` (`ZatcaError.issues`) | No: fix, re-sign |
| `InvoiceRejected` | ZATCA answered 4xx (usually 400) | `errors` / `warnings` (category `SERVER`), `status` | No: fix and **re-issue** the invoice |
| `Unauthorized` | 401/403: OTP, CSID token/secret or certificate refused | `fix` | No: new OTP / credentials / renew |
| `FatooraUnavailable` | timeout, network, 408, 429, 5xx, gateway 404 envelope | `status?`, `message` | **Yes**: resubmit the same `Signed` unchanged |
| `UnexpectedResponse` | answer not in the documented shape (incl. followed redirects on clearance) | `status`, `body` (first 1000 chars) | No: read `body` |
| `EgsNotReady` | wrong stage, env, kind or expired cert | `message`, `fix` | No: follow `fix` |
| `EgsNotFound` / `EgsStoreError` | missing EGS / store failure (stale version, DB down, bad record) | `message`, `cause` | Store errors: check the store |
| `CryptoError` | key, CSR, certificate or KMS failure | `message`, `cause` | No |
| `XmlError`, `PdfError`, `OutboxError` | unparsable XML / PDF reason (`NotSigned`, `NoEmbeddedInvoice`, `Render`, `Read`) / queue storage | `message` | No |

`Issue`: `{ code, category, severity: "error" | "warning", message, fix?, path?, xpath?, docUrl? }`. `category` says who found it:

| Category | Source | Typical codes |
|---|---|---|
| `INPUT` | our constructors, before any XML | `BR-KSA-17`, `BR-KSA-15`, `INPUT-EXCHANGE-RATE`, `EGS-DUPLICATE`, `EGS-SELLER-MISMATCH` |
| `XSD` | UBL 2.1 schema | `XSD` (one issue per schema error) |
| `EN` | EN 16931 rules | `BR-CO-15`, `BR-S-08`, `BR-CL-14`, ... |
| `KSA` | ZATCA rules | `BR-KSA-*`, `BR-KSA-EN16931-*`, `BR-KSA-F-*`, `BR-KSA-DEC-*` |
| `QR` | QR TLV vs invoice | `QRCODE_INVALID`, `sellerName`, `hashedXml`, `QR-MISMATCH` |
| `SIGNATURE` | XAdES, certificate, hash | `invoiceSignedDataDigestValue`, `signatureValue`, `SIGNATURE-HASH-FIELD` |
| `PIH` | hash chain | `KSA-13`, `ICV-INVALID`, `ICV-AHEAD`, `PIH-HEAD-HASH` |
| `SERVER` | ZATCA's own response | whatever ZATCA sent; `HTTP-<status>` when it sent no body |

## 2. Look before you submit

```ts
const report = yield* egs.check(signed) // never fails on errors
for (const i of report.errors) console.log(i.category, i.code, i.path ?? i.xpath, i.fix ?? i.message)
```

`egs.check` = the official SDK's checks (XSD, EN, KSA) plus QR, SIGNATURE, PIH (stricter than the SDK: also on standard invoices). Same issue codes as the SDK. Errors block `submit`; warnings do not. Without an EGS: `zatca.validate(xml, { previousHash })` (Promise) or `PreSubmit.validate(xml, { previousHash })` from `fatoora-kit/advanced`.

If local checks pass but ZATCA rejects, trust ZATCA's `errors` and look the code up in [references/codes.md](references/codes.md); then search the forum archive if the repo has it (`grep -rl 'BR-KSA-17' internal/zatca/forum`, index `errors-index.md`).

## 3. Quick map: symptom to fix

| Symptom | Cause | Fix |
|---|---|---|
| `InvalidInput` `BR-KSA-17` | credit/debit note without reason | `reason: "..."` |
| `InvalidInput` `BR-KSA-56` | note without original | `original: signed.invoice` or `{ number }` |
| `InvalidInput` `BR-KSA-15` | standard invoice without supply date | `supplyDate: "YYYY-MM-DD"` |
| `InvalidInput` `BR-KSA-42/81/10/63/67` | standard buyer incomplete | `buyer: { name, vatNumber \| otherId, address }` (SA address: street, building, district, city, 5-digit postalCode) |
| `INPUT-EXCHANGE-RATE` | non-SAR currency without rate | `currency: { code: "USD", rate: "3.75" }` |
| `EGS-DUPLICATE` | `Egs.make` with an existing id | `Egs.load(id)` or a new id |
| `EGS-SELLER-MISMATCH` | invoice `seller` differs from the EGS | omit `seller` |
| `EgsNotReady` "no production CSID" | signing before onboarding | `egs.onboard({ otp })` |
| `EgsNotReady` "created in X but runs against Y" | wrong `ZatcaEnv` layer | provide the layer of the EGS's env |
| `EgsNotReady` "cannot sign a standard invoice" | kind not in `issues` | new EGS with that kind, onboard it (certificate fixes the kind) |
| `EgsNotReady` "certificate expired" | PCSID expired | `egs.renew({ otp })` |
| `ValidationFailed` with `PIH`/`KSA-13` | chain mismatch: invoice not signed on the current chain head, or signed XML edited | re-sign with `egs.sign`; one durable store per EGS |
| `ValidationFailed` with `SIGNATURE-HASH-FIELD`, `hashedXml`, `QR-MISMATCH` | someone edited `Signed.xml`/`hash`/`qr` | never edit; sign again |
| `Unauthorized` on onboard | OTP wrong, expired (single use, about 1 h) or for another environment | new OTP from the Fatoora portal for this env; `onboard` resumes |
| `Unauthorized` on submit | CSID refused or certificate expired/revoked | check env, `egs.status`, `egs.renew` |
| `InvoiceRejected` `certificate-permissions` | seller VAT number differs from the certificate's | `seller.vatNumber` must equal the CSR VAT number (sandbox: `399999999900003`) |
| `FatooraUnavailable` status 404 | ZATCA gateway answers 404 intermittently | resubmit unchanged; if constant, check `baseUrl` |
| `FatooraUnavailable` 429/5xx/timeout | ZATCA busy or down | retry later; simplified: add an `Outbox` |
| `UnexpectedResponse` on `clear` | redirect followed by the HTTP client, or no FATOORA verdict | use `Zatca.defaultHttp` (`redirect: "manual"`); read `body` |
| Standard invoice `Submitted` without `clearedXml` | clearance switched off by ZATCA (303): the SDK reported it instead | expected; the signed invoice is what you hold, `status` is `REPORTED` |
| `ALREADY_SUBMITTED` (208/409) | same hash submitted within 24 h | success, do nothing |
| `ACCEPTED_WITH_WARNINGS` (202) | accepted, `warnings` present | read `warnings`; fix the cause for next invoices |
| `PdfError` `NotSigned` | standard invoice passed without clearance answer | `Pdf.make({ signed, submitted })` |
| Duplicate ICV across instances | two writers without a locking store | `EgsStore.advance` must serialize; run `conformance` |
| `EgsStoreError` "stale version" | concurrent `save` | re-read and retry (the SDK retries its own onboard/renew updates up to 5 times) |

HTTP details and onboarding failures: [references/http-and-onboarding.md](references/http-and-onboarding.md).

## 4. Rules for fixing

1. **Never patch the XML** to make a rule pass: fix the input (`Invoice.*` computes every amount, rounding and VAT breakdown) and sign again. Editing signed XML breaks hash, signature and QR.
2. **A rejected invoice is re-issued**, not retried: fix, build a new `Info`, `egs.sign` (new ICV, new hash). Only `FatooraUnavailable` is resubmitted unchanged.
3. Warnings (`severity: "warning"`, HTTP 202) do not block, but repeat on every invoice until the cause is fixed.
4. Rule text is in the SDK schematron, not guessed: for `BR-KSA-*` the one-line `fix` is attached by the SDK (`src/Validation/Fixes.ts`). If an issue has no `fix`, search [references/codes.md](references/codes.md), then `src/Validation/rules/ksa.generated.ts` for the rule `test`.
5. Reporting later than 24 h after issue gives warning `BR-KSA-98`: report sooner, use an `Outbox` and drain it on a schedule.
6. Reproduce offline: `ZatcaTest.layer({ fatoora: ["rejected:BR-KSA-17"] })` returns `InvoiceRejected` with that code, `"unavailable"`, `"unauthorized"`, `"warning:CODE"`, `"already-submitted"`. `yield* ZatcaTest.Control` then `calls` shows what reached the fake.
7. Do not log `egs.record` (private key, CSID secrets) or paste real invoices into third-party tools: `Signed.xml` holds customer and tax data.

## References

- [references/codes.md](references/codes.md): rule codes grouped by cause, with the input field to change.
- [references/http-and-onboarding.md](references/http-and-onboarding.md): status codes, gateway, redirects, onboarding and renewal failures.
