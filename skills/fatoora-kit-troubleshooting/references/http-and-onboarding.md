# HTTP statuses and onboarding failures

Source: header of `src/Fatoora/Layer.ts`, `src/Egs/Handle.ts`, forum threads cited by number (`internal/zatca/forum`, index `errors-index.md`).

## Invoice endpoints (report, clear, compliance invoice)

| Status | SDK result | Do |
|---|---|---|
| 200 | `Submitted` `REPORTED` / `CLEARED` | done; standard: keep `clearedXml` (the legal invoice) |
| 202 | `Submitted` `ACCEPTED_WITH_WARNINGS`, `warnings` filled | accepted; fix what the warnings say |
| 208 (clearance), 409 (reporting) | `Submitted` `ALREADY_SUBMITTED` | success: this hash was already submitted within 24 h. Do not loop |
| 303 | clearance is switched off: `clear` re-sends to the reporting endpoint and returns that answer, no `clearedXml` | nothing; needs `redirect: "manual"` (`Zatca.defaultHttp`) |
| 400 with `Clearance is deactivated` | handled like 303 | same |
| 400 other | `InvoiceRejected`, every ZATCA message as an `Issue` (category `SERVER`) | fix by code (`codes.md`), re-issue |
| 400 without readable body | `UnexpectedResponse` | read `body` |
| 401, 403 | `Unauthorized` | credentials / certificate: see below |
| 404, or any 4xx that is the gateway envelope (`httpCode`, `httpMessage`, `moreInformation`) | `FatooraUnavailable` (retryable) | the gateway answers this intermittently; ZATCA staff say resubmit the same XML unchanged (forum 922, 1102, 8549, 10011). If it never clears, `baseUrl` is wrong |
| 406 | `InvoiceRejected` (`HTTP-406`) with the hint "headers rejected" | a client bug (`Accept` / `Accept-Version`): report it. During `onboard`, a 406 "Submitted before" / "already completed" for a compliance sample is treated as done (forum 8432, 8996, 8219) |
| 408, 429, 5xx, timeout, network | `FatooraUnavailable` (retryable) | resubmit later; simplified: `Outbox` |
| 413 | `InvoiceRejected` (`HTTP-413`) | payload too large |
| 428 | `InvoiceRejected` (`HTTP-428`) | CSID renewed but not compliant yet: run compliance checks with the returned compliance CSID, then request a production CSID |
| any other | `UnexpectedResponse` | read `body` |

`clear` gives `UnexpectedResponse` (not retryable, never silently reported) when the HTTP client followed a redirect on the clearance call and the answer carries no FATOORA verdict, or a 2xx has neither `clearanceStatus` nor `validationResults`. Cause: `HttpClient.followRedirects` or a `fetch` that follows. Fix: build on `Zatca.defaultHttp` / `redirect: "manual"`.

Retry only `FatooraUnavailable`. `Fatoora.layerWith({ retry: { times } })` retries invoice endpoints, never CSID endpoints (OTP is single use).

## Onboarding (`egs.onboard`)

Order: compliance CSID (CSR + OTP), compliance sample invoices (invoice, credit note, debit note for each kind in `issues`, on a throwaway chain), production CSID. It is resumable: after a failure call `onboard` again; the compliance CSID is kept and the OTP is not used twice. `restart: true` discards it and needs a fresh `otp`.

| Failure | Cause | Fix |
|---|---|---|
| `Unauthorized` on step 1, fix mentions OTP (`Invalid-OTP`) | OTP wrong, expired (about 1 h), already used, or from another environment | a fresh OTP for this environment: sandbox from the developer portal (sandbox.zatca.gov.sa), simulation and production from the FATOORA portal (main account only) |
| `InvoiceRejected` on a sample, message `Compliance check of the <kind> <type> sample failed` | a compliance sample failed ZATCA validation | read `errors`; usually seller data (address, CRN, VAT number) or device data |
| `InvoiceRejected` `certificate-permissions` | seller VAT number differs from the certificate's | `seller.vatNumber` must equal the one in the CSID certificate (sandbox: `399999999900003`) |
| `InvoiceRejected` with `Missing-ComplianceRequestId` on renew | renewal called with the compliance credentials | renew uses the production CSID: `egs.renew` does this; check the EGS reached `production` |
| CSR rejected (`Invalid-CSR`, `CSR_VALIDATION`, `EXCEED_CHARACTER_LIMIT`, `NOT_COMPLIANT`) | device, branch or seller fields too long or invalid (forum 9188, 9208, 960, 7571) | shorten `device.solution/model/serial`, `branch.name`, `seller.name`; keep VAT number valid |
| `EgsNotReady` "created in ... against ..." | environment differs from the EGS's | provide the matching `ZatcaEnv` layer |
| `CryptoError` | key or certificate cannot be used (KMS misconfiguration, key neither secp256k1 nor P-256, bad PEM) | check the `Signer`; new keys are secp256k1 |

After success `yield* egs.status` is `stage: "production"`. A certificate has an expiry in `status.certificate.expiresAt`; `status.warnings` appears 30 days before. `egs.renew({ otp })` replaces the production CSID (new CSR; `rotateKey: true` for a new key); nothing is saved unless ZATCA accepts it.

## Environments

| Layer | Base | Use |
|---|---|---|
| `ZatcaEnv.Sandbox` | `.../e-invoicing/developer-portal` | sandbox; OTP from the developer portal (sandbox.zatca.gov.sa), dummy VAT `399999999900003` |
| `ZatcaEnv.Simulation` | `.../e-invoicing/simulation` | real OTPs, test certificates |
| `ZatcaEnv.Production` | `.../e-invoicing/core` | legally binding |

Host is `gw-fatoora.zatca.gov.sa`. An EGS made in one environment refuses to run in another. A wrong `baseUrl` looks like a permanent gateway 404 (`FatooraUnavailable`).
