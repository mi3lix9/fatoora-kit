/**
 * SQL-backed outbox on `SqlClient` (Postgres, MySQL, SQLite, D1). One row per
 * invoice: the signed invoice as JSON text plus attempt bookkeeping. Create the
 * table with {@link migrations} or {@link createTable}.
 */
import { Effect, Layer, Schema } from "effect"
import { Migrator, SqlClient } from "effect/sql"
import type { SqlError } from "effect/sql/SqlError"
import { Signed } from "../Invoice/Model.js"
import { type Item, Outbox, OutboxError, make } from "./Core.js"

/** Options for {@link layerSql}. */
export interface SqlOptions {
  /** Table name. Default `zatca_outbox`. Letters, digits and underscores only. */
  readonly table?: string
}

const DEFAULT_TABLE = "zatca_outbox"
const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/

const checkTable = (table: string) =>
  TABLE_NAME.test(table)
    ? Effect.succeed(table)
    : Effect.fail(new OutboxError({ message: `invalid table name "${table}": use letters, digits and underscores only` }))

/** Create the outbox table if it does not exist. Portable DDL (Postgres, MySQL, SQLite). */
export const createTable = (table: string = DEFAULT_TABLE): Effect.Effect<void, SqlError | OutboxError, SqlClient.SqlClient> =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* checkTable(table)
    yield* sql`CREATE TABLE IF NOT EXISTS ${sql(table)} (
      id VARCHAR(64) PRIMARY KEY,
      egs_id VARCHAR(255) NOT NULL,
      status VARCHAR(16) NOT NULL,
      attempts INTEGER NOT NULL,
      seq BIGINT NOT NULL,
      enqueued_at VARCHAR(32) NOT NULL,
      last_attempt_at VARCHAR(32),
      last_error TEXT,
      signed TEXT NOT NULL
    )`
  })

/** Migration loader creating the default `zatca_outbox` table (id `0002`, after `EgsStore.migrations`' `0001`). */
export const migrations: Migrator.Loader = Migrator.fromRecord({
  "0002_create_zatca_outbox": createTable()
})

/** Like {@link migrations} for a custom table name. */
export const makeMigrations = (table: string): Migrator.Loader =>
  Migrator.fromRecord({ "0002_create_zatca_outbox": createTable(table) })

interface Row {
  readonly id: string
  readonly egs_id: string
  readonly status: string
  readonly attempts: number | string | bigint
  readonly enqueued_at: string
  readonly last_attempt_at: string | null
  readonly last_error: string | null
  readonly signed: string
}

const signedCodec = Schema.toCodecJson(Signed)
const encodeSigned = Schema.encodeSync(Schema.fromJsonString(signedCodec))
const decodeSigned = Schema.decodeUnknownEffect(Schema.fromJsonString(signedCodec))

const failed = (message: string) => (cause: unknown) => new OutboxError({ message, cause })

/** `Outbox` on a `SqlClient`. Needs the table from {@link migrations} / {@link createTable}. */
export const layerSql = (options: SqlOptions = {}): Layer.Layer<Outbox, OutboxError, SqlClient.SqlClient> =>
  Layer.effect(
    Outbox,
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const t = sql(yield* checkTable(options.table ?? DEFAULT_TABLE))

      const toItem = (row: Row): Effect.Effect<Item, OutboxError> =>
        Effect.map(
          Effect.mapError(decodeSigned(row.signed), () => new OutboxError({ message: `stored invoice ${row.id} is unreadable` })),
          (signed): Item => ({
            id: row.id,
            egsId: row.egs_id,
            signed,
            enqueuedAt: row.enqueued_at,
            attempts: Number(row.attempts),
            status: row.status === "rejected" ? "rejected" : "pending",
            ...(row.last_attempt_at === null ? {} : { lastAttemptAt: row.last_attempt_at }),
            ...(row.last_error === null ? {} : { lastError: row.last_error })
          })
        )

      return Outbox.of(make({
        insert: (item) =>
          Effect.gen(function*() {
            const rows = yield* sql`SELECT id FROM ${t} WHERE id = ${item.id}`
            if (rows.length > 0) return
            // `seq` keeps first-in-first-out order for items enqueued in the same millisecond
            const last = yield* sql<{ readonly last: number | string | bigint | null }>`SELECT MAX(seq) AS last FROM ${t}`
            const seq = Number(last[0]?.last ?? 0) + 1
            yield* sql`INSERT INTO ${t} (id, egs_id, status, attempts, seq, enqueued_at, last_attempt_at, last_error, signed)
                       VALUES (${item.id}, ${item.egsId}, ${item.status}, ${item.attempts}, ${seq}, ${item.enqueuedAt}, ${null}, ${null}, ${encodeSigned(item.signed)})`
          }).pipe(sql.withTransaction, Effect.mapError(failed(`could not enqueue invoice ${item.id}`))),
        all: sql<Row>`SELECT * FROM ${t} ORDER BY seq, id`.pipe(
          Effect.mapError(failed("could not read the outbox")),
          Effect.flatMap((rows) => Effect.forEach(rows, toItem))
        ),
        update: (item) =>
          sql`UPDATE ${t} SET status = ${item.status}, attempts = ${item.attempts},
              last_attempt_at = ${item.lastAttemptAt ?? null}, last_error = ${item.lastError ?? null}
              WHERE id = ${item.id}`.pipe(Effect.asVoid, Effect.mapError(failed(`could not update outbox item ${item.id}`))),
        remove: (id) =>
          sql`DELETE FROM ${t} WHERE id = ${id}`.pipe(Effect.asVoid, Effect.mapError(failed(`could not remove outbox item ${id}`)))
      }))
    })
  )
