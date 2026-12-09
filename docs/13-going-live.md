# 🚦 Going live

From a working sandbox integration to legally binding invoices in production.

```mermaid
flowchart LR
  S["🧪 Sandbox<br/>dummy data"] --> M["🎭 Simulation<br/>taxpayer's real data"] --> P["✅ Production<br/>legally binding"]
```

## 🌍 The three environments

| | Sandbox | Simulation | Production |
|---|---|---|---|
| `ZatcaEnv` / `env` | `Sandbox` / `"sandbox"` | `Simulation` / `"simulation"` | `Production` / `"production"` |
| Seller data | Dummy (VAT `399999999900003`) | The taxpayer's real data, as ZATCA holds it | Real |
| OTP from | Integration Sandbox page of the [developer portal](https://sandbox.zatca.gov.sa/) | [FATOORA portal](https://fatoora.zatca.gov.sa/), simulation mode | [FATOORA portal](https://fatoora.zatca.gov.sa/) |
| Who makes the OTP | The developer | The taxpayer's **main account** | The taxpayer's **main account** |
| Legal effect | None | None | Binding |

An EGS belongs to the environment it was created in, so moving up means **new EGS records**, each onboarded with its own OTP. Keys and certificates never move between environments.

## ✅ Before you start

| Item | Who | Done when |
|---|---|---|
| Developer portal account | Developer | You can log in to the developer portal and make sandbox OTPs |
| FATOORA portal access | Taxpayer | The main account can open the FATOORA portal |
| Seller details | Taxpayer | VAT number, CRN (or other ID) and national address exactly as registered with ZATCA |
| Go-live date | Taxpayer or adviser | Known. Check the taxpayer's wave on zatca.gov.sa |

## 1️⃣ Sandbox: build it

- Build against `ZatcaEnv.Sandbox` with dummy data, and sign with the SDK's sample key ([Environments](14-environments.md#-sandbox-quirks)).
- Run every flow you will use: simplified and/or standard invoices, credit and debit notes, discounts, prepayments, exemptions, foreign currency.
- Unit-test with the fake ZATCA ([Testing](10-testing.md)), no network.
- Read the configuration from the environment, so the same build runs everywhere:

```ts
import { Effect } from "effect"
import { Zatca, ZatcaEnv } from "fatoora-kit"

declare const program: Effect.Effect<void, never, Zatca.Services>

// ZATCA_ENV=sandbox | simulation | production, optional ZATCA_BASE_URL for a proxy
program.pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.layerConfig))
```

## 2️⃣ Simulation: rehearse it

- Create new EGS records with the taxpayer's **real** seller data. ZATCA checks it from here on.
- Ask the taxpayer for simulation OTPs (one per device) and onboard.
- Send realistic invoices through the same code path you will use in production.
- Rehearse the hard parts: renewal, a ZATCA outage (the [Outbox](05-submitting.md#-outbox)) and a rejected invoice.

## 3️⃣ Production: switch it on

- Set `ZATCA_ENV=production` and use a store with no sandbox or simulation records in it (or at least new EGS ids).
- Ask the taxpayer for a fresh production OTP per device, right before onboarding. It expires quickly and works once.
- Onboard each device, issue the first real invoice, and check it in the FATOORA portal's e-invoicing statistics.

## 🛡️ Production checklist

| Check | Done when |
|---|---|
| Durable store | SQL or file store, or a custom store that passes `conformance`. Never memory ([Storage](08-storage.md)) |
| Secrets | Store `encryptionKey` from a secret manager, or keys in a KMS/HSM. Never log `egs.record` |
| One chain per device | Every process that signs for one EGS uses the same store. One EGS per terminal or branch for throughput |
| Outbox | Durable, with one scheduled `drain`. Simplified invoices must reach ZATCA within 24 hours |
| Archive | Per invoice: signed XML, cleared XML (standard), PDF, ZATCA response, warnings. XML saved exactly as returned |
| Clock | NTP on every signing host |
| Renewal | A daily expiry check that alerts a person in time to get an OTP |
| Monitoring | Alerts on rejections, `Unauthorized`, outbox age and certificate expiry |
| Backups | Never restore a backup that is behind ZATCA: the chain would reuse ICVs |

## ♻️ Renewal

The production certificate expires. Renewal needs a fresh OTP from the taxpayer's main account, so start early: `egs.status` warns 30 days ahead.

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"

export const checkExpiry = (id: string) =>
  Effect.gen(function* () {
    const egs = yield* Egs.load(id)
    const status = yield* egs.status
    return { id, expiresAt: status.certificate?.expiresAt, warnings: status.warnings }
  })
```

Then `egs.renew({ otp })`. See Renewal in [Onboarding](03-onboarding.md).

## 📈 Monitoring

| Signal | Action |
|---|---|
| `status.warnings` | Certificate expires soon or has expired: renew |
| `Submitted.warnings` | Log them. The same warning on every invoice means bad source data |
| `InvoiceRejected` | Fix the data and issue a new invoice ([Validation](06-validation.md)) |
| `Unauthorized` | Wrong environment, or an expired or revoked certificate |
| Outbox items close to 24 hours old | ZATCA is down or your drain job stopped |
| Repeated `ALREADY_SUBMITTED` | Find out why you resubmit. ZATCA watches repeats |

## 🚑 When things go wrong

| Situation | Do |
|---|---|
| Lost store or key | The device can't continue its chain. Onboard a **new** EGS with a new OTP; the taxpayer can revoke the old certificate in the FATOORA portal |
| Certificate expired | `egs.sign` fails with `EgsNotReady`. Renew; if that fails, onboard a new EGS |
| Certificate revoked | That EGS is dead. Onboard a new one |
| ZATCA outage | The Outbox keeps the invoices; `drain` sends them later |

## ❓ Check with ZATCA

These are not settled in the sources this kit is built from. Confirm them on zatca.gov.sa:

- How long invoices must be kept (record keeping in the VAT Implementing Regulations).
- The taxpayer's wave and go-live date.

Next: [Errors](11-errors.md), [Storage](08-storage.md), [Submitting](05-submitting.md)
