# fatoora-kit documentation

TypeScript SDK for ZATCA e-invoicing (FATOORA, Phase 2): build invoices, sign them, validate them locally, onboard devices, report and clear. One API with [Effect](https://effect.website), the same API with plain Promises.

> **Unofficial: not affiliated with ZATCA.**

```ts
import { Effect } from "effect"
import { Egs, Invoice, Zatca, ZatcaEnv } from "fatoora-kit"

declare const seller: Invoice.Seller
declare const device: Egs.Device
declare const branch: Egs.Branch

const program = Effect.gen(function* () {
  const egs = yield* Egs.make({ id: "riyadh-pos-1", seller, device, branch, issues: ["simplified"] })
  yield* egs.onboard({ otp: "<OTP>" })
  const invoice = yield* Invoice.simplified({ number: "INV-1001", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }] })
  const signed = yield* egs.sign(invoice)
  yield* egs.submit(signed)
  return signed.qr
})

program.pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.Sandbox))
```

## 🚀 Start here

| Page | What you get |
|---|---|
| [Getting started](01-getting-started.md) | Install, then onboard, sign and submit on the sandbox, with Effect and with Promises |
| [Concepts](02-concepts.md) | EGS, CSIDs, the PIH/ICV chain, standard vs simplified, environments |

## 📘 Guides

| Page | What you get |
|---|---|
| [Onboarding](03-onboarding.md) | OTP, CSR, compliance checks, production CSID, renewal |
| [Invoices](04-invoices.md) | The invoice input model: lines, VAT, allowances, prepayments, credit and debit notes, currencies |
| [Submitting](05-submitting.md) | Report vs clear, the `Submitted` result, retries, the Outbox, duplicates, clearance-off fallback |
| [Validation](06-validation.md) | Local checks before any HTTP call, `ValidationReport`, issue codes and fix hints |
| [Exports](07-exports.md) | XML, QR (TLV, SVG, PNG) and PDF/A-3b invoices and receipts |
| [Storage](08-storage.md) | Memory, file and SQL stores, your own store, KMS/HSM signers, swapping the HTTP client |
| [Promise API](09-promise-api.md) | Using fatoora-kit without Effect; `ZatcaError` |
| [Testing](10-testing.md) | `ZatcaTest`: a fake FATOORA with scripted outcomes, no network |
| [Runtimes and POS apps](15-runtimes-and-pos.md) | Workers, React Native, build on the device and sign on the server |
| [Environments](14-environments.md) | Sandbox vs simulation vs production, where each OTP comes from, sandbox quirks |
| [Going live](13-going-live.md) | Sandbox → simulation → production, the production checklist, renewal, monitoring, recovery |

## 📚 Reference

| Page | What you get |
|---|---|
| [Errors](11-errors.md) | Every error tag: when it happens, whether to retry, what to do |
| [Advanced](12-advanced.md) | Low-level modules from `fatoora-kit/advanced` |

## 📦 Entry points

| Import | What |
|---|---|
| `fatoora-kit` | `Egs`, `Invoice`, `Vat`, `Zatca`, `ZatcaEnv`, the services (`EgsStore`, `Signer`, `Fatoora`, `Outbox`) and all errors |
| `fatoora-kit/promise` | The same API with Promises: `Zatca.create`, `ZatcaError`, `conformance` |
| `fatoora-kit/pdf` | `Pdf.make`, `Pdf.receipt`, `Pdf.extract`, `Pdf.verify` |
| `fatoora-kit/testing` | `ZatcaTest` (the fake FATOORA) and `conformance` |
| `fatoora-kit/invoice` | `Invoice`, `Qr`, `Vat` only: for POS apps and React Native (no signing) |
| `fatoora-kit/device` | `fatoora-kit/invoice` plus `Device.sign`: devices that sign offline with their own key (React Native) |
| `fatoora-kit/advanced` | `Xml`, `Hash`, `Signature`, `Qr`, `Csr`, `Keys`, `Certificate`, `Checks`, `PreSubmit`, `Validation` |

Next: [Getting started](01-getting-started.md)
