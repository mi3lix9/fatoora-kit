---
name: fatoora-kit
description: >-
  Use the `fatoora-kit` npm package (unofficial TypeScript SDK for ZATCA / FATOORA Saudi
  e-invoicing, Effect v4 or plain Promises) to onboard an EGS device (CSR, OTP, compliance CSID,
  production CSID), build standard (B2B, clearance) and simplified (B2C, reporting) invoices,
  credit/debit notes and prepayments, sign them (XAdES, ICV/PIH chain, QR), check them locally,
  report or clear them with ZATCA, and export XML, QR and PDF/A-3. Use whenever code imports
  `fatoora-kit`, or the task mentions ZATCA, FATOORA, Saudi e-invoice, Phase 2, CSID, EGS,
  clearance, reporting, ZatcaTest or `fatoora-kit/promise`.
---

# fatoora-kit

Unofficial TypeScript SDK for ZATCA e-invoicing. Prefer the high-level API (`Egs`, `Invoice`); every function takes one plain object. Source of truth is the package types: read `node_modules/fatoora-kit/src/` when unsure.

Related skills: `fatoora-kit-adapters` (database, KMS, outbox, HTTP), `fatoora-kit-troubleshooting` (rejections, error tags, BR-KSA codes).

## Entry points

| Import | What |
|---|---|
| `fatoora-kit` | Effect API: `Egs`, `Invoice`, `Vat`, `Zatca`, `ZatcaEnv`, services (`EgsStore`, `Signer`, `Fatoora`, `Outbox`), error classes |
| `fatoora-kit/promise` | Same behavior without Effect: `Zatca.create`, `ZatcaError`, `conformance`, types `Seller`, `Device`, `Branch` |
| `fatoora-kit/pdf` | `Pdf.make`, `Pdf.receipt`, `Pdf.extract`, `Pdf.verify` (PDF/A-3b with the XML embedded) |
| `fatoora-kit/testing` | `ZatcaTest.layer(...)`: a whole fake ZATCA, no network |
| `fatoora-kit/invoice` | Lightweight (POS, React Native, browsers): `Invoice` (build, `toXml`, `previewQr`), `Qr`, `Vat`. No signing, network, validation or file system |
| `fatoora-kit/device` | `fatoora-kit/invoice` plus `Device.sign(info, { privateKey, certificate, counter, previousHash, seller?, signingTime? })`: offline signing on a device that holds its own key (React Native). Hermes-safe |
| `fatoora-kit/advanced` | Low level: `Xml`, `Hash`, `Signature`, `Qr`, `Csr`, `Keys`, `Certificate`, `Checks`, `PreSubmit`, `Validation` |

## Golden path (Effect)

```ts
import { Effect } from "effect"
import { Egs, Invoice, Zatca, ZatcaEnv } from "fatoora-kit"
import { Pdf } from "fatoora-kit/pdf"

const seller = {
  name: "Acme Trading",
  vatNumber: "399999999900003", // 15 digits, starts and ends with 3 (sandbox: this one)
  crn: "1010010000",
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
} satisfies Invoice.Seller

const program = Effect.gen(function*() {
  // 1. Once per device. Persist the store (see fatoora-kit-adapters): the default is memory.
  const egs = yield* Egs.make({
    id: "riyadh-pos-1",
    seller,
    device: { solution: "Acme POS", model: "X1", serial: "0001" },
    branch: { name: "Riyadh Main", industry: "Retail" },
    issues: ["simplified", "standard"] // kinds this device may sign; fixes the certificate
  })
  // 2. OTP: sandbox from the developer portal (sandbox.zatca.gov.sa), simulation and production from the FATOORA portal. Resumable if it fails midway.
  yield* egs.onboard({ otp: "<OTP>" })

  // 3. Build (validates, computes every amount) -> sign (fills seller, ICV, PIH, QR) -> check -> submit.
  const info = yield* Invoice.simplified({
    number: "INV-1001",
    lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
    payment: { means: "cash" }
  })
  const signed = yield* egs.sign(info)
  const report = yield* egs.check(signed) // local XSD / EN 16931 / KSA / QR / SIGNATURE / PIH; does not fail on errors
  if (!report.valid) return report.errors
  const result = yield* egs.submit(signed) // check + report (simplified) or clear (standard)

  // 4. Export.
  const pdf = yield* Pdf.make(signed) // Uint8Array, PDF/A-3b, XML embedded
  return { status: result.status, qr: signed.qr, xml: signed.xml, pdfBytes: pdf.length }
})

Effect.runPromise(program.pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.Sandbox)))
```

- `ZatcaEnv.Sandbox | Simulation | Production | make({ name, baseUrl }) | layerConfig` (reads `ZATCA_ENV`, `ZATCA_BASE_URL`). Forgetting it is a compile error.
- Later: `Egs.load(id)`, `Egs.list({ vatNumber?, env? })`, `Egs.remove(id)`, `yield* egs.status` (an Effect, not a property).
- `submit` returns `Submitted | Queued`; narrow with `result.status === "QUEUED"` (only when an `Outbox` layer is provided and ZATCA was down).

### Standard (B2B) invoice

```ts
const info = yield* Invoice.standard({
  number: "INV-2001",
  buyer: { name: "Buyer Co", vatNumber: "399999999800003", address: { street: "Salah Al-Din", building: "1111", district: "Al-Murooj", city: "Riyadh", postalCode: "12222" } },
  supplyDate: "2026-12-09", // required on standard invoices
  lines: [{ name: "Consulting", quantity: 10, unitPrice: "500.00", unitCode: "HUR" }],
  payment: { means: "bank-transfer", terms: "Net 30" } // split tender: payments: [{ means: "cash" }, { means: "card" }]
})
const signed = yield* egs.sign(info)
const result = yield* egs.submit(signed)
if (result.status !== "QUEUED") {
  // result.clearedXml is the legal invoice (ZATCA-stamped). Use it, not signed.xml, for archives and PDFs.
  const pdf = yield* Pdf.make({ signed, submitted: result })
}
```

Credit/debit note: `type: "credit-note" | "debit-note"`, `original: signedOriginal.invoice` (or `{ number, issueDate }`), `reason: "..."`. Prepayment: `type: "prepayment"`; the final invoice deducts it with `prepayments: [{ invoice: advance.invoice, amount: "1000.00" }]`. VAT: `Vat.standard` (default 15%), `Vat.zero("VATEX-SA-35")`, `Vat.exempt("VATEX-SA-30")`, `Vat.outOfScope("reason")`, passed as `vat` on lines. More shapes: [references/recipes.md](references/recipes.md).

## Promise variant

```ts
import { Zatca, ZatcaError } from "fatoora-kit/promise"

await using zatca = await Zatca.create({ env: "sandbox", store: { path: "./.zatca" } }) // or `await zatca.dispose()`
const egs = await zatca.egs.make({ id: "riyadh-pos-1", seller, device, branch, issues: ["simplified"] })
await egs.onboard({ otp: "<OTP>" })
const signed = await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }] }))
try {
  await egs.submit(signed)
} catch (e) {
  if (e instanceof ZatcaError && e.retryable) { /* FatooraUnavailable: resubmit the same `signed` later */ }
  else throw e // e._tag, e.code, e.issues, e.fix, e.status
}
const pdf = await zatca.pdf(signed) // Uint8Array; zatca.receipt(signed, { width: "80mm" }); zatca.qr.png(qr) / .svg(qr)
```

`Zatca.create({ env, baseUrl?, store?, signer?, outbox?, fetch?, fatoora?, layer? })`. `store: { path, encryptionKey? }` needs the optional peer `@effect/platform-node`. `zatca.validate(xml, { previousHash? })` checks any XML without an EGS.

## Testing (no network)

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"
import { ZatcaTest } from "fatoora-kit/testing"

const test = Effect.gen(function*() {
  const egs = yield* Egs.make({ id: "t1", seller, device, branch, issues: ["simplified"] })
  yield* egs.onboard({ otp: "any" })
  const signed = yield* egs.sign(yield* Invoice.simplified({ number: "T-1", lines: [{ name: "Latte", quantity: 1, unitPrice: "14.00" }], payment: { means: "cash" } }))
  const failure = yield* Effect.flip(egs.submit(signed)) // first scripted outcome
  const control = yield* ZatcaTest.Control
  return { tag: failure._tag, calls: yield* control.calls }
}).pipe(Effect.provide(ZatcaTest.layer({ fatoora: ["rejected:BR-KSA-17"] })))
```

`ZatcaTest.layer({ fatoora, compliance, otp, env, now, seed, store, outbox, certificateValidityDays })` provides store, signer, `ZatcaEnv` (sandbox), Fatoora, `Control`, a frozen clock and seeded UUIDs: same input, byte-identical XML. Outcomes: `"reported" | "cleared" | "already-submitted" | "unavailable" | "unauthorized" | `warning:${code}` | `rejected:${code}``, consumed in order, then success. Promise: `Zatca.create({ env: "sandbox", layer: ZatcaTest.layer() })`.

## Rules that bite

1. **One chain per EGS.** `egs.sign` takes the next ICV and the previous hash atomically through `EgsStore.advance`. Every process that signs for an EGS id must share one durable store; never run two stores for the same device.
2. **Never edit `Signed.xml`, `Signed.hash` or `Signed.qr`.** Any change breaks the hash, signature and QR. `egs.check` flags it (`SIGNATURE-HASH-FIELD`, `QR-MISMATCH`, `hashedXml`).
3. **Standard vs simplified is fixed by the device.** The kind must be in the EGS `issues`, else `EgsNotReady`. Standard needs `buyer` and `supplyDate`; simplified is reported within 24 h (BR-KSA-98).
4. **Do not set `seller` on invoices.** `egs.sign` fills it from the EGS (a different seller fails with `EGS-SELLER-MISMATCH`).
5. **Sandbox quirk:** the sandbox issues the SDK's sample certificate as the production CSID whatever CSR you send, so sign sandbox EGSs with the SDK sample key (`Zatca.make({ signer: Signer.layerSandbox(pem) })`, Promise `signer: { sandboxKey: pem }`, with `Data/Certificates/ec-secp256k1-priv-key.pem`; it refuses other environments; recipe: [references/recipes.md](references/recipes.md#sandbox-sign-with-the-sdk-sample-key)). Otherwise every submit fails pre-submit `signatureValue`. Simulation and production have no such quirk.
6. **Runtimes.** Full package: Node, Bun, Deno, Cloudflare Workers (no `nodejs_compat`; the XSD check is skipped with an `XSD-UNAVAILABLE` warning; pass PDF `fonts`). React Native: only `fatoora-kit/invoice` or `fatoora-kit/device`. Offline signing: `Device.sign` with the device's own key, certificate, ICV and previous hash (see api.md). Or sign on the server: the device sends its input plus `uuid`, `issueDate`, `issueTime` from the built invoice, the server rebuilds it (`Invoice.simplified(body)`, so totals are the server's) and signs and returns `signed.qr` for the receipt (`Invoice.previewQr` is tags 1-5, screen only). `effect` is a peer dependency. Recipe: [references/recipes.md](references/recipes.md#pos-build-on-the-device-sign-on-the-server).
7. **An EGS only works in the environment it was created in** (`EgsNotReady`). `ZatcaEnv` is read when the layer is built: provide another `Zatca` layer, do not switch per call.
8. **Retry rules.** Only `FatooraUnavailable` is retryable: resubmit the same `Signed` unchanged. `InvoiceRejected`, `ValidationFailed`, `Unauthorized` are not: fix the cause, and re-issue a rejected invoice. 208 (clearance) / 409 (reporting) are success (`ALREADY_SUBMITTED`).
9. **Amounts are decimal strings** (`"14.00"`); numbers are accepted but avoid floats.
10. `egs.record` and the store hold private keys and CSID secrets: never log them; encrypt at rest (`encryptionKey`) or use a KMS.
11. Issue date and time default to now in Asia/Riyadh (UTC+3). Dates are Gregorian `YYYY-MM-DD`.
12. Certificates expire: `yield* egs.status` has `warnings`; renew with `egs.renew({ otp })` (`rotateKey: true` for a new key).

## Errors

All errors are tagged (`Effect.catchTag`); the Promise API throws `ZatcaError` with the same `_tag`. Tags: `InvalidInput`, `ValidationFailed`, `InvoiceRejected`, `Unauthorized`, `FatooraUnavailable`, `UnexpectedResponse`, `EgsNotFound`, `EgsNotReady`, `EgsStoreError`, `CryptoError`, `XmlError`, `PdfError`, `OutboxError`. `InvalidInput`, `ValidationFailed` and `InvoiceRejected` carry `Issue`s with `code`, `message`, `path`, `fix`: read `fix` first. Full triage: skill `fatoora-kit-troubleshooting`.

## References

- [references/api.md](references/api.md): API cheat sheet (signatures, options, result types).
- [references/recipes.md](references/recipes.md): credit notes, prepayments, discounts and charges, foreign currency, renewal, offline queue, multi-tenant, PDF/QR export.
