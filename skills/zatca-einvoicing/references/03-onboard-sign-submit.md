# Onboard, sign, submit, export with fatoora-kit

Sources: `docs/03-onboarding.md`, `docs/05-submitting.md`, `docs/07-exports.md`, `docs/09-promise-api.md`, `docs/02-concepts.md`, `skills/fatoora-kit/{SKILL.md,references/api.md,references/recipes.md}`, `src/Egs/Handle.ts`, `src/Fatoora/Layer.ts`, `src/ZatcaEnv.ts`; ZATCA flow from `internal/zatca/official/pdf/E-Invoicing-Detailed-Technical-Guideline-en.txt` (4.3) and `.agents/skills/zatca-fatoora/references/xml-standard/api-onboarding.md`.

All samples import from `fatoora-kit`, `fatoora-kit/promise`, `/pdf`, `/testing`, `/advanced`. API signatures: skill `fatoora-kit` (`references/api.md`).

## Contents

- [Install and entry points](#install-and-entry-points)
- [Step 0: configuration](#step-0-configuration)
- [Step 1: create the EGS](#step-1-create-the-egs)
- [Step 2: onboard](#step-2-onboard)
- [Step 3: build, sign](#step-3-build-sign)
- [Step 4: check and submit](#step-4-check-and-submit)
- [Step 5: export and archive](#step-5-export-and-archive)
- [Whole flow, Effect](#whole-flow-effect)
- [Whole flow, Promise](#whole-flow-promise)
- [Credit and debit notes, prepayments](#credit-and-debit-notes-prepayments)
- [Sandbox to simulation to production](#sandbox-to-simulation-to-production)
- [What can fail at each step](#what-can-fail-at-each-step)

## Install and entry points

```bash
npm install fatoora-kit effect          # Effect API. The Promise API needs no Effect knowledge but effect is a dependency
npm install @effect/platform-node       # optional peer: file store / file outbox / Promise `store: { path }`
```

| Import | Use |
|---|---|
| `fatoora-kit` | `Egs`, `Invoice`, `Vat`, `Zatca`, `ZatcaEnv`, `EgsStore`, `Signer`, `Fatoora`, `Outbox`, errors |
| `fatoora-kit/promise` | `Zatca.create`, `ZatcaError`, `conformance` (no Effect needed) |
| `fatoora-kit/pdf` | `Pdf.make`, `Pdf.receipt`, `Pdf.extract`, `Pdf.verify` |
| `fatoora-kit/testing` | `ZatcaTest` |
| `fatoora-kit/advanced` | `Xml`, `Hash`, `Signature`, `Qr`, `Csr`, `Keys`, `Certificate`, `Checks`, `PreSubmit`, `Validation` |

## Step 0: configuration

| Setting | Effect | Promise |
|---|---|---|
| Environment | `ZatcaEnv.Sandbox / Simulation / Production`, or `ZatcaEnv.layerConfig` (reads `ZATCA_ENV`, optional `ZATCA_BASE_URL`) | `Zatca.create({ env, baseUrl? })` |
| Store | `Zatca.make({ store })` (default memory: **lost on restart**) | `store: { path, encryptionKey? }` or a `CallbackStore` |
| Signer (keys) | `Zatca.make({ signer })` (default: PEM in the record) | `signer: { generate, publicKey, sign }` |
| Outbox | `Zatca.make({ outbox })` | `outbox: { path }` |

`Zatca.layer` gives the defaults (memory store, local signer, fetch client with `redirect: "manual"`). Forgetting `ZatcaEnv` is a compile error.

## Step 1: create the EGS

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"
import type { Invoice } from "fatoora-kit"

export const seller: Invoice.Seller = {
  name: "Maximum Speed Tech Supply LTD",
  vatNumber: "399999999900003", // sandbox. Production: the taxpayer's own VAT number
  crn: "1010010000",
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
}

export const create = Egs.make({
  id: "riyadh-pos-1", // your key; unique per store; used by Egs.load(id)
  seller,
  device: { solution: "Acme POS", model: "X1", serial: "0001" }, // CSR serial 1-<solution>|2-<model>|3-<serial>
  branch: { name: "Riyadh Main", industry: "Retail" }, // CSR organizational unit, business category
  issues: ["simplified", "standard"] // fixes what the certificate may sign (title flags 1100)
})
export const unused = Effect.void
```

| Field | Rule |
|---|---|
| `id` | Unique per store. Duplicate gives `InvalidInput` `EGS-DUPLICATE` |
| `seller.vatNumber` | 15 digits, `3…3`. Must be the taxpayer's real number from simulation on |
| `seller.address` | Saudi address: building 4 digits, postal code 5 digits |
| `device.*`, `branch.name`, `seller.name` | Short ASCII-friendly text. Too long fails the CSR (`EXCEED_CHARACTER_LIMIT`) |
| `issues` | `["simplified"]`, `["standard"]` or both. **Cannot be changed later** |

`Egs.make` generates the secp256k1 key through the `Signer` and saves the record at stage `created`.

## Step 2: onboard

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"

export const onboard = (otp: string) =>
  Effect.gen(function* () {
    const egs = yield* Egs.load("riyadh-pos-1")
    const status = yield* egs.onboard({ otp }) // sandbox: developer portal; simulation/production: FATOORA portal. Fresh, 1 hour
    return { stage: status.stage, expires: status.certificate?.expiresAt }
  })
```

`onboard` does, in order (all against `ZatcaEnv`):

| # | Call | Notes |
|---|---|---|
| 1 | `POST /compliance` with the CSR and `OTP` | Saved immediately as the compliance CSID. The OTP is now spent |
| 2 | `POST /compliance/invoices` | An invoice, a credit note and a debit note for **each** kind in `issues` (3 or 6 documents), signed with the compliance certificate on a throwaway chain |
| 3 | `POST /production/csids` with `compliance_request_id` | Saved: stage `production`. The EGS can sign |

- Resumable: if it fails after step 1, call `egs.onboard({ otp })` again; the saved compliance CSID is reused and the OTP is not consumed again. A sample ZATCA already holds (HTTP 406 "submitted before") counts as done.
- `onboard({ otp, restart: true })` discards the compliance CSID and begins again; needs a fresh OTP.
- No-op when already `production`.
- Sample documents use your seller data: a bad address/CRN/VAT number shows up here as `InvoiceRejected` with rule codes.
- Persist the store **before** calling `onboard` in production: the CSIDs and secrets are written to it.

## Step 3: build, sign

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"

export const issueSimplified = Effect.gen(function* () {
  const egs = yield* Egs.load("riyadh-pos-1")
  const info = yield* Invoice.simplified({
    number: "INV-1001",
    lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
    payment: { means: "cash" }
  })
  return yield* egs.sign(info) // Signed { invoice, xml, hash, qr, egsId }
})

export const issueStandard = Effect.gen(function* () {
  const egs = yield* Egs.load("riyadh-pos-1")
  const info = yield* Invoice.standard({
    number: "INV-2001",
    buyer: {
      name: "Fatoora Samples LTD",
      vatNumber: "399999999800003",
      address: { street: "Salah Al-Din", building: "1111", district: "Al-Murooj", city: "Riyadh", postalCode: "12222" }
    },
    supplyDate: "2026-12-09", // required on standard invoices (BR-KSA-15)
    lines: [{ name: "Consulting", quantity: 10, unitPrice: "500.00", unitCode: "HUR" }],
    payment: { means: "bank-transfer", terms: "Net 30" }
  })
  return yield* egs.sign(info)
})
```

- `Invoice.*` validates the input (failures: `InvalidInput`, every problem listed with `path` and `fix`), computes every amount, VAT breakdown and total.
- `egs.sign` takes the next ICV and the previous hash inside `EgsStore.advance` (serialized per EGS), fills the seller from the EGS, builds the XAdES signature and QR. Do not set `seller` on the input.
- Defaults: random UUID v4, issue date and time now in Asia/Riyadh, currency SAR, type `invoice`.
- **Persist what you need immediately**: at minimum the `Signed` value (XML text, hash, qr) before any network call. A signed invoice has consumed a chain slot.

## Step 4: check and submit

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"
import type { Invoice } from "fatoora-kit"

export const submit = (signed: Invoice.Signed) =>
  Effect.gen(function* () {
    const egs = yield* Egs.load(signed.egsId)
    const report = yield* egs.check(signed) // never fails on errors: XSD, EN 16931, KSA, QR, SIGNATURE, PIH
    if (!report.valid) return { sent: false as const, errors: report.errors }
    const result = yield* egs.submit(signed) // check again, then report (simplified) or clear (standard)
    if (result.status === "QUEUED") return { sent: false as const, queued: result.reason } // simplified, Outbox, ZATCA down
    return { sent: true as const, status: result.status, warnings: result.warnings, clearedXml: result.clearedXml }
  })
```

| Result `status` | httpStatus | Meaning | Do |
|---|---|---|---|
| `REPORTED` | 200 | simplified accepted | done |
| `CLEARED` | 200 | standard accepted and stamped | store `clearedXml`, give it to the buyer |
| `ACCEPTED_WITH_WARNINGS` | 202 | accepted, `warnings` present | store; fix the cause in later invoices |
| `ALREADY_SUBMITTED` | 208 / 409 | same hash already submitted in 24 h | success; do not loop, do not re-sign |
| `QUEUED` | n/a | simplified only; ZATCA unreachable and an `Outbox` is provided | hand the invoice over; drain later |

- `egs.submit` fails with `ValidationFailed` **before sending** if local checks find errors.
- `egs.report` / `egs.clear` skip the check and queue; they refuse the wrong kind (`WRONG-ENDPOINT`) and another EGS's invoice (`EGS-MISMATCH`).
- Retry: only `FatooraUnavailable`, with the same `Signed`. After a crash between a success and your bookkeeping, resubmit the same `Signed`: ZATCA answers 208/409.
- Optional automatic retry of invoice endpoints: `Fatoora.layerWith({ timeout, retry: { times } })` (never applied to CSID calls).

Standard invoice rule: **hand the buyer nothing before `CLEARED`**. If ZATCA is down, the sale waits (the kit never queues standard invoices).

## Step 5: export and archive

```ts
import { Effect } from "effect"
import { Qr } from "fatoora-kit/advanced"
import { Pdf } from "fatoora-kit/pdf"
import type { Invoice } from "fatoora-kit"

// Simplified: signed XML is the document; QR is on the receipt
export const simplifiedExports = (signed: Invoice.Signed) =>
  Effect.gen(function* () {
    const pdf = yield* Pdf.make(signed) // A4 bilingual PDF/A-3b with the signed XML embedded
    const receipt = yield* Pdf.receipt(signed, { width: "80mm" }) // thermal receipt, simplified only
    const qrPng = Qr.png(signed.qr, { size: 256 })
    return { xml: signed.xml, pdf, receipt, qrPng }
  })

// Standard: the cleared XML is the legal invoice
export const standardExports = (signed: Invoice.Signed, submitted: Invoice.Submitted) =>
  Effect.gen(function* () {
    const pdf = yield* Pdf.make({ signed, submitted }) // embeds submitted.clearedXml
    return { xml: submitted.clearedXml, qr: submitted.clearedQr, pdf }
  })
```

| Deliverable | Source |
|---|---|
| Simplified invoice file | `signed.xml` (byte for byte) |
| Standard invoice file | `submitted.clearedXml` (not `signed.xml`); `submitted.clearedQr` for the printed QR |
| PDF | `Pdf.make(signed)` / `Pdf.make({ signed, submitted })` (standard without `clearedXml` gives `PdfError` `NotSigned`, also after the clearance-off fallback) |
| Receipt | `Pdf.receipt(signed, { width: "80mm" | "58mm" })` |
| QR image | `Qr.png(qr, { size })`, `Qr.svg(qr)` |
| Read back | `Pdf.extract(bytes)` gives the embedded XML; `Pdf.verify(bytes)` checks PDF/A-3 |

Archive per invoice: the signed XML, the cleared XML, the PDF, the ZATCA result (`status`, `httpStatus`, `warnings`), `signed.hash`, `invoice.icv`. Store XML as text exactly as returned. Already-cleared invoices (208) return no new `clearedXml`: store it the first time.

## Whole flow, Effect

```ts
import { Effect } from "effect"
import { Egs, Invoice, Zatca, ZatcaEnv } from "fatoora-kit"
import { Pdf } from "fatoora-kit/pdf"

const seller: Invoice.Seller = {
  name: "Maximum Speed Tech Supply LTD",
  vatNumber: "399999999900003",
  crn: "1010010000",
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
}

const program = Effect.gen(function* () {
  const egs = yield* Egs.make({
    id: "demo-1",
    seller,
    device: { solution: "Acme POS", model: "X1", serial: "0001" },
    branch: { name: "Riyadh Main", industry: "Retail" },
    issues: ["simplified"]
  })
  yield* egs.onboard({ otp: "<OTP>" })
  const signed = yield* egs.sign(
    yield* Invoice.simplified({ number: "INV-1", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }], payment: { means: "cash" } })
  )
  const result = yield* egs.submit(signed)
  const pdf = yield* Pdf.make(signed)
  return { status: result.status, qr: signed.qr, pdfBytes: pdf.length }
})

export const run = () =>
  Effect.runPromise(program.pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.Sandbox)))
```

Catching errors by tag:

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"
import type { Invoice } from "fatoora-kit"

export const safeSubmit = (signed: Invoice.Signed) =>
  Effect.gen(function* () {
    const egs = yield* Egs.load(signed.egsId)
    return yield* egs.submit(signed)
  }).pipe(
    Effect.catchTag("FatooraUnavailable", (e) => Effect.succeed(`retry later: ${e.message}`)),
    Effect.catchTag("InvoiceRejected", (e) => Effect.succeed(e.errors.map((i) => `${i.code}: ${i.fix ?? i.message}`).join("\n")))
  )
```

## Whole flow, Promise

```ts
import type { Invoice } from "fatoora-kit"
import { Zatca, ZatcaError } from "fatoora-kit/promise"

declare const seller: Invoice.Seller

await using zatca = await Zatca.create({ env: "sandbox", store: { path: "./.zatca" } }) // or `await zatca.dispose()`
const egs = await zatca.egs.make({
  id: "demo-1",
  seller,
  device: { solution: "Acme POS", model: "X1", serial: "0001" },
  branch: { name: "Riyadh Main", industry: "Retail" },
  issues: ["simplified", "standard"]
})
await egs.onboard({ otp: "<OTP>" })

const simplified = await egs.sign(
  await zatca.invoice.simplified({ number: "INV-1", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }], payment: { means: "cash" } })
)
const standard = await egs.sign(
  await zatca.invoice.standard({
    number: "INV-2",
    buyer: { name: "Fatoora Samples LTD", vatNumber: "399999999800003", address: { street: "Salah Al-Din", building: "1111", district: "Al-Murooj", city: "Riyadh", postalCode: "12222" } },
    supplyDate: "2026-12-09",
    lines: [{ name: "Consulting", quantity: 10, unitPrice: "500.00", unitCode: "HUR" }]
  })
)

try {
  await egs.submit(simplified)
  const cleared = await egs.submit(standard)
  if (cleared.status !== "QUEUED") {
    const pdf = await zatca.pdf({ signed: standard, submitted: cleared }) // embeds the cleared XML
    console.log(pdf.length, status(await egs.status()))
  }
} catch (error) {
  if (!(error instanceof ZatcaError)) throw error
  if (error.retryable) console.log("ZATCA unavailable: resubmit the same Signed later")
  else for (const issue of error.issues) console.error(issue.code, issue.fix ?? issue.message)
}

function status(s: { stage: string; warnings: ReadonlyArray<string> }) {
  return `${s.stage} ${s.warnings.join("; ")}`
}
```

Promise notes: `egs.status()` is a function (in Effect it is a value: `yield* egs.status`). `zatca.pdf`, `zatca.receipt`, `zatca.qr.png/svg`, `zatca.validate(xml, { previousHash? })`, `zatca.outbox.pending()/drain()`. Errors are always `ZatcaError` with `_tag`, `code`, `issues`, `fix`, `status`, `retryable`.

## Credit and debit notes, prepayments

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"
import type { Invoice as InvoiceNs } from "fatoora-kit"

export const credit = (egsId: string, original: InvoiceNs.Signed) =>
  Effect.gen(function* () {
    const egs = yield* Egs.load(egsId)
    const note = yield* Invoice.simplified({
      number: "CN-42",
      type: "credit-note", // or "debit-note"
      original: original.invoice, // or { number: "INV-1", issueDate: "2026-12-09" }
      reason: "Goods returned by customer", // BR-KSA-17
      lines: [{ name: "Latte", quantity: 1, unitPrice: "14.00" }],
      payment: { means: "cash" }
    })
    return yield* egs.submit(yield* egs.sign(note)) // same ICV/PIH chain, same flow as the invoice amended
  })

export const prepayment = (egsId: string) =>
  Effect.gen(function* () {
    const egs = yield* Egs.load(egsId)
    const advance = yield* egs.sign(
      yield* Invoice.simplified({
        number: "PP-7",
        type: "prepayment",
        payment: { means: "bank-transfer" },
        lines: [{ name: "Advance, order 77", quantity: 1, unitPrice: "1000.00" }]
      })
    )
    yield* egs.submit(advance)
    const final = yield* Invoice.simplified({
      number: "INV-77",
      payment: { means: "bank-transfer" },
      lines: [{ name: "Order 77", quantity: 1, unitPrice: "4000.00" }],
      prepayments: [{ invoice: advance.invoice, amount: "1000.00" }]
    })
    return yield* egs.submit(yield* egs.sign(final))
  })
```

Credit note against a standard invoice: use `Invoice.standard` with `buyer` and `supplyDate`; it is cleared. Rules: [05-invoice-content-rules.md](05-invoice-content-rules.md).

## Sandbox to simulation to production

```ts
import { Effect, Layer } from "effect"
import { EgsStore, Zatca, ZatcaEnv } from "fatoora-kit"
import { NodeFileSystem } from "@effect/platform-node"

// ZATCA_ENV=sandbox | simulation | production ; ZATCA_STORE_DIR per environment
const store = EgsStore.layerFile({ dir: process.env.ZATCA_STORE_DIR ?? "./.zatca" }).pipe(Layer.provide(NodeFileSystem.layer))
export const ZatcaLive = Zatca.make({ store }).pipe(Layer.provide(ZatcaEnv.layerConfig))
export const run = <A, E>(program: Effect.Effect<A, E, Zatca.Services>) => Effect.runPromise(program.pipe(Effect.provide(ZatcaLive)))
```

Promotion procedure (details and OTP sources: [02-getting-access.md](02-getting-access.md)):

1. Sandbox: dummy seller, OTP from the developer portal (sandbox.zatca.gov.sa). All flows work.
2. Simulation: `ZATCA_ENV=simulation`, a separate store, the taxpayer's real seller data, a real simulation OTP per device. `Egs.make` again (new ids), `onboard`, issue test invoices, test `renew` and outbox.
3. Production: `ZATCA_ENV=production`, a production store (SQL or file with `encryptionKey`, or KMS), new `Egs.make`, a real production OTP per device, `onboard`, issue the first invoice and check the FATOORA portal statistics.
4. Never carry sandbox or simulation EGS records, keys or chain heads into production (they fail with `EgsNotReady`, and keys must be fresh).

## What can fail at each step

| Step | Typical error | Fix |
|---|---|---|
| `Egs.make` | `InvalidInput` (VAT number, duplicate id) | read `issues` |
| `onboard` | `Unauthorized` (OTP) | new OTP, `restart: true` if needed |
| `onboard` | `InvoiceRejected` on a sample | seller data; read `errors[].code` |
| `onboard` | `FatooraUnavailable` | call `onboard` again later |
| `Invoice.*` | `InvalidInput` | fix input by `path` and `fix` |
| `egs.sign` | `EgsNotReady` (not onboarded, wrong env or kind, expired certificate) | follow `fix` |
| `egs.submit` | `ValidationFailed` | fix and re-sign |
| `egs.submit` | `InvoiceRejected` | fix and re-issue (new invoice, new ICV) |
| `egs.submit` | `Unauthorized` / `EgsNotReady` | renew certificate, check env |
| `egs.submit` | `FatooraUnavailable` | resubmit same `Signed`; simplified: Outbox |

More: [07-troubleshooting.md](07-troubleshooting.md).
