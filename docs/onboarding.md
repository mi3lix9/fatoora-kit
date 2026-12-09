# Onboarding

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"

declare const seller: import("fatoora-kit").Invoice.Seller

export const onboard = Effect.gen(function* () {
  const egs = yield* Egs.make({
    id: "riyadh-pos-1",
    seller,
    device: { solution: "Acme POS", model: "X1", serial: "0001" },
    branch: { name: "Riyadh Main", industry: "Retail" },
    issues: ["standard", "simplified"]
  })
  const status = yield* egs.onboard({ otp: "123345" })
  console.log(status.stage, status.certificate?.expiresAt) // "production", ISO timestamp
})
```

## 🧭 What `onboard` does

| Step | Endpoint | Notes |
|---|---|---|
| 1. CSR + OTP → compliance CSID | `POST /compliance` | Saved immediately. The OTP is single use |
| 2. Compliance checks | `POST /compliance/invoices` | An invoice, a credit note and a debit note for **every kind** in `issues` (3 or 6 documents) |
| 3. Production CSID | `POST /production/csids` | Saved. The EGS can now sign |

The samples are signed with the compliance certificate on a throwaway chain. They never advance the production chain.

`onboard` does nothing when the EGS is already in stage `production`.

## 🔑 Get an OTP

| Environment | Where | Value |
|---|---|---|
| Sandbox | Developer portal | Any string, e.g. `"123345"` |
| Simulation, Production | The FATOORA portal, by the taxpayer, per device | A real, short-lived OTP |

Generate it right before `onboard`. It expires and works once.

## 📝 The CSR

`egs.onboard` builds the CSR from the EGS record, so you only choose the inputs of `Egs.make`.

| `Egs.make` field | Goes into the CSR as |
|---|---|
| `seller.name`, `seller.vatNumber` | Organization, UID |
| `device` | Serial number `1-<solution>\|2-<model>\|3-<serial>` |
| `branch.name`, `branch.industry` | Organizational unit, business category |
| `issues` | Title flags: `1000` standard, `0100` simplified, `1100` both |
| `seller.address` | Registered address |
| `ZatcaEnv` | Certificate template (`TSTZATCA-Code-Signing`, `PREZATCA-Code-Signing`, `ZATCA-Code-Signing`) |

The `issues` flags are fixed by the certificate. To issue another kind later, make and onboard another EGS.

To inspect a CSR yourself, see `Csr.make` in [Advanced](advanced.md).

## 🔁 Resume after a failure

`onboard` is resumable. If step 2 fails (an outage, a rejected sample), call it again:

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"

export const retry = Effect.gen(function* () {
  const egs = yield* Egs.load("riyadh-pos-1")
  // The compliance CSID is kept, so this OTP is not consumed again.
  yield* egs.onboard({ otp: "123345" })
})

export const startOver = Effect.gen(function* () {
  const egs = yield* Egs.load("riyadh-pos-1")
  // Discard the saved compliance CSID and begin again with a fresh OTP.
  yield* egs.onboard({ otp: "654321", restart: true })
})
```

A sample ZATCA says it already holds (HTTP 406, "Submitted before") counts as done.

If a sample is rejected, you get `InvoiceRejected` with the rule codes in `errors`. See [Errors](errors.md).

## 🔎 Check status

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"

export const check = Effect.gen(function* () {
  const egs = yield* Egs.load("riyadh-pos-1")
  const status = yield* egs.status
  // { id, env, stage, certificate?: { serial, expiresAt }, chain: { icv, hash }, warnings }
  for (const warning of status.warnings) console.warn(warning)
})
```

`warnings` is empty when all is well. It tells you when the certificate expires within 30 days or has expired.

## ♻️ Renewal

Renew before the production certificate expires, with a fresh OTP:

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"

export const renew = Effect.gen(function* () {
  const egs = yield* Egs.load("riyadh-pos-1")
  const status = yield* egs.renew({ otp: "654321", rotateKey: false })
  console.log(status.certificate?.expiresAt)
})
```

| Option | Meaning |
|---|---|
| `otp` | A fresh OTP from the portal |
| `rotateKey` | `true` generates a new key pair for the new certificate. Default: keep the key |

Nothing is saved unless ZATCA accepts the renewal. The chain (ICV, PIH) carries on unchanged.

After the certificate expires, `egs.sign` fails with `EgsNotReady` and the `fix` says to renew.

## 🧯 Common failures

| Error | Cause | Fix |
|---|---|---|
| `Unauthorized` | Wrong, used or expired OTP | Get a fresh OTP, call `onboard({ otp, restart: true })` |
| `InvoiceRejected` | A compliance sample failed a rule | Read `errors[].code` and `fix` |
| `FatooraUnavailable` | ZATCA down or timed out | Call `onboard` again later |
| `EgsNotReady` | EGS belongs to another environment | Use the matching `ZatcaEnv` layer |
| `InvalidInput` from `Egs.make` | Bad VAT number, empty id, duplicate id | Read `issues`; use `Egs.load` for an existing id |

Next: [Invoices](invoices.md), [Submitting](submitting.md), [Errors](errors.md)
