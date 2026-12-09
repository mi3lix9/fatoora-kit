---
name: fatoora-kit-adapters
description: >-
  Plug storage, keys, queueing and HTTP into `fatoora-kit` (ZATCA / FATOORA e-invoicing SDK) for
  production. Covers persisting EGS records and the ICV/PIH chain in a database (EgsStore.layerSql
  for Postgres/MySQL/SQLite, layerFile, or your own EgsStore whose `advance` serializes per EGS
  id), proving it with the conformance test, signing with a KMS/HSM (custom Signer, KeyRef Ref),
  the Outbox for simplified invoices when ZATCA is down (24 h BR-KSA-98), a custom HttpClient
  (proxy, tracing, `redirect: "manual"`), and wiring everything through Zatca.make or
  `Zatca.create` options in the Promise API. Use when productionizing fatoora-kit, choosing a
  store, multi-instance signing, duplicate ICV, key custody, or retries/outbox.
---

# fatoora-kit adapters

Everything pluggable is a Layer (Effect) or an option of `Zatca.create` (Promise). Defaults are for demos: **memory store, key PEM inside the record, no outbox, no persistence**. Before production replace at least the store.

Related: `fatoora-kit` (usage), `fatoora-kit-troubleshooting` (errors).

## What to plug

| Need | Effect (`fatoora-kit`) | Promise (`Zatca.create`) |
|---|---|---|
| EGS records + chain | `EgsStore.layerSql / layerFile / layerMemory` or your `EgsStore` | `store: "memory" \| { path, encryptionKey? } \| CallbackStore` |
| Key custody (KMS/HSM) | `Signer.make({ generate, publicKey, sign })` | `signer: { generate, publicKey, sign }` (ids as strings) |
| Offline queue | `Outbox.layerSql / layerFile / layerMemory / make(backend)` | `outbox: { path } \| true` |
| HTTP (proxy, headers) | `Zatca.make({ http })` | `fetch: typeof fetch` |
| Whole fake | `Zatca.make({ fatoora })` / `ZatcaTest.layer` | `fatoora` / `layer` |

## Wire it (Effect)

```ts
import { Effect, Layer, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { EgsStore, Outbox, Zatca, ZatcaEnv } from "fatoora-kit"

const Db = Layer.effectDiscard(Effect.andThen(EgsStore.createTable(), Outbox.createTable())).pipe(
  Layer.provideMerge(PgClient.layer({ url: Redacted.make(process.env.DATABASE_URL ?? "") }))
)

export const ZatcaLive = Zatca.make({
  store: EgsStore.layerSql({ encryptionKey: Redacted.make(process.env.ZATCA_STORE_KEY ?? "") }),
  outbox: Outbox.layerSql()
  // signer: KmsSigner(kms),  http: myHttp,  fatoora: ...
}).pipe(Layer.provide(ZatcaEnv.Production), Layer.provide(Db))
// program.pipe(Effect.provide(ZatcaLive))
```

- `Zatca.make` requires `ZatcaEnv` plus whatever your layers need (here `SqlClient`): the compiler tells you what is missing.
- `createTable()` is idempotent; alternatives are `EgsStore.migrations` / `Outbox.migrations` (Effect `Migrator`, use a distinct migrations table for each) and `makeMigrations(table)` for custom names.
- `encryptionKey`: 32 bytes as 64 hex chars or base64 (`yield* EgsStore.generateEncryptionKey` makes one). It encrypts the private key and CSID secrets in the row. Keep it outside the database.
- `layerSql` supports Postgres, MySQL, SQLite, SQL Server. It refuses Cloudflare D1 and other dialects (no interactive transactions): write a custom store there.
- File store: `EgsStore.layerFile({ dir, encryptionKey? }).pipe(Layer.provide(NodeFileSystem.layer))` with `NodeFileSystem` from `@effect/platform-node` (one JSON file per EGS, cross-process lock files). Single host only.

## Wire it (Promise)

```ts
import { Zatca } from "fatoora-kit/promise"

await using zatca = await Zatca.create({
  env: "production",
  store: { path: "/var/lib/zatca/egs", encryptionKey: process.env.ZATCA_STORE_KEY! }, // or a CallbackStore (database)
  outbox: { path: "/var/lib/zatca/outbox" } // durable; `outbox: true` is memory and is refused with a persistent store
})
```

File options need the optional peer `@effect/platform-node`. Database: pass a `CallbackStore` ([references/custom-store.md](references/custom-store.md)).

## EgsStore contract (your own store)

Interface: `get(id) -> Option<Record>`, `save(record)`, `list({ vatNumber?, env? })`, `remove(id)`, `advance(id, f)`.

1. **`advance` serializes per EGS id.** Read the head, run `f(head)`, store the head `f` returns, all under a row lock / transaction / mutex. Two concurrent signs must never see the same head (duplicate ICV breaks the chain). `FOR UPDATE` in Postgres/MySQL; `BEGIN IMMEDIATE` in SQLite. An in-process mutex is enough only for a single process.
2. If `f` fails, the head is unchanged (roll back). Pass `f`'s error through untouched.
3. `advance` on an unknown id fails `EgsNotFound`.
4. **Optimistic lock.** `save` rejects a record whose `version` differs from the stored one (`EgsStoreError`) and stores `version + 1`. A new id is inserted as `version + 1` too.
5. **`advance` also stores `version + 1`**, otherwise a `save` of a record read before it rolls the chain back.
6. Secrets (`key.privateKeyPem`, CSID `secret`) round-trip unchanged; encrypt them at rest.
7. `list` filters by `vatNumber` and `env` (both together intersect); `remove` of an unknown id is a no-op.

Never mutate `record.chain` from `save` callers: only `advance` moves the chain.

## Prove it: conformance

```ts
import { it } from "@effect/vitest"
import { EgsStore } from "fatoora-kit"

it.effect("my store conforms", () => EgsStore.conformance(MyStoreLayer)) // fails with ConformanceError { step, message }
```

Promise: `import { conformance } from "fatoora-kit/promise"; await conformance(myCallbackStore)`. It checks get/save/list/remove, stale-version rejection, `version` bump on `advance`, secret round trip, and 50 concurrent `advance` calls yielding 50 consecutive ICVs. It touches only ids it generates and removes them. Run it in CI against the real database engine, not a mock.

## Custom Signer (KMS / HSM)

`Signer` = `{ generate(egsId) -> { key: KeyRef, publicKey }, publicKey(key), sign(key, message) }`. Store `{ _tag: "Ref", ref: "<key id>" }` as the `KeyRef`; the record then holds no PEM and the private key never leaves the vault.

- Curve is **secp256k1** (not P-256): the KMS key spec must be secp256k1 (AWS KMS: `ECC_SECG_P256K1`).
- `publicKey` is the **uncompressed SEC1 point, 65 bytes** (`0x04 || X || Y`); strip the SPKI wrapper KMS returns.
- `sign(key, message)` receives the raw message: ECDSA with SHA-256 over it (KMS: message type RAW, algorithm `ECDSA_SHA_256`), return the **DER** signature.
- Wire with `Zatca.make({ signer: Signer.make(impl) })`. Failures must be `CryptoError`.

Full Effect and Promise examples: [references/signer-kms.md](references/signer-kms.md).

## Outbox (simplified invoices when ZATCA is down)

With an `Outbox` layer, `egs.submit(signed)` on `FatooraUnavailable` stores the invoice and returns `{ status: "QUEUED" }`. The invoice is already signed and may be handed to the customer; it must be reported within 24 h (BR-KSA-98). Standard invoices are never queued (clearance must precede delivery).

```ts
import { Effect, Schedule } from "effect"
import { Egs, Outbox } from "fatoora-kit"

const drain = Effect.gen(function*() {
  const outbox = yield* Outbox
  return yield* outbox.drain({ submit: (signed) => Effect.flatMap(Egs.load(signed.egsId), (egs) => egs.report(signed)) })
}) // DrainResult { submitted, failed, rejected, remaining, stoppedEarly }

export const worker = drain.pipe(Effect.repeat(Schedule.spaced("5 minutes"))) // run ONE drainer per outbox
```

- Oldest first; an item leaves only after `submit` succeeds (200/202/208/409). A crash after submit re-submits it: ZATCA answers 409, harmless.
- `FatooraUnavailable` is retried (`retry: { times: 3 }` default, exponential) and ends the drain early if it persists.
- `InvoiceRejected` marks the item `rejected`: kept for a human, skipped later unless `retryRejected: true`. Re-issue the invoice.
- Other failures (`Unauthorized`) keep it pending. Items older than `warnAfter` (20 h) log a warning.
- `enqueue` is idempotent on the invoice UUID. Inspect with `outbox.pending()`.
- Promise: `await zatca.outbox.pending()` / `await zatca.outbox.drain()`.
- Own backend: `Layer.succeed(Outbox, Outbox.make({ insert, all, update, remove }))` ([references/custom-store.md](references/custom-store.md)).

## Custom HttpClient

The default client is fetch with **`redirect: "manual"`**. FATOORA answers a standard invoice with a 303 when clearance is switched off, and the SDK needs to see it to fall back to reporting. A client that follows redirects hides it, and a clearance answer reached that way fails `UnexpectedResponse` instead of being guessed. So: build on `Zatca.defaultHttp`, never wrap it in `HttpClient.followRedirects`.

```ts
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { Fatoora, Zatca } from "fatoora-kit"

const http = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) => HttpClient.mapRequest(client, HttpClientRequest.setHeader("x-correlation-id", "abc")))
).pipe(Layer.provide(Zatca.defaultHttp))

const ZatcaLive = Zatca.make({
  http,
  fatoora: Fatoora.layerWith({ timeout: "20 seconds", retry: { times: 2 } }) // gets `http` from Zatca.make
})
```

- `Fatoora.layerWith({ timeout?, retry? })`: default 30 s, no retry. Retry covers invoice endpoints only (a repeated hash is answered 208/409) and never CSID calls (single-use OTP).
- Proxy by URL: `ZatcaEnv.make({ name: "production", baseUrl })`. Promise: `baseUrl` and `fetch` options; a custom `fetch(url, init)` must forward `init` (it carries `redirect: "manual"`).
- Behind a corporate proxy that returns its own 404/5xx, the SDK reports `FatooraUnavailable` (retryable): check the URL when it never clears.

## References

- [references/custom-store.md](references/custom-store.md): custom `EgsStore` (Effect, SQL) and `CallbackStore` (Promise), `Outbox` backend.
- [references/signer-kms.md](references/signer-kms.md): KMS/HSM `Signer` (Effect) and `signer` callbacks (Promise).
