# Concepts

```mermaid
flowchart LR
  A["Egs.make<br/>key + record"] --> B["egs.onboard({ otp })<br/>CSR → compliance CSID<br/>→ checks → production CSID"]
  B --> C["Invoice.simplified / standard<br/>build + validate input"]
  C --> D["egs.sign<br/>ICV, PIH, XAdES, QR"]
  D --> E["egs.check<br/>XSD, EN 16931, KSA, QR, signature, PIH"]
  E -->|errors| X["ValidationFailed<br/>nothing sent"]
  E -->|ok, simplified| R["report<br/>give to buyer, report within 24 h"]
  E -->|ok, standard| L["clear<br/>ZATCA returns the legal XML"]
  R -.->|FATOORA down| Q[("Outbox")]
  Q -.->|drain| R
```

`egs.submit` runs the whole bottom half: `check`, then `report` or `clear`.

## 🖨️ EGS: the device

An EGS (e-invoicing generation solution) is one signing unit: a POS terminal, a server, a branch. Each has:

| Part | Meaning |
|---|---|
| `id` | Your key for it (`Egs.load(id)`) |
| `seller` | The taxpayer. `vatNumber` must match the certificate |
| `device` | `solution`, `model`, `serial`: written into the CSR as `1-<solution>\|2-<model>\|3-<serial>` |
| `branch` | `name` (CSR organizational unit) and `industry` (business category) |
| `issues` | `["simplified"]`, `["standard"]` or both. Fixes what the certificate may sign |
| key | A secp256k1 key, held by the [store](08-storage.md) or by a KMS ([Signer](08-storage.md#-signer-local-keys-vs-kmshsm)) |
| chain | The last signed invoice: `{ icv, hash }` |

A handle only holds the id. Every method reads fresh state from the `EgsStore`, so handles never go stale and work across processes.

| Lifecycle `stage` | Meaning |
|---|---|
| `created` | Key only. Cannot sign |
| `compliance` | Compliance CSID issued, checks pending |
| `production` | Production CSID issued. Can sign and submit |

## 🔐 CSIDs

A CSID is an X.509 certificate from ZATCA plus an API secret.

| CSID | Used for | Obtained by |
|---|---|---|
| Compliance (CCSID) | Sending ZATCA's sample invoices | CSR + OTP |
| Production (PCSID) | Real signing, reporting, clearance | Passing the compliance checks |

The OTP is single use. `egs.onboard` keeps the compliance CSID after the first call, so a retry never burns another OTP. See [Onboarding](03-onboarding.md).

## ⛓️ The PIH hash chain and ICV counter

Every invoice carries:

- **ICV**: a counter, 1 for the first invoice of the device, then +1.
- **PIH**: the hash of the previous invoice (`signed.hash`). The first invoice uses `INITIAL_PIH`, the base64 SHA-256 of `"0"`.

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"

declare const egs: Egs.Handle

const chain = Effect.gen(function* () {
  const a = yield* egs.sign(yield* Invoice.simplified({ number: "A", lines: [{ name: "x", quantity: 1, unitPrice: 10 }] }))
  const b = yield* egs.sign(yield* Invoice.simplified({ number: "B", lines: [{ name: "x", quantity: 1, unitPrice: 10 }] }))
  console.log(a.invoice.icv, b.invoice.icv) // n, n + 1
  console.log(b.invoice.pih === a.hash) // true
  console.log((yield* egs.status).chain) // { icv, hash: b.hash }
})
```

`egs.sign` takes the next ICV and PIH inside `EgsStore.advance`, which the store must serialize per device. Concurrent signs never share an ICV. If the store breaks that rule, [`conformance`](08-storage.md#-prove-your-store-with-the-conformance-test) catches it.

Do not sign an invoice and throw it away: it already advanced the chain.

## 🧾 Standard vs simplified

| | Standard (B2B) | Simplified (B2C) |
|---|---|---|
| Builder | `Invoice.standard` | `Invoice.simplified` |
| ZATCA flow | **Clearance**: send first, ZATCA stamps it | **Reporting**: hand over now, report within 24 h |
| Endpoint | `egs.clear` | `egs.report` |
| Legal document | The cleared XML (`submitted.clearedXml`) | Your signed XML |
| Buyer | Required, with `supplyDate` | Optional |
| Flags | `thirdParty`, `nominal`, `export`, `summary`, `selfBilled` | `thirdParty`, `nominal`, `summary` |
| When ZATCA is down | `FatooraUnavailable`: do not hand it over | Queue in the [Outbox](05-submitting.md#-outbox) |

## 🌍 Environments

| `ZatcaEnv` layer | `env` (Promise) | Portal | OTP | Certificates |
|---|---|---|---|---|
| `ZatcaEnv.Sandbox` | `"sandbox"` | Developer portal | From the developer portal | Test |
| `ZatcaEnv.Simulation` | `"simulation"` | Pre-production simulation | From the FATOORA portal (main account) | Test-signed |
| `ZatcaEnv.Production` | `"production"` | Production | From the FATOORA portal (main account) | Legally binding |

```ts
import { ZatcaEnv } from "fatoora-kit"

const proxied = ZatcaEnv.make({ name: "sandbox", baseUrl: "https://zatca-proxy.example.com/developer-portal" })
const fromConfig = ZatcaEnv.layerConfig // reads ZATCA_ENV and optional ZATCA_BASE_URL
```

| Variable | Values |
|---|---|
| `ZATCA_ENV` | `sandbox`, `simulation`, `production` |
| `ZATCA_BASE_URL` | Optional override, for a proxy |

Full comparison, and the sandbox quirks to know before you test there: [Environments](14-environments.md).

Rules worth knowing:

- An EGS records the environment it was created in. Using it under another `ZatcaEnv` fails with `EgsNotReady` (the `fix` names the right layer).
- `ZatcaEnv` is read when the `Zatca` layer is built. To talk to another environment, build another layer.
- The certificate template in the CSR follows the environment, so a sandbox EGS can never become a production one.

Next: [Onboarding](03-onboarding.md), [Invoices](04-invoices.md), [Submitting](05-submitting.md)
