# Custom stores

Use `EgsStore.layerSql` / `layerFile` unless your schema or database cannot be served by them (D1, existing tables, another dialect). Contract and rules: `../SKILL.md`. Always finish with `EgsStore.conformance` (Effect) or `conformance` from `fatoora-kit/promise`.

## Effect: `EgsStore` on your own Postgres table

Table (any shape works; the SDK needs only these operations):

```sql
CREATE TABLE my_egs (id text PRIMARY KEY, vat_number text NOT NULL, env text NOT NULL, version integer NOT NULL, record jsonb NOT NULL);
```

```ts
import { Effect, Layer, Option, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { SqlError } from "effect/sql/SqlError"
import { Egs, EgsNotFound, EgsStore, EgsStoreError } from "fatoora-kit"

const json = Schema.toCodecJson(Egs.Record)
const encode = Schema.encodeSync(json)
const decode = Schema.decodeUnknownEffect(json)

interface Row { readonly record: unknown; readonly version: number }

const fail = (message: string) => (cause: unknown) => new EgsStoreError({ message, cause })

export const MyEgsStore = Layer.effect(
  EgsStore,
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const read = (id: string, lock: boolean) =>
      lock
        ? sql<Row>`SELECT record, version FROM my_egs WHERE id = ${id} FOR UPDATE`
        : sql<Row>`SELECT record, version FROM my_egs WHERE id = ${id}`
    const write = (record: Egs.Record) =>
      sql`INSERT INTO my_egs (id, vat_number, env, version, record)
          VALUES (${record.id}, ${record.seller.vatNumber}, ${record.env}, ${record.version}, ${JSON.stringify(encode(record))}::jsonb)
          ON CONFLICT (id) DO UPDATE SET vat_number = EXCLUDED.vat_number, env = EXCLUDED.env,
            version = EXCLUDED.version, record = EXCLUDED.record`
    const bump = (record: Egs.Record, chain?: Egs.ChainHead) =>
      new Egs.Record({ ...record, ...(chain === undefined ? {} : { chain }), version: record.version + 1 })

    return EgsStore.of({
      get: (id) =>
        read(id, false).pipe(
          Effect.mapError(fail(`could not read EGS "${id}"`)),
          Effect.flatMap((rows) =>
            rows[0] === undefined
              ? Effect.succeed(Option.none<Egs.Record>())
              : Effect.map(Effect.mapError(decode(rows[0].record), fail("stored record is invalid")), Option.some)
          )
        ),
      list: (filter) =>
        sql<Row>`SELECT record, version FROM my_egs
                 WHERE (${filter?.vatNumber ?? null}::text IS NULL OR vat_number = ${filter?.vatNumber ?? null})
                   AND (${filter?.env ?? null}::text IS NULL OR env = ${filter?.env ?? null})
                 ORDER BY id`.pipe(
          Effect.flatMap((rows) => Effect.forEach(rows, (row) => decode(row.record))),
          Effect.mapError(fail("could not list EGS records"))
        ),
      remove: (id) => sql`DELETE FROM my_egs WHERE id = ${id}`.pipe(Effect.asVoid, Effect.mapError(fail(`could not remove "${id}"`))),
      // Optimistic lock: the given version must be the stored one; store version + 1 (a new id counts as stored version 0 -> 1).
      save: (record) =>
        sql.withTransaction(
          Effect.gen(function*() {
            const rows = yield* read(record.id, true)
            if (rows[0] !== undefined && Number(rows[0].version) !== record.version) {
              return yield* new EgsStoreError({ message: `stale version for EGS "${record.id}": stored ${rows[0].version}, given ${record.version}` })
            }
            yield* write(bump(record))
          })
        ).pipe(Effect.mapError((e) => (e instanceof SqlError ? fail(`could not save "${record.id}"`)(e) : e))),
      // The lock: SELECT ... FOR UPDATE inside a transaction. If f fails, the transaction rolls back and the head stays.
      advance: <A, E, R>(
        id: string,
        f: (head: Egs.ChainHead) => Effect.Effect<{ readonly value: A; readonly head: Egs.ChainHead }, E, R>
      ) =>
        sql.withTransaction(
          Effect.gen(function*() {
            const rows = yield* read(id, true)
            if (rows[0] === undefined) return yield* new EgsNotFound({ id, message: `no EGS with id "${id}"` })
            const stored = yield* Effect.mapError(decode(rows[0].record), fail("stored record is invalid"))
            const { value, head } = yield* f(stored.chain)
            yield* write(bump(stored, head)) // also bumps version
            return value
          })
        ).pipe(
          Effect.mapError((e): E | EgsStoreError | EgsNotFound => (e instanceof SqlError ? fail(`could not advance "${id}"`)(e) : (e as E | EgsStoreError | EgsNotFound)))
        )
    })
  })
)
```

Notes: secrets are plain JSON here: encrypt the column or hold keys in a KMS (`Signer` with `Ref` keys). `Egs.Record.version` starts at 0 for a new record and the store must keep it consistent with the rules in `SKILL.md`.

## Promise: `CallbackStore`

Five async functions over plain JSON rows (`RecordJson`). Same rules. `advance(id, sign)` must lock, call `sign(head)`, store the returned `head` with `version + 1`, return `value`; throw to abort (the head stays).

```ts
import { Zatca, conformance } from "fatoora-kit/promise"
import type { CallbackStore, RecordJson } from "fatoora-kit/promise"

// Your driver. A `pg`-like client where tx() runs fn inside BEGIN/COMMIT on one connection.
interface Db {
  one<T>(text: string, values: ReadonlyArray<unknown>): Promise<T | undefined>
  many<T>(text: string, values: ReadonlyArray<unknown>): Promise<ReadonlyArray<T>>
  exec(text: string, values: ReadonlyArray<unknown>): Promise<void>
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>
}

export const pgStore = (db: Db): CallbackStore => {
  const upsert = (q: Db, r: RecordJson) =>
    q.exec(
      `INSERT INTO my_egs (id, vat_number, env, version, record) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET vat_number=$2, env=$3, version=$4, record=$5`,
      [r.id, r.seller.vatNumber, r.env, r.version, JSON.stringify(r)]
    )
  return {
    get: async (id) => (await db.one<{ record: RecordJson }>("SELECT record FROM my_egs WHERE id=$1", [id]))?.record ?? null,
    list: async (filter) =>
      (await db.many<{ record: RecordJson }>(
        "SELECT record FROM my_egs WHERE ($1::text IS NULL OR vat_number=$1) AND ($2::text IS NULL OR env=$2) ORDER BY id",
        [filter?.vatNumber ?? null, filter?.env ?? null]
      )).map((row) => row.record),
    remove: async (id) => db.exec("DELETE FROM my_egs WHERE id=$1", [id]),
    save: (record) =>
      db.tx(async (q) => {
        const stored = await q.one<{ version: number }>("SELECT version FROM my_egs WHERE id=$1 FOR UPDATE", [record.id])
        if (stored !== undefined && stored.version !== record.version) throw new Error(`stale version for ${record.id}`)
        await upsert(q, { ...record, version: record.version + 1 })
      }),
    advance: (id, sign) =>
      db.tx(async (q) => {
        const row = await q.one<{ record: RecordJson }>("SELECT record FROM my_egs WHERE id=$1 FOR UPDATE", [id])
        if (row === undefined) throw new Error(`no EGS with id ${id}`)
        const { value, head } = await sign(row.record.chain)
        await upsert(q, { ...row.record, chain: head, version: row.record.version + 1 })
        return value
      })
  }
}

// In CI, against a scratch database: await conformance(pgStore(db))
// In the app: await Zatca.create({ env: "production", store: pgStore(db) })
```

`RecordJson` secrets (`key.privateKeyPem`, `compliance.secret`, `production.secret`) are plain strings: encrypt them or use a KMS signer (`key: { _tag: "Ref", ref }`).

## Outbox on your own backend (Effect)

`Outbox.make(backend)` supplies the queue semantics (idempotent enqueue, oldest first, rejected handling, 24 h warnings); you supply four storage operations.

```ts
import { Effect, Layer, Ref } from "effect"
import { Outbox } from "fatoora-kit"

export const MyOutbox = Layer.effect(
  Outbox,
  Effect.gen(function*() {
    const items = yield* Ref.make<ReadonlyArray<Outbox.Item>>([]) // replace Ref with your table
    const backend: Outbox.Backend = {
      insert: (item) => Ref.update(items, (all) => (all.some((i) => i.id === item.id) ? all : [...all, item])), // no-op if the id exists
      all: Ref.get(items), // oldest first; an Effect, not a function
      update: (item) => Ref.update(items, (all) => all.map((i) => (i.id === item.id ? item : i))),
      remove: (id) => Ref.update(items, (all) => all.filter((i) => i.id !== id))
    }
    return Outbox.make(backend)
  })
)
```

Storage failures must be `OutboxError`. Items hold the whole `Signed` value (XML included): persist it durably, a queued invoice is already in the customer's hands.
