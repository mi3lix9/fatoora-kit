/**
 * Runs the SQL store and outbox against a real Postgres (row locks:
 * `SELECT … FOR UPDATE`). Set `ZATCA_TEST_PG_URL`, for example
 *
 *   docker run -d --rm -p 55432:5432 -e POSTGRES_PASSWORD=pw postgres:16-alpine
 *   ZATCA_TEST_PG_URL=postgres://postgres:pw@localhost:55432/postgres bunx vitest run test/io/postgres.test.ts
 *
 * Skipped when the variable is not set.
 */
import { PgClient } from "@effect/sql-pg"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { SqlClient } from "effect/sql"
import * as Store from "../../src/EgsStore/index.js"
import * as Outbox from "../../src/Outbox.js"
import { signedInvoice } from "./signedFixture.js"

const url = process.env.ZATCA_TEST_PG_URL

describe.skipIf(url === undefined)("postgres", () => {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8)
  const egsTable = `zatca_egs_${suffix}`
  const outboxTable = `zatca_outbox_${suffix}`
  const pg = PgClient.layer({ url: Redacted.make(url ?? ""), maxConnections: 20 })
  const migrated = Layer.effectDiscard(Effect.andThen(Store.createTable(egsTable), Outbox.createTable(outboxTable))).pipe(
    Layer.provideMerge(pg)
  )

  it.live("EgsStore.conformance, 50 concurrent advances on separate connections", () =>
    Store.conformance(Store.layerSql({ table: egsTable }).pipe(Layer.provide(migrated))))

  it.live("EgsStore.conformance, encrypted", () =>
    Effect.flatMap(Store.generateEncryptionKey, (encryptionKey) =>
      Store.conformance(Store.layerSql({ table: egsTable, encryptionKey }).pipe(Layer.provide(migrated)))))

  it.live("Outbox on postgres keeps order and removes reported items", () =>
    Effect.gen(function*() {
      yield* Effect.gen(function*() {
        const outbox = yield* Outbox.Outbox
        for (const id of ["a", "b", "c"]) yield* outbox.enqueue(signedInvoice({ uuid: id }))
        const sent: Array<string> = []
        const result = yield* outbox.drain({ submit: (s) => Effect.sync(() => { sent.push(s.invoice.uuid) }) })
        assert.deepStrictEqual(sent, ["a", "b", "c"])
        assert.strictEqual(result.submitted, 3)
        assert.lengthOf(yield* outbox.pending(), 0)
      }).pipe(Effect.provide(Outbox.layerSql({ table: outboxTable }).pipe(Layer.provide(migrated))))
    }))

  it.live("cleanup", () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`DROP TABLE IF EXISTS ${sql(egsTable)}`
      yield* sql`DROP TABLE IF EXISTS ${sql(outboxTable)}`
    }).pipe(Effect.provide(pg)))
})
