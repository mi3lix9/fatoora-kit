# Testing

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"
import { ZatcaTest } from "fatoora-kit/testing"

declare const seller: Invoice.Seller

const program = Effect.gen(function* () {
  const egs = yield* Egs.make({
    id: "egs-1",
    seller,
    device: { solution: "Acme POS", model: "X1", serial: "0001" },
    branch: { name: "Main", industry: "Retail" },
    issues: ["simplified"]
  })
  yield* egs.onboard({ otp: "123345" }) // ZatcaTest accepts any OTP
  const signed = yield* egs.sign(yield* Invoice.simplified({ number: "INV-1", lines: [{ name: "Latte", quantity: 1, unitPrice: "14.00" }] }))
  return yield* egs.submit(signed).pipe(Effect.flip) // the first report is scripted to be rejected
})

export const run = Effect.runPromise(
  program.pipe(Effect.provide(ZatcaTest.layer({ fatoora: ["rejected:BR-KSA-17"] })))
)
```

`ZatcaTest.layer()` is a whole fake ZATCA. No network, no credentials, no `ZatcaEnv` to provide.

| It provides | Detail |
|---|---|
| `EgsStore` | In memory (or your own `store`) |
| `Signer` | Local, with keys derived from the seed and the EGS id: key, CSR, certificate and signatures repeat on every run |
| `Fatoora` | Behaves like the sandbox: real X.509 certificates from an in-memory test CA, the six compliance checks, duplicate detection (208/409) |
| `ZatcaEnv` | `sandbox` unless you set `env` |
| `Clock` | Frozen at `2026-12-09T09:00:00Z` until you move it |
| `Random` | Seeded, so UUIDs and the XML are byte-identical on every run |
| `ZatcaTest.Control` | Read the calls, move time, script more outcomes |
| `Outbox` | In memory, with `outbox: true` |

Every `Effect.provide(ZatcaTest.layer())` starts from a clean store, an empty call log and the start time.

## 🎬 Scripted outcomes

`fatoora` is a list of outcomes consumed in order by `report` and `clear` calls. Once it is used up, the fake succeeds.

| Outcome | The call |
|---|---|
| `"reported"` | Succeeds as reported (200) |
| `"cleared"` | Succeeds as cleared (200, with `clearedXml`) |
| `"already-submitted"` | Succeeds as a duplicate (208/409): `ALREADY_SUBMITTED` |
| `` `warning:${code}` `` | Succeeds with a warning (202), e.g. `"warning:BR-KSA-98"` |
| `` `rejected:${code}` `` | Fails with `InvoiceRejected` and that rule code, e.g. `"rejected:BR-KSA-17"` |
| `"unavailable"` | Fails with `FatooraUnavailable` (retryable) |
| `"unauthorized"` | Fails with `Unauthorized` |

| Option | Default | Notes |
|---|---|---|
| `fatoora` | `[]` | Outcomes for `report` and `clear` |
| `compliance` | `[]` | Outcomes for the compliance checks during `onboard` |
| `otp` | any | Only this OTP is accepted. A wrong one is `Unauthorized` |
| `env` | `"sandbox"` | The environment `ZatcaEnv` reports |
| `now` | `2026-12-09T09:00:00Z` | Frozen clock start: ISO string, epoch millis or `Date` |
| `seed` | fixed | Seed for UUIDs and keys |
| `store` | memory | Another `EgsStore` layer. It must not need other services |
| `outbox` | `false` | Provide an in-memory `Outbox` |
| `certificateValidityDays` | 1825 | Validity of issued certificates |

## 🔍 Assert what was sent

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"
import { ZatcaTest } from "fatoora-kit/testing"

declare const egs: Egs.Handle
declare const signed: Invoice.Signed

export const nothingSent = Effect.gen(function* () {
  const control = yield* ZatcaTest.Control
  yield* egs.submit(signed).pipe(Effect.ignore)
  const calls = yield* control.calls // [{ endpoint, uuid?, invoiceHash?, result }]
  const sent = calls.filter((call) => call.endpoint === "report" || call.endpoint === "clear")
  console.log(sent.length) // 0 when ValidationFailed stopped it
})
```

`Call.endpoint` is one of `complianceCsid`, `complianceInvoice`, `productionCsid`, `renewProductionCsid`, `report`, `clear`. `Call.result` is `ok`, `duplicate` or the error tag.

| `Control` member | Does |
|---|---|
| `calls` | Every call the fake received, oldest first |
| `script(outcomes)` | Append outcomes for `report` and `clear` |
| `scriptCompliance(outcomes)` | Append outcomes for compliance checks |
| `setTime(time)` | Move the clock to a time |
| `advance(duration)` | Move the clock forward, e.g. `"31 days"` |

Time travel is how you test certificate expiry:

```ts
import { Effect } from "effect"
import { ZatcaTest } from "fatoora-kit/testing"

declare const egs: import("fatoora-kit").Egs.Handle

export const expiry = Effect.gen(function* () {
  const control = yield* ZatcaTest.Control
  yield* control.advance("1900 days") // past the 5 year certificate
  const status = yield* egs.status
  console.log(status.warnings) // "The certificate expired on ..."
})
```

## 📥 Test the Outbox

```ts
import { Effect } from "effect"
import { Egs, Invoice, Outbox } from "fatoora-kit"
import { ZatcaTest } from "fatoora-kit/testing"

declare const egs: Egs.Handle
declare const signed: Invoice.Signed

export const queued = Effect.gen(function* () {
  const first = yield* egs.submit(signed) // scripted "unavailable": queued
  const outbox = yield* Outbox
  console.log(first.status, (yield* outbox.pending()).length) // "QUEUED" 1
  const result = yield* outbox.drain({ submit: (item) => egs.report(item) }) // the script is used up: succeeds
  console.log(result.submitted) // 1
}).pipe(Effect.provide(ZatcaTest.layer({ outbox: true, fatoora: ["unavailable"] })))
```

## 🤝 With Promises

```ts
import { Zatca } from "fatoora-kit/promise"
import { ZatcaTest } from "fatoora-kit/testing"

// A whole fake, including the store and signer. `Outbox` is optional: pass `outbox: true` to queue on "unavailable".
// Without it `zatca.outbox.pending()` and `drain()` reject, as with `Zatca.create` without `outbox`.
await using zatca = await Zatca.create({ env: "sandbox", layer: ZatcaTest.layer({ outbox: true, fatoora: ["unavailable"] }) })

// Or only the fake FATOORA, with your own store and signer:
await using other = await Zatca.create({ env: "sandbox", fatoora: ZatcaTest.fatoora({ fatoora: ["rejected:BR-KSA-17"] }) })
```

`ZatcaTest.fatoora(options)` is the fake `Fatoora` alone as a layer (options: `fatoora`, `compliance`, `otp`, `certificateValidityDays`). It uses the program's clock. In Effect, `Zatca.make({ fatoora: ZatcaTest.fatoora() })` does the same.

## ✅ Test your own store

`conformance` runs the shared suite against your `EgsStore` layer. See [Storage](08-storage.md#-prove-your-store-with-the-conformance-test).

```ts
import { conformance } from "fatoora-kit/testing"
import { Layer } from "effect"
import type { EgsStore } from "fatoora-kit"

declare const MyStoreLayer: Layer.Layer<EgsStore>

export const prove = conformance(MyStoreLayer) // the same as EgsStore.conformance
```

Next: [Errors](11-errors.md), [Storage](08-storage.md), [Promise API](09-promise-api.md)
