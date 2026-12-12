<div align="center">

<img src="assets/icon.svg" width="96" height="96" alt="fatoora-kit">

# fatoora-kit

**Saudi e-invoicing (ZATCA / FATOORA Phase 2) for TypeScript.**<br>
Onboard devices, build and sign invoices, validate them like ZATCA does, submit them, and export XML, QR and PDF/A-3.

[![npm](https://img.shields.io/npm/v/fatoora-kit?color=0b7)](https://www.npmjs.com/package/fatoora-kit)
[![license](https://img.shields.io/badge/license-MIT-blue)](#-license)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)](https://www.typescriptlang.org)
[![Effect](https://img.shields.io/badge/built%20on-Effect%20v4-black)](https://effect.website)

[📚 Docs](docs/README.md) · [🚀 Getting started](docs/01-getting-started.md) · [🤖 Agent skills](#-agent-skills) · [🤝 Contributing](CONTRIBUTING.md)

</div>

> [!NOTE]
> **Unofficial.** fatoora-kit is a community project. It is not affiliated with, or endorsed by, ZATCA.

## ✨ Why fatoora-kit

- 🧾 **The whole FATOORA API**: compliance CSID, compliance checks, production CSID, renewal, reporting and clearance.
- 🌍 **Every environment**: developer-portal sandbox, simulation and production, picked with one layer or one option.
- ✅ **Validates before it sends**: XSD, EN 16931 and KSA business rules, QR, signature and hash chain, with the same issue codes as ZATCA's official SDK, plus a fix hint for each.
- 📤 **Exports everything**: signed UBL XML, the QR payload (PNG or SVG), and bilingual (Arabic and English) PDF/A-3b invoices and thermal receipts with the XML embedded.
- 🔗 **Hash chain handled for you**: invoice counter and previous-invoice hash advance atomically per device, even with concurrent signers.
- 🔌 **Adapters and DI**: storage (memory, file, SQL, or yours), signer (local key or your KMS/HSM), HTTP client and retry queue are all swappable.
- 🧪 **Testable offline**: a fake FATOORA that you script per call (`"reported"`, `"rejected:BR-KSA-17"`, outages...).
- ⚡ **Effect or Promises**: a full [Effect](https://effect.website) API, and the same API with `async`/`await` for apps that don't use Effect.
- 🪶 **Pure JavaScript**: no Java, no OpenSSL, no native modules at runtime.

## 📦 Install

```sh
npm install fatoora-kit effect
# or: bun add fatoora-kit effect · pnpm add fatoora-kit effect
```

### 🤖 Or let your coding agent do it

Paste this into Claude Code, Cursor, Codex or any coding agent, in your app's repo:

```text
Integrate this app with ZATCA e-invoicing (FATOORA, Phase 2) using the fatoora-kit npm package.

1. Install fatoora-kit with this repo's package manager, run `npx skills sync`, and read the
   zatca-einvoicing and fatoora-kit skills before writing any code.
2. Before coding, ask me with your question tool (one question per decision, with options):
   - Which invoices we issue: simplified (B2C), standard (B2B) or both.
   - Where to keep the EGS devices, keys and invoice chain: in memory (tests only), a file on
     the device, our database, object storage such as S3, or a KMS/HSM for keys.
   - Where the outbox lives, so invoices survive a ZATCA outage.
   - Which environment to start in (sandbox, simulation or production).
   - The seller details I haven't put in the code: VAT number, CRN, address, branch.
3. Use the Effect API (`fatoora-kit`) if this app uses Effect, otherwise `fatoora-kit/promise`.
4. Add a one-time onboarding step that takes the OTP at run time. Ask me for the OTP; never
   make one up, hard-code it or commit it. Never log or commit keys or certificates.
5. Wire invoicing into the existing sales flow: build, sign, submit, keep the signed XML, hash,
   QR and ZATCA response, and show the QR on receipts and invoices.
6. Test with `fatoora-kit/testing` (a fake ZATCA, no network), then list what is left before
   going live, using the production checklist in the zatca-einvoicing skill.
```

## 🚀 Quick start

### With Promises

```ts
import { Zatca } from "fatoora-kit/promise"

await using zatca = await Zatca.create({ env: "sandbox", store: { path: "./.zatca" } })

// 1. Register a device (EGS) once: CSR, compliance checks, production CSID
const egs = await zatca.egs.make({ id: "riyadh-pos-1", seller, device, branch, issues: ["simplified"] })
await egs.onboard({ otp: "<OTP>" }) // sandbox: ZATCA developer portal; simulation and production: FATOORA portal

// 2. Build, sign and submit an invoice
const invoice = await zatca.invoice.simplified({
  number: "INV-1001",
  lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
})
const signed = await egs.sign(invoice) // counter + previous hash, XAdES signature, QR
await egs.submit(signed)               // validated locally first, then reported to ZATCA

// 3. Export
const pdf = await zatca.pdf(signed)    // PDF/A-3b with the XML embedded
const qrPng = zatca.qr.png(signed.qr)
```

### With Effect

```ts
import { Effect } from "effect"
import { Egs, Invoice, Zatca, ZatcaEnv } from "fatoora-kit"

const program = Effect.gen(function* () {
  const egs = yield* Egs.make({ id: "riyadh-pos-1", seller, device, branch, issues: ["simplified"] })
  yield* egs.onboard({ otp: "<OTP>" })
  const invoice = yield* Invoice.simplified({ number: "INV-1001", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }] })
  const signed = yield* egs.sign(invoice)
  yield* egs.submit(signed)
  return signed.qr
})

program.pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.Sandbox)) // or .Simulation, .Production
```

<details>
<summary>What are <code>seller</code>, <code>device</code> and <code>branch</code>?</summary>

```ts
import { Egs, Invoice } from "fatoora-kit"
// Promise API: import type { Branch, Device, Seller } from "fatoora-kit/promise"

const seller = {
  name: "Maximum Speed Tech Supply LTD",
  vatNumber: "399999999900003",
  crn: "1010010000",
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" },
} satisfies Invoice.Seller
const device = { solution: "Acme POS", model: "X1", serial: "0001" } satisfies Egs.Device
const branch = { name: "Riyadh Main", industry: "Retail" } satisfies Egs.Branch
```

Each is also an Effect Schema (`Invoice.Seller`, `Egs.Device`, `Egs.Branch`), so you can decode untrusted input with `Schema.decodeUnknownSync(Invoice.Seller)(json)`.

</details>

## 🧭 How it fits together

```mermaid
flowchart LR
  A[Egs.make] --> B[onboard<br/>CSR · compliance · CSID]
  B --> C[Invoice.simplified / standard]
  C --> D[egs.sign<br/>ICV · PIH · XAdES · QR]
  D --> E{egs.check<br/>XSD · EN · KSA · QR · SIG · PIH}
  E -- issues --> F[ValidationFailed<br/>nothing sent]
  E -- ok --> G{type}
  G -- simplified --> H[report]
  G -- standard --> I[clear]
  H & I --> J[XML · QR · PDF/A-3]
```

## 📥 Entry points

| Import | What you get |
|---|---|
| `fatoora-kit` | `Egs`, `Invoice`, `Vat`, `Zatca`, `ZatcaEnv`, the services (`EgsStore`, `Signer`, `Fatoora`, `Outbox`) and every error |
| `fatoora-kit/promise` | The same API with Promises; failures throw `ZatcaError` |
| `fatoora-kit/pdf` | `Pdf.make`, `Pdf.receipt`, `Pdf.extract`, `Pdf.verify` |
| `fatoora-kit/testing` | `ZatcaTest`: a fake FATOORA, no network |
| `fatoora-kit/invoice` | Lightweight, for POS apps and React Native: build invoices, unsigned XML, preview QR; your server signs |
| `fatoora-kit/device` | Like `invoice`, plus `Device.sign`: sign offline on the device with its own key, certificate and chain, and get the Phase 2 QR |
| `fatoora-kit/advanced` | Low-level building blocks: `Xml`, `Hash`, `Signature`, `Qr`, `Csr`, `Keys`, `Certificate`, `Validation` |

## 🔌 Bring your own infrastructure

| Service | Default | Swap in |
|---|---|---|
| 💾 `EgsStore` | in memory | file (encrypted), SQL (Postgres, MySQL, SQLite, SQL Server), or your own |
| 🔐 `Signer` | local key | your KMS or HSM: the private key never leaves the vault |
| 🌐 `Fatoora` | fetch-based client | custom retry policy, proxy, recorder, or the test fake |
| 📮 `Outbox` | none | file or SQL: invoices queued during an outage survive restarts |

Your own store has to pass the same `conformance` suite as the built-in ones. See [Storage and adapters](docs/08-storage.md).

## 📚 Documentation

| | |
|---|---|
| 🚀 [Getting started](docs/01-getting-started.md) | Install, onboard a sandbox device, send your first invoice |
| 🧠 [Concepts](docs/02-concepts.md) | EGS, CSIDs, the hash chain, reporting vs clearance, environments |
| 🪪 [Onboarding](docs/03-onboarding.md) | OTP, compliance checks, production CSID, renewal |
| 🧾 [Invoices](docs/04-invoices.md) | Lines, VAT categories, allowances, prepayments, credit and debit notes |
| 📤 [Submitting](docs/05-submitting.md) | Report, clear, warnings, retries, the outbox |
| ✅ [Validation](docs/06-validation.md) | Pre-submit checks, issue codes, fix hints |
| 🖨️ [Exports](docs/07-exports.md) | XML, QR, PDF/A-3 invoices and receipts |
| 🔌 [Storage and adapters](docs/08-storage.md) | Stores, signers, HTTP, dependency injection |
| ⏳ [Promise API](docs/09-promise-api.md) | Using fatoora-kit without Effect |
| 🧪 [Testing](docs/10-testing.md) | The fake FATOORA |
| 🚨 [Errors](docs/11-errors.md) | Every error, and what to do about it |
| 🛠️ [Advanced](docs/12-advanced.md) | Hashing, signing, QR and CSR by hand |
| 📱 [Runtimes and POS apps](docs/15-runtimes-and-pos.md) | Cloudflare Workers, React Native, building on the device and signing on the server |
| 🌍 [Environments](docs/14-environments.md) | Sandbox vs simulation vs production, and sandbox quirks |
| 🚦 [Going live](docs/13-going-live.md) | Sandbox → simulation → production, checklist, renewal, monitoring |

## 🤖 Agent skills

fatoora-kit ships [agent skills](skills/) so coding agents (Claude Code, Cursor, Codex and others) use it correctly:

| Skill | Teaches |
|---|---|
| `zatca-einvoicing` | ZATCA end to end with fatoora-kit: Phase 2 rules, getting the OTP and portal access, every API status, invoice rules, operations, real-world errors |
| `fatoora-kit` | The golden path: onboard, sign, validate, submit, export |
| `fatoora-kit-adapters` | Plugging in your database, KMS, HTTP client and outbox |
| `fatoora-kit-troubleshooting` | Reading validation issues and ZATCA rejections, and fixing them |

```sh
# from the npm package you installed (skills stay in step with the package version)
npx skills sync

# or straight from GitHub, via skills.sh
npx skills add mi3lix9/fatoora-kit
```

## 🛡️ Correctness

fatoora-kit is checked against ZATCA's official Java SDK (R3.4.8):

- 🔏 Hashes and QR codes match the SDK on its own sample invoices.
- ✅ Generated invoices pass the SDK validator, and the local validator gives the same verdicts as the SDK on 266 invoices, plus 21 with a tampered QR, signature or hash.
- 🖨️ PDFs pass veraPDF as PDF/A-3b.
- 💾 The SQL store is tested against a real PostgreSQL database.

## 🤝 Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the setup, the checks to run and how the ZATCA SDK oracle works.

## 📄 License

[MIT](LICENSE). ZATCA, FATOORA and the related names are used only to describe compatibility.
