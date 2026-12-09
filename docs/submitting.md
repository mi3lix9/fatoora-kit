# Submitting

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"

declare const signed: Invoice.Signed

export const send = Effect.gen(function* () {
  const egs = yield* Egs.load(signed.egsId)
  const result = yield* egs.submit(signed) // check, then report or clear
  if (result.status === "QUEUED") return result.reason // simplified only, needs an Outbox
  return result.status // REPORTED | CLEARED | ACCEPTED_WITH_WARNINGS | ALREADY_SUBMITTED
})
```

## 🔀 Report vs clear

| Method | Invoice kind | Endpoint | Does `check`? | Queues on outage? |
|---|---|---|---|---|
| `egs.submit(signed)` | Either | Picks by kind | Yes | Simplified, with an Outbox |
| `egs.report(signed)` | Simplified | `POST /invoices/reporting/single` | No | No |
| `egs.clear(signed)` | Standard | `POST /invoices/clearance/single` | No | No |

`report` and `clear` refuse the wrong kind with `InvalidInput` (`WRONG-ENDPOINT`) and refuse an invoice signed by another EGS (`EGS-MISMATCH`). Use `submit` unless you need to control each step.

| Flow | Order |
|---|---|
| Standard | Sign, **clear**, then give the buyer `submitted.clearedXml`. It is the legal invoice |
| Simplified | Sign, give it to the buyer, **report** within 24 hours |

## 📬 The `Submitted` result

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"

declare const standard: Invoice.Signed

export const clear = Effect.gen(function* () {
  const egs = yield* Egs.load(standard.egsId)
  const submitted = yield* egs.clear(standard)
  console.log(submitted.status, submitted.httpStatus)
  console.log(submitted.clearedXml) // the ZATCA-stamped XML
  console.log(submitted.clearedQr) // its QR
  for (const warning of submitted.warnings) console.log(warning.code, warning.message, warning.fix)
})
```

| Field | Meaning |
|---|---|
| `status` | `REPORTED`, `CLEARED`, `ACCEPTED_WITH_WARNINGS`, `ALREADY_SUBMITTED` |
| `httpStatus` | `200`, `202` (warnings), `208` or `409` (already submitted) |
| `warnings` | `Issue[]` from ZATCA. Empty when none |
| `clearedXml` | Clearance only: the stamped XML. Store it |
| `clearedQr` | Clearance only: the QR read from `clearedXml` |

`Queued` (only from `submit`):

| Field | Meaning |
|---|---|
| `status` | `"QUEUED"` |
| `reason` | Why FATOORA was not reached |
| `invoiceUuid`, `egsId` | Which invoice, which device |

## ⚠️ Warnings

A `202` is a success. The invoice is accepted and `status` is `ACCEPTED_WITH_WARNINGS`. Log `warnings` and fix the cause in the next invoices. Retrying does not change the answer.

## 🔁 Retries

`FatooraUnavailable` is the one retryable error: an outage, a timeout, 408, 429, 5xx, a network failure, and the gateway's intermittent 404 envelope (ZATCA says to resend the same XML unchanged). Everything else needs a change first.

Retrying an invoice call is safe: ZATCA answers a repeated hash with 208 or 409, which fatoora-kit returns as success. By default there is no automatic retry. Turn it on for the invoice endpoints:

```ts
import { Layer } from "effect"
import { Fatoora, Zatca } from "fatoora-kit"

export const layer = Zatca.make({
  fatoora: Layer.provide(
    Fatoora.layerWith({ timeout: "20 seconds", retry: { times: 3 } }), // exponential from 500 ms
    Zatca.defaultHttp
  )
})
```

| Option | Default | Notes |
|---|---|---|
| `timeout` | 30 seconds | Per attempt |
| `retry.times` | off | Retries after the first attempt |
| `retry.schedule` | Exponential from 500 ms | Any `Schedule` over `FatooraError` |

CSID calls are never retried: an OTP is single use.

## 📥 Outbox

A simplified invoice is signed and already with the customer when ZATCA is down. The Outbox keeps it until it is reported. Provide one and `egs.submit` queues on `FatooraUnavailable` instead of failing.

| Layer | Storage | Survives a restart |
|---|---|---|
| `Outbox.layerMemory` | Memory | No |
| `Outbox.layerFile({ dir })` | One JSON file per invoice. Needs `FileSystem` | Yes |
| `Outbox.layerSql({ table? })` | SQL table. Needs `SqlClient` | Yes |
| `Outbox.make(backend)` | Your own `insert`, `all`, `update`, `remove` | Yours |

```ts
import { NodeFileSystem } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { Egs, Outbox, Zatca, ZatcaEnv } from "fatoora-kit"

const layer = Zatca.make({
  outbox: Outbox.layerFile({ dir: "./.zatca-outbox" }).pipe(Layer.provide(NodeFileSystem.layer))
})

// Run from a schedule, one drainer per outbox.
export const drain = Effect.gen(function* () {
  const outbox = yield* Outbox
  const result = yield* outbox.drain({
    submit: (signed) => Effect.flatMap(Egs.load(signed.egsId), (egs) => egs.report(signed))
  })
  console.log(result) // { submitted, failed, rejected, remaining, stoppedEarly }
  const waiting = yield* outbox.pending()
  console.log(waiting.map((item) => [item.id, item.attempts, item.status, item.lastError]))
}).pipe(Effect.provide(layer), Effect.provide(ZatcaEnv.Production))
```

Semantics:

| Behavior | Detail |
|---|---|
| `enqueue` | Idempotent on the invoice UUID |
| Order | Oldest first |
| Removal | An item leaves only after `submit` succeeds (200, 202, 208, 409) |
| `FatooraUnavailable` | Retried per item (default 3 times, exponential from 1 s), then the drain stops early. Items stay |
| `InvoiceRejected` | Item is marked `rejected`, kept for a human and skipped later unless `retryRejected: true` |
| Other errors | Item stays `pending` with `attempts` and `lastError` updated |
| Age | A warning is logged for items older than `warnAfter` (default 20 h). Reporting is due within 24 h |

`drain` options: `submit` (required), `retry: { times, schedule? }`, `warnAfter`, `retryRejected`.

SQL setup:

```ts
import { Effect } from "effect"
import { EgsStore, Outbox } from "fatoora-kit"

export const createTables = Effect.all([EgsStore.createTable(), Outbox.createTable()])
// or run EgsStore.migrations / Outbox.migrations (ids 0001 and 0002) with a Migrator
```

The Promise API has `Zatca.create({ outbox: { path } })`, `zatca.outbox.pending()` and `zatca.outbox.drain()`. See [Promise API](promise-api.md#outbox).

## ♊ Duplicates

| Answer | Meaning | fatoora-kit |
|---|---|---|
| `208` (clearance) | Hash already cleared within 24 h | Success, `status: "ALREADY_SUBMITTED"` |
| `409` (reporting) | Hash already reported | Success, `status: "ALREADY_SUBMITTED"` |

So a crash between a successful call and your bookkeeping is harmless: submit the same `Signed` again. Never re-sign it: that would take a new ICV and break the chain.

An already-cleared invoice has no new `clearedXml`. Store it the first time.

## 🔌 Clearance-off fallback

When ZATCA switches clearance off, it answers the clearance call with a `303` (or a `400` saying clearance is deactivated). `egs.clear` then sends the same invoice to the reporting endpoint and returns that answer.

| You see | Because |
|---|---|
| `status: "REPORTED"` for a standard invoice | The fallback ran |
| No `clearedXml`, no `clearedQr` | ZATCA did not stamp it. Your signed XML is the document |
| `Pdf.make({ signed, submitted })` fails with `NotSigned` | A standard PDF needs `clearedXml` |

This needs the default HTTP client, which uses `fetch` with `redirect: "manual"` so the 303 reaches the library. If you swap the client, keep that setting. A clearance call that met a followed redirect fails with `UnexpectedResponse` (not retryable) and nothing is reported on a guess. See [Storage](storage.md#swap-the-httpclient-and-the-fatoora-layer).

## 🚧 Nothing is sent when the invoice is invalid

`submit` runs `check` first. With errors it fails with `ValidationFailed` before any HTTP call. See [Validation](validation.md).

Next: [Validation](validation.md), [Exports](exports.md), [Errors](errors.md)
