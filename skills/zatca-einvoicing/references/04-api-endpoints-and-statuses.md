# API endpoints and status codes

Sources: `.agents/skills/zatca-fatoora/references/xml-standard/api-onboarding.md`, `.agents/skills/zatca-fatoora/references/operations/{changelog.md,announcements/digest-breaking-changes-and-api.md}`, `internal/zatca/official/pdf/Developer-Portal-Manual-en.txt` (2.3.9 to 2.3.11), `E-Invoicing-Detailed-Technical-Guideline-en.txt` (4.3), `src/Fatoora/Layer.ts` (header comment and `OPS`), `src/Fatoora/Wire.ts`, `docs/11-errors.md`, `docs/05-submitting.md`, `skills/fatoora-kit-troubleshooting/references/http-and-onboarding.md`; forum threads cited inline (`internal/zatca/forum/`). Public: https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Documents/DEVELOPER-PORTAL-MANUAL.pdf , https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Documents/E-invoicing-Detailed-Technical-Guideline.pdf ; Swagger on https://sandbox.zatca.gov.sa/ (login).

fatoora-kit sends all of this for you. Read this page to understand responses, to debug with curl or a proxy, or to write a custom `Fatoora` layer.

## Contents

- [Base and common headers](#base-and-common-headers)
- [The six endpoints](#the-six-endpoints)
- [Request and response bodies](#request-and-response-bodies)
- [Status codes and fatoora-kit mapping](#status-codes-and-fatoora-kit-mapping)
- [Clearance off (303)](#clearance-off-303)
- [Duplicates: 208 and 409](#duplicates-208-and-409)
- [Gateway 404 and outages](#gateway-404-and-outages)
- [Idempotency and retry rules](#idempotency-and-retry-rules)
- [Raw call examples](#raw-call-examples)

## Base and common headers

Base: `https://gw-fatoora.zatca.gov.sa/e-invoicing/{developer-portal|simulation|core}`.

| Header | Value | Where |
|---|---|---|
| `Accept-Version` | `V2` (exact) | every call |
| `Accept` / `Content-Type` | `application/json` | every call |
| `Accept-Language` | `en` (or `ar`); the kit always sends `en` | every call |
| `OTP` | the portal OTP | `POST /compliance`, `PATCH /production/csids` |
| `Authorization` | `Basic base64(<binarySecurityToken>:<secret>)` | all but `POST /compliance` |
| `Clearance-Status` | `1` | clearance call |

Note: `binarySecurityToken` is itself base64 text of the certificate (as returned); use it as-is in the Basic credential (the kit does).

## The six endpoints

| # | Name | Method and path | Auth | Request body | Success body |
|---|---|---|---|---|---|
| 1 | Compliance CSID | `POST /compliance` | none + `OTP` | `{ "csr": "<base64 CSR>" }` | `requestID`, `binarySecurityToken`, `secret`, `dispositionMessage` |
| 2 | Compliance check | `POST /compliance/invoices` | compliance CSID | `{ invoiceHash, uuid, invoice }` | `validationResults`, `reportingStatus` or `clearanceStatus` |
| 3 | Production CSID | `POST /production/csids` | compliance CSID | `{ "compliance_request_id": "<requestID from #1>" }` | `requestID`, `binarySecurityToken` (PCSID), `secret`, `dispositionMessage` |
| 4 | Renew production CSID | `PATCH /production/csids` | current production CSID + `OTP` | `{ "csr": "<base64 CSR>" }` | same shape as #3 |
| 5 | Reporting | `POST /invoices/reporting/single` | production CSID | `{ invoiceHash, uuid, invoice }` | `validationResults`, `reportingStatus: "REPORTED"` |
| 6 | Clearance | `POST /invoices/clearance/single` + `Clearance-Status: 1` | production CSID | `{ invoiceHash, uuid, invoice }` | `validationResults`, `clearanceStatus: "CLEARED"`, `clearedInvoice` (base64) |

`invoice` is the base64 of the full signed UBL XML; `invoiceHash` is the 44-character base64 SHA-256 (same as `Signed.hash`); `uuid` is the invoice UUID.

Compliance checks (#2): send one sample of each type the CSR title flag declares: `1000` (standard): standard invoice, credit note, debit note; `0100` (simplified): the same three simplified; `1100`: all six. Passing all is the prerequisite for the production CSID (#3 answers an error until then; Developer Portal Manual 2.3.9). fatoora-kit sends these in `egs.onboard`.

Renewal body (#4): the body `{ "csr" }` with `PATCH` and a fresh OTP is what fatoora-kit sends and what the forum corroborates; the older reference flagged it for confirmation against the official Swagger: **verify on zatca.gov.sa / Swagger** if renewal is rejected with a body error. The OTP must be a **renewal** OTP. What the answer is, is not settled: the kit treats it as the new production CSID; a ZATCA moderator describes it as a compliance CSID for the new CSR after which the compliance checks and the production CSID call are repeated (forum 524, 3905: `PATCH .../production/csids` with the new CSR in the body, then "repeat the onboarding steps as usual"). See [06](06-operations.md#renewal-before-expiry).

## Request and response bodies

Shapes with placeholders only (never paste real tokens or secrets anywhere):

```json
// POST /compliance
{ "csr": "<base64 of the PEM CSR>" }
// 200
{ "requestID": 1234567890, "dispositionMessage": "ISSUED", "binarySecurityToken": "<base64 certificate>", "secret": "<secret>", "errors": null }
```

```json
// POST /invoices/clearance/single, /reporting/single, /compliance/invoices
{ "invoiceHash": "<44-char base64>", "uuid": "<invoice uuid>", "invoice": "<base64 signed XML>" }
// 200 (clearance)
{ "validationResults": { "status": "PASS", "warningMessages": [], "errorMessages": [] },
  "clearanceStatus": "CLEARED", "clearedInvoice": "<base64 ZATCA-stamped XML>" }
// 200 (reporting)
{ "validationResults": { "status": "PASS", "warningMessages": [], "errorMessages": [] }, "reportingStatus": "REPORTED" }
```

A rejection (400) has the same envelope with `status: "ERROR"` and `errorMessages` each holding `type`, `code`, `category`, `message` (for example `certificate-permissions` in category `CERTIFICATE_ERRORS`, or a rule id). Warnings (`warningMessages`) accompany 202. Compliance CSID errors come as `{ "errors": [{ "code": "Invalid-OTP", "message": "The provided OTP is invalid" }] }`.

ZATCA message families seen in `code`: `BR-KSA-*`, `BR-*`, `KSA-<n>` (old style for BR-KSA-<n>), `QRCODE_INVALID`, `INVOICE_SIGNATURE_VALUE_QRCODE_INVALID`, `CERTIFICATE_SIGNATURE_QRCODE_INVALID`, `SIGNATURE_ERROR`, `XSD_ZATCA_INVALID`, `XSD_SCHEMA_ERROR`, `NOT_COMPLIANT`, `CSR_VALIDATION`, `X509…`, `certificate-permissions`, `invalid-signing-certificate`, `Invalid-OTP`, `Invalid-CSR`, `Missing-ComplianceRequestId`. See [07-troubleshooting.md](07-troubleshooting.md).

## Status codes and fatoora-kit mapping

| HTTP | Meaning (ZATCA) | fatoora-kit result | Retry? |
|---|---|---|---|
| **200** | Cleared / reported | `Submitted` `CLEARED` / `REPORTED` | n/a |
| **202** | Accepted **with warnings**; the invoice is valid and stored | `Submitted` `ACCEPTED_WITH_WARNINGS`, `warnings: Issue[]` | n/a |
| **208** | Clearance: this hash was already cleared (within 24 h); response still has the cleared invoice, signature and QR | `Submitted` `ALREADY_SUBMITTED`, `httpStatus: 208` (success) | do not loop |
| **303** | Clearance is switched off: report standard invoices to the reporting endpoint | `egs.clear` re-sends to reporting, returns that answer, **no** `clearedXml` | n/a |
| **400** | Validation or structural error (`errorMessages`), or "Clearance is deactivated" | `InvoiceRejected` (every message an `Issue`, category `SERVER`); the deactivated message is handled like 303; unreadable body: `UnexpectedResponse` | No: fix and re-issue |
| **401** | Authentication failed (token/secret, wrong environment, certificate expired or revoked) | `Unauthorized` | No: check credentials, env, renew |
| **403** | Forbidden | `Unauthorized` | No |
| **404** | Often the API gateway's intermittent envelope (`httpCode`, `httpMessage`, `moreInformation`), also a wrong URL | `FatooraUnavailable` | **Yes**, same XML (ZATCA staff: forum 922, 1102, 8549, 10011). If constant, check `baseUrl` |
| **406** | Not acceptable: a header problem (`Accept` / `Accept-Version`); during onboarding also "already submitted/completed" for a compliance sample | `InvoiceRejected` (`HTTP-406`) with a hint; for compliance samples already held, treated as done | No (report client bug) |
| 408, **429**, **5xx**, timeout, network | busy or down (500 includes ZATCA-side errors; 503 seen in outages) | `FatooraUnavailable` | **Yes**, backoff |
| 409 | Reporting: same hash already reported | `Submitted` `ALREADY_SUBMITTED`, `httpStatus: 409` (success) | do not loop |
| 413 | Payload too large | `InvoiceRejected` `HTTP-413` | No |
| 428 | CSID renewed but not yet compliant | `InvoiceRejected` `HTTP-428` with hint: run compliance checks with the returned compliance CSID, then request a production CSID | No |
| other 4xx | | `InvoiceRejected` with one `HTTP-<status>` issue | No |
| body not in a documented shape | | `UnexpectedResponse` (`status`, first 1000 chars of `body`) | No |

Note: 428 and the 413/406 hints come from the kit's source and forum, not from ZATCA's documents: treat as observed behaviour.

Warnings and errors are about the **document**. HTTP 200 alone is not "good": check `validationResults`; the kit exposes warnings as `Submitted.warnings`.

## Clearance off (303)

ZATCA can switch clearance off. Then:

- The clearance endpoint answers **303** (or a 400 whose message says clearance is deactivated) telling you to use the reporting endpoint for standard documents too (Developer Portal Manual 2.3.11).
- `egs.clear` then sends the same invoice to reporting and returns that answer: `status: "REPORTED"`, no `clearedXml`/`clearedQr`; your signed XML is the document and `Pdf.make({ signed, submitted })` for a standard invoice fails `NotSigned`. Handle both cases when archiving.
- This only works if the HTTP client does not follow redirects. `Zatca.defaultHttp` is fetch with `redirect: "manual"`. If you swap the client keep that setting and never wrap it in `HttpClient.followRedirects`: a clearance call that met a followed redirect fails `UnexpectedResponse` and the kit refuses to guess.

## Duplicates: 208 and 409

Live in production since 2025-08-06 (announcements 4611, 7954): ZATCA keeps invoices accepted (with or without warnings) and answers a repeat by hash within 24 h:

| Flow | Answer | Body |
|---|---|---|
| Clearance | 208 | still includes the cleared invoice, signature and QR |
| Reporting | 409 | already reported; nothing more to do |

Both are success: the kit returns `ALREADY_SUBMITTED`. ZATCA monitors the number of 208s and contacts heavy repeaters: find out why you are resubmitting (a missing "already done" marker in your own bookkeeping) instead of relying on 208. Store the cleared invoice the first time.

## Gateway 404 and outages

- The gateway sometimes answers 404 with its own envelope for valid requests; ZATCA staff answer "resend the same XML". The kit maps it to `FatooraUnavailable`.
- 5xx and slowness happen (for example the January 2026 incident with 50-second simplified reporting responses, forum 9462, staff confirmed it and fixed it). Keep timeouts and an outbox.
- Corporate proxies that return their own 404/5xx look the same: check the URL and proxy when it never clears.

## Idempotency and retry rules

| Rule | Why |
|---|---|
| Resend the **same bytes** of the **same** `Signed` | New signing time or ICV changes the hash and desynchronizes the chain |
| Never auto-retry a 400 | It is a validation result |
| Never retry CSID calls automatically | An OTP is single use. `onboard` is resumable instead |
| Retry 5xx / 408 / 429 / gateway 404 with backoff | Safe: a repeated hash returns 208/409 |
| Treat 208 and 409 as terminal success | They mean accepted earlier |
| Timeouts | Default 30 s per attempt (`Fatoora.layerWith({ timeout })`) |

## Raw call examples

For debugging only (the kit does this). Replace placeholders; never paste real credentials into tickets or chats.

```bash
# 1. Compliance CSID (sandbox)
curl -sS -X POST "https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal/compliance" \
  -H "Accept-Version: V2" -H "Content-Type: application/json" -H "OTP: $OTP" \
  -d '{"csr":"<base64 CSR>"}'

# 6. Clearance
curl -sS -X POST "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation/invoices/clearance/single" \
  -u "$PCSID_TOKEN:$PCSID_SECRET" \
  -H "Accept-Version: V2" -H "Accept-Language: en" -H "Clearance-Status: 1" -H "Content-Type: application/json" \
  -d '{"invoiceHash":"<hash>","uuid":"<uuid>","invoice":"<base64 signed XML>"}'
```

To validate XML without calling ZATCA: `egs.check(signed)`, `zatca.validate(xml, { previousHash })`, or ZATCA's SDK / web validator (see [08](08-internals-and-changelog.md#official-tooling)).
