# Errors

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"

declare const signed: Invoice.Signed

export const handled = Effect.gen(function* () {
  const egs = yield* Egs.load(signed.egsId)
  return yield* egs.submit(signed)
}).pipe(
  Effect.catchTag("FatooraUnavailable", (error) => Effect.succeed(`try again later: ${error.message}`)),
  Effect.catchTag("InvoiceRejected", (error) => Effect.succeed(error.errors.map((issue) => `${issue.code}: ${issue.fix ?? issue.message}`).join("\n")))
)
```

Every error is a tagged class with a `_tag`. Catch by tag with `Effect.catchTag`, or by `error._tag` on a `ZatcaError` in the [Promise API](09-promise-api.md#-errors-zatcaerror). Errors carry what a person or an agent needs to fix the cause: a rule `code`, a `message`, often a `fix`, the `path` into the input, and whether a retry can help.

| Tag | Retry? | Where |
|---|---|---|
| [`InvalidInput`](#invalidinput) | No | Builders, `Egs.make`, `egs.sign` |
| [`ValidationFailed`](#validationfailed) | No | `egs.submit` |
| [`XmlError`](#xmlerror) | No | Parsing, checks, signing |
| [`CryptoError`](#cryptoerror) | No | Keys, CSR, signing, certificates |
| [`InvoiceRejected`](#invoicerejected) | No | FATOORA calls |
| [`Unauthorized`](#unauthorized) | No | FATOORA calls |
| [`FatooraUnavailable`](#fatooraunavailable) | **Yes** | FATOORA calls |
| [`UnexpectedResponse`](#unexpectedresponse) | No | FATOORA calls |
| [`EgsNotFound`](#egsnotfound) | No | `Egs.load`, store |
| [`EgsNotReady`](#egsnotready) | No | `sign`, `report`, `clear`, `renew` |
| [`EgsStoreError`](#egsstoreerror) | Depends | Store |
| [`OutboxError`](#outboxerror) | Depends | Outbox |
| [`PdfError`](#pdferror) | No | `fatoora-kit/pdf` |
| [`ConformanceError`](#conformanceerror) | No | `EgsStore.conformance` |

`FatooraError` is the union of the four FATOORA errors: `InvoiceRejected | Unauthorized | FatooraUnavailable | UnexpectedResponse`.

## `InvalidInput`

| | |
|---|---|
| Fields | `message`, `issues: Issue[]` |
| When | `Invoice.simplified`, `.standard`, `.make` or `Egs.make` got bad input; `egs.sign` got a seller that differs from the EGS (`EGS-SELLER-MISMATCH`); `egs.report` or `egs.clear` got the wrong kind (`WRONG-ENDPOINT`) or another EGS's invoice (`EGS-MISMATCH`); a duplicate EGS id (`EGS-DUPLICATE`) |
| Do | Read `issues[].path` and `fix`. All problems are listed together |

## `ValidationFailed`

| | |
|---|---|
| Fields | `message`, `report: ValidationReport` |
| When | `egs.submit` found local errors. **Nothing was sent** |
| Do | Fix the cause in `report.errors`, build and sign a new invoice. See [Validation](06-validation.md) |

## `XmlError`

| | |
|---|---|
| Fields | `message`, `cause?` |
| When | XML cannot be parsed or is not a UBL invoice (also from `Validation.validate`, `Qr.decode`, `Signature.sign`) |
| Do | Check the XML. For `Signed` values from `egs.sign` this means it was edited |

## `CryptoError`

| | |
|---|---|
| Fields | `message`, `cause?` |
| When | Key generation, CSR building, signing or certificate parsing failed. Also a KMS adapter failure, or a `Local` key given to a signer that holds only references |
| Do | Check the signer wiring and the stored key. The `cause` has the original error |

## `InvoiceRejected`

| | |
|---|---|
| Fields | `message`, `status`, `errors: Issue[]`, `warnings: Issue[]`, `retryable: false` |
| When | ZATCA refused the request: HTTP 400 with validation results, or another 4xx. Issues have category `SERVER`; a bare 4xx gives one `HTTP-<status>` issue |
| Do | Read `errors[].code`. Fix the invoice, sign a new one. Resending the same one fails again. In an Outbox the item is marked `rejected` |

## `Unauthorized`

| | |
|---|---|
| Fields | `message`, `fix`, `retryable: false` |
| When | HTTP 401 or 403, or 400 `Invalid-OTP`: the CSID, its secret or the OTP was refused |
| Do | Onboarding: get a fresh OTP and run `onboard({ otp, restart: true })`. Later: the production CSID is invalid or expired, `renew` or onboard again |

## `FatooraUnavailable`

| | |
|---|---|
| Fields | `message`, `status?`, `retryable: true`, `cause?` |
| When | Outage, timeout, network failure, HTTP 408, 429, 5xx, and the gateway's intermittent 404 envelope |
| Do | Retry later with the **same** XML. Simplified invoices: provide an [Outbox](05-submitting.md#-outbox). Standard invoices: do not hand the buyer the invoice before it is cleared. If a 404 never goes away, check `baseUrl` |

## `UnexpectedResponse`

| | |
|---|---|
| Fields | `message`, `status`, `body` |
| When | The answer does not match the documented shape. On clearance: a 2xx with no verdict, or an answer reached through a redirect your HTTP client followed |
| Do | Do not retry blindly. With a custom `http`, keep `redirect: "manual"`. Report persistent cases with the `body` |

## `EgsNotFound`

| | |
|---|---|
| Fields | `id`, `message` |
| When | No EGS with this id in the store. Also `advance` on a missing id |
| Do | `Egs.make` it, or check the id and the store layer (a memory store is empty after a restart) |

## `EgsNotReady`

| | |
|---|---|
| Fields | `id`, `message`, `fix` |
| When | Signing or sending before onboarding finished; the EGS was created in another environment; the kind is not in the EGS's `issues`; the production certificate expired |
| Do | Follow `fix`: onboard, use the matching `ZatcaEnv`, create another EGS for the other kind, or `renew` |

## `EgsStoreError`

| | |
|---|---|
| Fields | `message`, `cause?` |
| When | The store failed: file or SQL error, a stale `version` that kept moving (5 attempts), an invalid table name, an unsupported SQL dialect, a bad `encryptionKey`, a record that no longer matches the schema |
| Do | Read the `cause`. A lock timeout or a connection loss can be retried; a bad key or table name cannot |

## `OutboxError`

| | |
|---|---|
| Fields | `message`, `cause?` |
| When | The outbox storage failed, or a stored item is unreadable |
| Do | Read the `cause`. Items are never dropped: fix the storage and drain again |

## `PdfError`

| | |
|---|---|
| Fields | `reason`, `message`, `cause?` |

| `reason` | Meaning |
|---|---|
| `NotSigned` | A standard invoice without `submitted.clearedXml`. Clear it first and pass `{ signed, submitted }`. Also true after a clearance-off fallback |
| `NoEmbeddedInvoice` | `Pdf.extract` found no XML in the PDF |
| `Render` | Rendering failed (bad logo or fonts, a receipt for a standard invoice, a bad date) |
| `Read` | The bytes are not a readable PDF |

## `ConformanceError`

| | |
|---|---|
| Fields | `step`, `message` |
| When | Your store broke the contract. `step` names what broke |
| Do | Fix the store. See [Storage](08-storage.md#-prove-your-store-with-the-conformance-test). The Promise API throws `ZatcaError` with this `_tag` |

## 🧩 Supporting types

| Type | Shape |
|---|---|
| `Issue` | `{ code, category, severity, message, fix?, path?, xpath?, docUrl? }` |
| `IssueCategory` | `INPUT`, `XSD`, `EN`, `KSA`, `QR`, `SIGNATURE`, `PIH`, `SERVER` |
| `Severity` | `error`, `warning` |
| `ValidationReport` | `{ valid, errors, warnings }` |

## 🐛 Promise API extras

`ZatcaError._tag` can also be `Defect` (a bug or an unexpected throw) and `ConformanceError`. `retryable` is `true` only for `FatooraUnavailable`.

Next: [Advanced](12-advanced.md), [Submitting](05-submitting.md), [Validation](06-validation.md)
