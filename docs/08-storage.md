# Storage and adapters

```ts
import { NodeFileSystem } from "@effect/platform-node"
import { Effect, Layer, Redacted } from "effect"
import { EgsStore, Zatca, ZatcaEnv } from "fatoora-kit"

const layer = Zatca.make({
  store: EgsStore.layerFile({ dir: "./.zatca", encryptionKey: Redacted.make(process.env.ZATCA_STORE_KEY ?? "") }).pipe(
    Layer.provide(NodeFileSystem.layer)
  )
})

export const run = <A, E>(program: Effect.Effect<A, E, Zatca.Services>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer), Effect.provide(ZatcaEnv.Production)))
```

`Zatca.make({ store, signer, outbox, fatoora, http })` swaps any service. Whatever you leave out is the default.

| Service | Default | Swap in |
|---|---|---|
| `EgsStore` | `layerMemory` | `layerFile`, `layerSql`, your own |
| `Signer` | `layerLocal` | `Signer.make(kms)` |
| `Fatoora` | `Fatoora.layer` over `Zatca.defaultHttp` | `Fatoora.layerWith`, `Fatoora.make`, `ZatcaTest.fatoora()` |
| `Outbox` | none | `Outbox.layerFile`, `layerSql`, `layerMemory`, `make` |
| `HttpClient` | fetch, `redirect: "manual"` | `http` option |

The result still needs `ZatcaEnv`, plus whatever your adapters need (`FileSystem`, `SqlClient`).

## 🗄️ EgsStore

The store holds each EGS `Record`: identity, key, CSIDs and the ICV/PIH chain head.

| Layer | Storage | Notes |
|---|---|---|
| `EgsStore.layerMemory` | Memory | Tests and demos. Lost on restart |
| `EgsStore.layerFile({ dir, encryptionKey?, lockTimeout?, lockStaleAfter? })` | One JSON file per EGS | Needs `FileSystem`. Atomic writes, lock files across processes, owner-only permissions |
| `EgsStore.layerSql({ table?, encryptionKey? })` | One SQL row per EGS | Needs `SqlClient` |

### File

| Option | Default | Notes |
|---|---|---|
| `dir` | | Created if missing |
| `encryptionKey` | none | `Redacted<string>`: 32 bytes as 64 hex characters or base64. Encrypts private keys and CSID secrets with AES-256-GCM |
| `lockTimeout` | 10 seconds | How long to wait for another process's lock |
| `lockStaleAfter` | 60 seconds | A lock not refreshed for this long is taken over |

```ts
import { Effect } from "effect"
import { EgsStore } from "fatoora-kit"

export const newKey = Effect.gen(function* () {
  const key = yield* EgsStore.generateEncryptionKey // Redacted<string>. Keep it in your secret manager
  return key
})
```

Lose the key and you lose the stored secrets. Back it up.

### SQL

Dialects: Postgres, MySQL, SQLite and SQL Server (SQL Server untested). ClickHouse and Cloudflare D1 are refused when the layer is built, with `EgsStoreError`: use a custom store there.

```ts
import { PgClient } from "@effect/sql-pg"
import { Effect, Layer, Redacted } from "effect"
import { EgsStore, Outbox, Zatca } from "fatoora-kit"

const pg = PgClient.layer({ url: Redacted.make(process.env.DATABASE_URL ?? "") })

// Create the tables once (or run EgsStore.migrations / Outbox.migrations with a Migrator).
const tables = Layer.effectDiscard(Effect.andThen(EgsStore.createTable(), Outbox.createTable())).pipe(Layer.provideMerge(pg))

export const layer = Zatca.make({
  store: EgsStore.layerSql({ table: "zatca_egs" }).pipe(Layer.provide(tables)),
  outbox: Outbox.layerSql({ table: "zatca_outbox" }).pipe(Layer.provide(tables))
})
```

| Helper | Does |
|---|---|
| `EgsStore.createTable(table?)` | `CREATE TABLE IF NOT EXISTS` (default `zatca_egs`). Postgres, MySQL, SQLite |
| `EgsStore.migrations` | Migration loader, id `0001` |
| `EgsStore.makeMigrations(table)` | Same, custom table |
| `Outbox.createTable`, `Outbox.migrations` (`0002`), `Outbox.makeMigrations` | The outbox table |

Table names: letters, digits and underscores. If you use a `Migrator`, give each loader its own migrations table so ids do not clash.

Concurrency: `advance` and `save` run in a transaction. Postgres and MySQL lock the row (`SELECT ... FOR UPDATE`), SQLite uses `BEGIN IMMEDIATE`. A second signature waits for the first, so two app instances never issue the same ICV.

## ✍️ Writing a custom store

An `EgsStore` has five methods:

| Method | Contract |
|---|---|
| `get(id)` | The record or none |
| `save(record)` | Insert or replace. **Reject a stale `version`**, store `version + 1` |
| `list(filter?)` | Records, filtered by `vatNumber` and `env` |
| `remove(id)` | Delete. An unknown id is not an error |
| `advance(id, f)` | Under a lock: read the head, run `f(head)`, store the head it returns **and `version + 1`**, return its `value`. If `f` fails, the head is unchanged. Concurrent calls for one id are serialized |

`advance` must bump `version`. Otherwise a renewal that read the record before a signature could write the old chain back, and the next invoice would reuse an ICV.

In plain async functions (Promise API, or wrap them for Effect with `fatoora-kit/promise`):

```ts
import { conformance } from "fatoora-kit/promise"
import type { CallbackStore, RecordJson } from "fatoora-kit/promise"

const rows = new Map<string, RecordJson>()
const queue = new Map<string, Promise<unknown>>()

export const store: CallbackStore = {
  get: async (id) => rows.get(id) ?? null,
  save: async (record) => {
    const current = rows.get(record.id)
    if (current !== undefined && current.version !== record.version) throw new Error(`stale version for ${record.id}`)
    rows.set(record.id, { ...record, version: record.version + 1 })
  },
  list: async (filter) =>
    [...rows.values()].filter(
      (row) =>
        (filter?.vatNumber === undefined || row.seller.vatNumber === filter.vatNumber) &&
        (filter?.env === undefined || row.env === filter.env)
    ),
  remove: async (id) => {
    rows.delete(id)
  },
  advance: (id, sign) => {
    // One at a time per id. With SQL: a transaction and SELECT ... FOR UPDATE.
    const run = (queue.get(id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const current = rows.get(id)
      if (current === undefined) throw new Error(`no EGS ${id}`)
      const { value, head } = await sign(current.chain)
      rows.set(id, { ...current, chain: head, version: current.version + 1 })
      return value
    })
    queue.set(id, run)
    return run as never
  }
}

await conformance(store)
```

`RecordJson` holds secrets as plain strings (`key.privateKeyPem`, `compliance.secret`, `production.secret`). Encrypt them in your storage, or keep keys in a KMS with `key: { _tag: "Ref", ref }`.

In Effect, implement `EgsStore.Interface` and use `Layer.succeed(EgsStore, EgsStore.of({ get, save, list, remove, advance }))`. The interface uses `Option` for `get` and fails with `EgsStoreError` (and `EgsNotFound` from `advance`).

## ✅ Prove your store with the conformance test

```ts
import { Effect, Layer } from "effect"
import { EgsStore } from "fatoora-kit"

declare const MyStoreLayer: Layer.Layer<EgsStore>

// In a test runner, or at startup against a scratch database.
export const prove = EgsStore.conformance(MyStoreLayer)
export const run = Effect.runPromise(prove)
```

The suite checks:

- get, save, list, remove
- a stale `version` is rejected
- `advance` on a missing id fails, and a failing `f` leaves the head unchanged
- `advance` invalidates a record read before it
- secrets survive a round trip
- 50 concurrent `advance` calls give 50 distinct, consecutive ICVs

It only touches records whose ids it generates, and removes them. It fails with `ConformanceError` (`step` names what broke). The Promise version rejects with `ZatcaError` whose `_tag` is `ConformanceError` and message `"<step>: <what is wrong>"`.

`conformance` is also exported from `fatoora-kit/testing`.

## 🔏 Signer: local keys vs KMS/HSM

| Layer | Where the key lives |
|---|---|
| `Signer.layerLocal` | A PEM in the EGS record (`KeyRef` `Local`). Signs in-process |
| `Signer.make(implementation)` | In your vault (`KeyRef` `Ref`). The private key never leaves it |
| `Signer.layerSandbox(sdkKeyPem)` | Sandbox only: every EGS gets the ZATCA SDK's sample key, the only one that matches the certificate the sandbox issues ([Environments](14-environments.md#-sandbox-quirks)) |

A `Signer` has three methods:

| Method | Does |
|---|---|
| `generate(egsId)` | Create a secp256k1 key. Return `{ key: KeyRef, publicKey }` (65-byte uncompressed point) |
| `publicKey(key)` | Public key of an existing key |
| `sign(key, message)` | ECDSA over the **SHA-256 of `message`**. Return the DER signature |

```ts
import { Effect } from "effect"
import { CryptoError, Signer, Zatca } from "fatoora-kit"

declare const kms: {
  createKey(label: string): Promise<{ id: string; publicKey: Uint8Array }>
  getPublicKey(id: string): Promise<Uint8Array>
  signDigest(id: string, message: Uint8Array): Promise<Uint8Array>
}

const fail = (what: string) => (cause: unknown) => new CryptoError({ message: `${what} failed`, cause })

const kmsSigner = Signer.make({
  generate: (egsId) =>
    Effect.tryPromise({
      try: async () => {
        const key = await kms.createKey(egsId)
        return { key: { _tag: "Ref" as const, ref: key.id }, publicKey: key.publicKey }
      },
      catch: fail("kms.createKey")
    }),
  publicKey: (key) =>
    key._tag === "Ref"
      ? Effect.tryPromise({ try: () => kms.getPublicKey(key.ref), catch: fail("kms.getPublicKey") })
      : Effect.fail(new CryptoError({ message: "expected a KMS key reference" })),
  sign: (key, message) =>
    key._tag === "Ref"
      ? Effect.tryPromise({ try: () => kms.signDigest(key.ref, message), catch: fail("kms.sign") })
      : Effect.fail(new CryptoError({ message: "expected a KMS key reference" }))
})

export const layer = Zatca.make({ signer: kmsSigner })
```

Your KMS must support secp256k1 (ECDSA_SHA_256) and return DER. The key never reaches the store: the record holds only `{ _tag: "Ref", ref }`. In the Promise API pass `signer: { generate, publicKey, sign }` (see [Promise API](09-promise-api.md#-kmshsm-signer)).

## 🌐 Swap the HttpClient and the Fatoora layer

The default `HttpClient` is `fetch` with `redirect: "manual"`. FATOORA answers a clearance call with a 303 when clearance is off, and the library needs to see it for the [fallback](05-submitting.md#-clearance-off-fallback).

Wrap `fetch` (logging, proxy, tracing):

```ts
import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Zatca } from "fatoora-kit"

const loggingFetch: typeof globalThis.fetch = (input, init) => {
  console.log(init?.method, String(input))
  return fetch(input, init)
}

export const layer = Zatca.make({
  http: Layer.provide(Zatca.defaultHttp, Layer.succeed(FetchHttpClient.Fetch, loggingFetch))
})
```

Rules for a custom `http`:

- keep `redirect: "manual"`
- do not wrap it in `HttpClient.followRedirects`
- otherwise a clearance call that met a followed redirect fails with `UnexpectedResponse`

Replace the `Fatoora` service itself:

```ts
import { Effect, Layer } from "effect"
import { Fatoora, Zatca } from "fatoora-kit"

// Options: timeout, and retry for the invoice endpoints.
const tuned = Fatoora.layerWith({ timeout: "15 seconds", retry: { times: 2 } })

// A whole replacement: a recorder, a proxy, a fake.
declare const implementation: Fatoora.Interface
const custom = Fatoora.make(implementation)

export const layers = [Zatca.make({ fatoora: tuned }), Zatca.make({ fatoora: custom })]
export const unused = Effect.void
```

`Fatoora.Interface` has one method per endpoint: `complianceCsid`, `complianceInvoice`, `productionCsid`, `renewProductionCsid`, `report`, `clear`. `Zatca.make` provides its `http` (default `Zatca.defaultHttp`) to the `fatoora` layer you give it, so `Fatoora.layerWith(...)` works as is; a layer that needs no `HttpClient` is unaffected.

Promise API: `Zatca.create({ fetch })` swaps the `fetch`, `Zatca.create({ fatoora })` takes a layer such as `ZatcaTest.fatoora()`.

Next: [Promise API](09-promise-api.md), [Testing](10-testing.md), [Advanced](12-advanced.md)
