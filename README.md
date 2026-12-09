<img src="assets/icon.svg" width="64" height="64" alt="">

# zatca-effect

ZATCA (Saudi e-invoicing / FATOORA, Phase 2) on [Effect](https://effect.website): invoices, XAdES signing, QR, PDF/A-3, onboarding, reporting and clearance. Pure JS, no Java or OpenSSL at runtime.

```ts
import { Effect } from "effect"
import { Egs, Invoice, Zatca, ZatcaEnv } from "zatca-effect"

const program = Effect.gen(function* () {
  const egs = yield* Egs.make({ id: "riyadh-pos-1", seller, device, branch, issues: ["simplified"] })
  yield* egs.onboard({ otp: "123345" })                       // CSR, compliance CSID, compliance checks, production CSID
  const invoice = yield* Invoice.simplified({ number: "INV-1001", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }] })
  const signed = yield* egs.sign(invoice)                     // ICV + PIH chain, XAdES, QR
  yield* egs.submit(signed)                                   // check locally, then report (simplified) or clear (standard)
  return signed.qr
})

program.pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.Sandbox))   // .Simulation, .Production
```

Forget `ZatcaEnv` and the program does not compile. `ZatcaEnv` is read when the layer is built: to use another environment provide another `Zatca` layer.

## Entry points

| Import | What |
|---|---|
| `zatca-effect` | `Egs`, `Invoice`, `Vat`, `Zatca`, `ZatcaEnv`, services (`EgsStore`, `Signer`, `Fatoora`, `Outbox`), all errors |
| `zatca-effect/promise` | the same API with Promises: `await using zatca = await Zatca.create({ env: "sandbox" })`; `conformance(store)` proves your own store |
| `zatca-effect/pdf` | `Pdf.make`, `Pdf.receipt`, `Pdf.extract`, `Pdf.verify` (PDF/A-3b with the XML embedded) |
| `zatca-effect/testing` | `ZatcaTest.layer({ fatoora: ["reported", "rejected:BR-KSA-17"] })`: a fake ZATCA, no network |
| `zatca-effect/advanced` | `Xml`, `Hash`, `Signature`, `Qr`, `Csr`, `Keys`, `Certificate`, local `Checks` |

## The EGS handle

`Egs.make` / `Egs.load(id)` / `Egs.list(filter?)` / `Egs.remove(id)` return a handle:

| Method | Does |
|---|---|
| `onboard({ otp })` | CSR, compliance CSID, an invoice + credit + debit note per declared kind, production CSID. Resumable; samples use a throwaway chain |
| `renew({ otp, rotateKey? })` | new production CSID |
| `status` | `{ id, env, stage, certificate, chain, warnings }` (warns 30 days before expiry) |
| `sign(info)` | seller from the EGS, `icv = head + 1`, `pih = head.hash`, atomic in `EgsStore.advance` |
| `check(signed)` | local checks: XSD, EN 16931 and KSA rules, QR, signature, PIH, with the SDK's issue codes; nothing is sent. QR and signature are verified on standard invoices too (the SDK skips them) |
| `report` / `clear` | the two endpoints, 208/409 are successes |
| `submit(signed)` | `check`, then report or clear; `ValidationFailed` sends nothing; queues in the `Outbox` on an outage |

## Swap what you need (layers)

`Zatca.make({ store, signer, outbox, fatoora, http })`:

| Service | Default | Swap in |
|---|---|---|
| `EgsStore` | `layerMemory` | `layerFile({ dir, encryptionKey })`, `layerSql()`, your own (prove it with `conformance`) |
| `Signer` | `layerLocal` | `Signer.make(kms)`: the key never leaves the vault |
| `Fatoora` | `Fatoora.layer` over `Zatca.defaultHttp` (fetch with `redirect: "manual"`, so a 303 "clearance off" reaches it) | `Fatoora.layerWith({ retry })`, `ZatcaTest.fatoora()`, your own client (keep `redirect: "manual"`; a followed redirect on clearance fails with `UnexpectedResponse`) |
| `Outbox` | none | `Outbox.layerFile({ dir })` (survives restarts), `Outbox.layerSql()`, `Outbox.layerMemory` (lost on restart) |

## Your own storage (Promise API)

`Zatca.create({ store })` takes five async callbacks (`get`, `save`, `list`, `remove`, `advance`). The contract:
`save` rejects a stale `version` and stores `version + 1`; **`advance` stores the new chain head together with `version + 1`**
(a renewal that read the record before a signature must not be able to write the old ICV/PIH chain back); concurrent `advance`
calls for one id are serialized. Prove it, in your test suite or at startup:

```ts
import { conformance } from "zatca-effect/promise"
await conformance(myStore)   // rejects with ZatcaError "ConformanceError": "<step>: <what is wrong>"
```

The Effect equivalent is `EgsStore.conformance(layer)`.

## Queued invoices survive restarts

A simplified invoice that could not be reported is already signed and with the customer, so the queue must be durable.
`Zatca.create({ outbox: { path: "./.zatca-outbox" } })` (Promise API) or `Outbox.layerFile({ dir })` keep one JSON file per
invoice; `outbox: true` / `Outbox.layerMemory` lose them on restart, so `outbox: true` combined with a persistent `store` fails at `Zatca.create`.

## Verification

`bunx vitest run` (unit, end-to-end on `ZatcaTest`, SDK goldens), `bun run typecheck`, `bun run build && bun run smoke`.
`bun scripts/oracle-e2e.ts` re-runs ten `egs.sign` invoices through the official Java SDK (Java 11) and records the output.
`ZATCA_LIVE=1 bunx vitest run test/live` tries the real developer-portal sandbox.

For coding agents: [docs/AGENTS.package.md](docs/AGENTS.package.md).
