# Validation

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"

declare const signed: Invoice.Signed

export const inspect = Effect.gen(function* () {
  const egs = yield* Egs.load(signed.egsId)
  const report = yield* egs.check(signed) // local only: nothing is sent
  if (!report.valid) {
    for (const issue of report.errors) console.log(issue.category, issue.code, issue.message, "→", issue.fix)
  }
  return report
})
```

fatoora-kit runs the checks of the official ZATCA SDK locally, in the SDK's stage order, with the SDK's issue codes. Pure JavaScript: no Java.

## 🧪 Stages

| Stage (`category`) | Checks |
|---|---|
| `INPUT` | Your input, before any XML exists (`Invoice.*` and `Egs.make` builders) |
| `XSD` | UBL 2.1 Invoice schema. Where WebAssembly can't run (Cloudflare Workers) it is skipped with one `XSD-UNAVAILABLE` warning ([Runtimes](15-runtimes-and-pos.md)) |
| `EN` | EN 16931 business rules (`BR-*`, `BR-CO-*`, `BR-S-*`, ...) |
| `KSA` | ZATCA rules (`BR-KSA-*`) |
| `QR` | QR TLV content against the invoice fields, hash and signature |
| `SIGNATURE` | XAdES digests, the ECDSA value, certificate claims |
| `PIH` | ICV and previous invoice hash against the chain (`KSA-13`) |
| `SERVER` | Reported by FATOORA, only on `InvoiceRejected` |

`egs.check` is stricter than the SDK on purpose:

- QR and SIGNATURE are checked on standard invoices too. The SDK checks them only on simplified ones, but clearance rejects a broken signature.
- PIH is compared with the device's chain and the previous hash, not with one configured value.
- It checks that `signed.hash` and `signed.qr` match the XML.
- It reports `EGS-MISMATCH` when the invoice was signed by another EGS.

## 📄 `ValidationReport` and `Issue`

```ts
import type { Issue, ValidationReport } from "fatoora-kit"

export const summarize = (report: ValidationReport): Array<string> =>
  report.errors.map((issue: Issue) => `${issue.code} [${issue.category}] ${issue.message}`)
```

| `ValidationReport` | |
|---|---|
| `valid` | `true` when there is no error. Warnings do not make it invalid |
| `errors` | `Issue[]` with severity `error` |
| `warnings` | `Issue[]` with severity `warning` |

| `Issue` | |
|---|---|
| `code` | Rule id: `BR-KSA-17`, `BR-CO-15`, `XSD`, `KSA-13`, `QRCODE_INVALID`, ... |
| `category` | `INPUT`, `XSD`, `EN`, `KSA`, `QR`, `SIGNATURE`, `PIH`, `SERVER` |
| `severity` | `error` or `warning` |
| `message` | What is wrong |
| `fix` | One-line instruction that resolves it, when known |
| `path` | Path into your input (builders) |
| `xpath` | XPath into the XML (XML checks) |
| `docUrl` | Pointer to documentation, when known |

Results are not collapsed by rule id: one issue per failing node, each with its `xpath`.

## 🛑 `submit` blocks invalid invoices

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"

declare const signed: Invoice.Signed

export const guarded = Effect.gen(function* () {
  const egs = yield* Egs.load(signed.egsId)
  return yield* egs.submit(signed)
}).pipe(
  Effect.catchTag("ValidationFailed", (failure) =>
    Effect.succeed(failure.report.errors.map((issue) => `${issue.code}: ${issue.fix ?? issue.message}`)))
)
```

`egs.submit` runs `check`. When `report.valid` is false it fails with `ValidationFailed` (`message` names the first error, `report` has all of them) and makes **no HTTP call**. `egs.report` and `egs.clear` skip the check on purpose: use `submit`.

The Promise API throws `ZatcaError` with `_tag: "ValidationFailed"` and the errors in `issues`.

## 🏗️ Input errors come first

`Invoice.simplified`, `Invoice.standard` and `Egs.make` fail with `InvalidInput` before any XML exists:

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"

export const bad = Invoice.simplified({
  number: "INV-1",
  type: "credit-note", // no reason, no original
  lines: [{ name: "x", quantity: 1, unitPrice: 10 }]
}).pipe(
  Effect.catchTag("InvalidInput", (error) =>
    Effect.sync(() => error.issues.map((issue) => `${issue.code} at ${issue.path?.join(".")}: ${issue.fix}`)))
)
```

This reports `BR-KSA-17` (`reason`) and `BR-KSA-56` (`original`) together.

## 🧰 Validate any XML, without an EGS

```ts
import { Effect } from "effect"
import { PreSubmit, Validation } from "fatoora-kit/advanced"

declare const xml: string
declare const previousHash: string

export const run = Effect.gen(function* () {
  const rules = yield* Validation.validate(xml) // XSD, EN, KSA only
  const withChain = yield* PreSubmit.validate(xml, { previousHash }) // adds PIH (KSA-13 when it differs)
  return [rules.valid, withChain.valid]
})
```

| Function | Stages |
|---|---|
| `Validation.validate(xml, { stages?, extraStages? })` | `XSD`, `EN`, `KSA` plus any `extraStages` |
| `Validation.validateSync(xml, options)` | Same, synchronous. Throws `XmlError`. `await Validation.load()` once before it (it loads the XSD validator) |
| `Validation.load()` | Loads the XSD validator. `validate` does it by itself |
| `PreSubmit.validate(xml, { extraStages?, previousHash? })` | Same, plus PIH when `previousHash` is given |
| `PreSubmit.defaultStages` | QR and SIGNATURE, run only on signed documents |
| Promise: `zatca.validate(xml, { previousHash? })` | `XSD`, `EN`, `KSA`, and QR and SIGNATURE on signed documents |

They fail with `XmlError` only when the text is not a UBL invoice. Every rule violation is a value in the report.

Without `previousHash` there is no chain context and PIH is skipped. An EGS knows its chain: use `egs.check`.

## 🧩 Custom stages

```ts
import { Effect } from "effect"
import { Validation } from "fatoora-kit/advanced"

declare const xml: string

const noPlaceholders: Validation.Stage = {
  name: "KSA",
  run: (_doc, text) =>
    Effect.succeed(
      text.includes("TODO")
        ? [{ code: "APP-001", category: "KSA", severity: "warning", message: "Placeholder text left in the invoice", fix: "Replace TODO" }]
        : []
    )
}

export const run = Validation.validate(xml, { extraStages: [noPlaceholders] })
```

## 🧯 Reading the common codes

| Code | Usually means | Fix |
|---|---|---|
| `BR-KSA-17` | Credit/debit note without a reason | Set `reason` |
| `BR-KSA-56` | Note without the original invoice | Set `original` |
| `BR-KSA-15` | Standard invoice without a supply date | Set `supplyDate` |
| `KSA-13` | Wrong or missing PIH | Sign again so it chains onto the previous hash |
| `QRCODE_INVALID` | No QR, or QR does not match the XML | Do not edit `signed.xml` or `signed.qr` |
| `SIGNATURE-HASH-FIELD` | `signed.hash` differs from the XML | Do not edit `Signed`; sign again |
| `ICV-AHEAD` | Invoice ICV is beyond the device chain | Wrong EGS or store |
| `EGS-MISMATCH` | Signed by another EGS | Use that EGS's handle |

Every `BR-KSA-*` error carries a `fix`. When ZATCA rejects what the local checks missed, the `SERVER` issues come back in `InvoiceRejected.errors`.

Next: [Exports](07-exports.md), [Errors](11-errors.md), [Advanced](12-advanced.md)
