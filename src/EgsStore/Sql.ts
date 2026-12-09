/**
 * SQL-backed EGS store on `effect/sql`'s `SqlClient`: Postgres, MySQL, SQLite
 * and SQL Server (MSSQL, untested here). Other dialects (ClickHouse) and Cloudflare D1
 * (no interactive transactions) are refused when the layer is built with an
 * `EgsStoreError`: use a custom `EgsStore` there.
 *
 * One row per EGS: `id`, `vat_number`, `env`, `version` and `record` (the
 * `Record` as JSON text, secrets AES-256-GCM encrypted when an `encryptionKey`
 * is given). Create the table with {@link migrations} (Effect Migrator) or
 * {@link createTable} (Postgres, MySQL, SQLite; on SQL Server create the table yourself).
 *
 * Concurrency:
 * - `advance` and `save` run in `sql.withTransaction`. The row is read with
 *   `SELECT … FOR UPDATE` on Postgres and MySQL, so a second `advance` waits for
 *   the first to commit. SQLite has no row locks: `@effect/sql-sqlite-node` opens
 *   transactions with `BEGIN IMMEDIATE`, which takes the database write lock up
 *   front and serializes writers the same way.
 * - `save` rejects a record whose `version` is not the stored one; every
 *   successful `save` or `advance` stores `version + 1`.
 * - If `f` fails the transaction rolls back and the head is unchanged.
 */
import { Effect, Layer, Option, type Redacted } from "effect"
import { Migrator, SqlClient } from "effect/sql"
import { SqlError } from "effect/sql/SqlError"
import type { Record } from "../Egs/Record.js"
import { EgsNotFound, EgsStoreError } from "../Errors.js"
import { EgsStore } from "../EgsStore.js"
import { type Cipher, decodeRecord, encodeRecord, makeCipher } from "./Codec.js"
import { bumped, staleVersion } from "./Internal.js"

/** Options for {@link layerSql}. */
export interface SqlOptions {
  /** Table name. Default `zatca_egs`. Letters, digits and underscores only. */
  readonly table?: string
  /** 32-byte key (64 hex characters or base64) to encrypt secrets at rest. See `generateEncryptionKey`. */
  readonly encryptionKey?: Redacted.Redacted<string>
}

const DEFAULT_TABLE = "zatca_egs"
const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/

const checkTable = (table: string) =>
  TABLE_NAME.test(table)
    ? Effect.succeed(table)
    : Effect.fail(new EgsStoreError({ message: `invalid table name "${table}": use letters, digits and underscores only` }))

const storeError = (message: string) => (cause: SqlError) => new EgsStoreError({ message, cause })

/** Create the EGS table if it does not exist. Portable DDL (Postgres, MySQL, SQLite). */
export const createTable = (table: string = DEFAULT_TABLE): Effect.Effect<void, SqlError | EgsStoreError, SqlClient.SqlClient> =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* checkTable(table)
    yield* sql`CREATE TABLE IF NOT EXISTS ${sql(table)} (
      id VARCHAR(255) PRIMARY KEY,
      vat_number VARCHAR(32) NOT NULL,
      env VARCHAR(16) NOT NULL,
      version INTEGER NOT NULL,
      record TEXT NOT NULL
    )`
  })

/**
 * Migration loader that creates the default `zatca_egs` table (id `0001`).
 * Run it with a migrations table of its own so ids cannot clash with yours:
 *
 * ```ts
 * PgMigrator.layer({ loader: EgsStore.migrations, table: "zatca_effect_migrations" })
 * ```
 */
export const migrations: Migrator.Loader = Migrator.fromRecord({
  "0001_create_zatca_egs": createTable()
})

/** Like {@link migrations} for a custom table name. */
export const makeMigrations = (table: string): Migrator.Loader =>
  Migrator.fromRecord({ "0001_create_zatca_egs": createTable(table) })

interface Row {
  readonly record: string
  readonly version: number | string | bigint
}

/** `EgsStore` on a `SqlClient`. See the module docs for the locking rules. */
export const layerSql = (options: SqlOptions = {}): Layer.Layer<EgsStore, EgsStoreError, SqlClient.SqlClient> =>
  Layer.effect(
    EgsStore,
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const table = yield* checkTable(options.table ?? DEFAULT_TABLE)
      const cipher: Cipher | undefined = options.encryptionKey === undefined
        ? undefined
        : yield* makeCipher(options.encryptionKey)
      const supported = sql.onDialectOrElse({
        pg: () => true,
        mysql: () => true,
        sqlite: () => true,
        mssql: () => true,
        orElse: () => false
      })
      if (!supported || sql.driver === "d1") {
        return yield* new EgsStoreError({
          message: `layerSql cannot guarantee an atomic advance on ${sql.driver === "d1" ? "Cloudflare D1 (no interactive transactions)" : "this SQL dialect"}: ` +
            `use Postgres, MySQL, SQLite or SQL Server, or write a custom EgsStore (see EgsStore.conformance)`
        })
      }
      const t = sql(table)
      // Row lock for `advance` and `save`: a trailing clause on Postgres and MySQL, a table hint on SQL Server.
      // SQLite needs none (its transactions start with BEGIN IMMEDIATE).
      const forUpdate = sql.onDialectOrElse({
        pg: () => sql` FOR UPDATE`,
        mysql: () => sql` FOR UPDATE`,
        orElse: () => sql``
      })
      const tableHint = sql.onDialectOrElse({
        mssql: () => sql` WITH (UPDLOCK, ROWLOCK)`,
        orElse: () => sql``
      })

      /** Map only SqlError to EgsStoreError; errors of `f` pass through. */
      const wrap = (message: string) => <A, E, R>(effect: Effect.Effect<A, E | SqlError, R>) =>
        Effect.catchIf(
          effect,
          (error): error is SqlError => error instanceof SqlError,
          (error) => Effect.fail(storeError(message)(error))
        ) as Effect.Effect<A, Exclude<E, SqlError> | EgsStoreError, R>

      const select = (id: string, lock: boolean) =>
        sql<Row>`SELECT record, version FROM ${t}${lock ? tableHint : sql``} WHERE id = ${id}${lock ? forUpdate : sql``}`

      const insert = (record: Record) =>
        Effect.flatMap(
          encodeRecord(record, cipher),
          (text) =>
            sql`INSERT INTO ${t} (id, vat_number, env, version, record)
                VALUES (${record.id}, ${record.seller.vatNumber}, ${record.env}, ${record.version}, ${text})`
        )

      const update = (record: Record) =>
        Effect.flatMap(
          encodeRecord(record, cipher),
          (text) =>
            sql`UPDATE ${t} SET vat_number = ${record.seller.vatNumber}, env = ${record.env},
                version = ${record.version}, record = ${text} WHERE id = ${record.id}`
        )

      const decodeRow = (row: Row) => decodeRecord(row.record, cipher)

      return EgsStore.of({
        get: (id) =>
          select(id, false).pipe(
            wrap(`could not read EGS "${id}"`),
            Effect.flatMap((rows) =>
              rows[0] === undefined ? Effect.succeedNone : Effect.map(decodeRow(rows[0]), Option.some)
            )
          ),
        list: (filter) =>
          Effect.gen(function*() {
            const conditions = [
              ...(filter?.vatNumber === undefined ? [] : [sql`vat_number = ${filter.vatNumber}`]),
              ...(filter?.env === undefined ? [] : [sql`env = ${filter.env}`])
            ]
            const where = conditions.length === 0 ? sql`` : sql` WHERE ${sql.and(conditions)}`
            const rows = yield* sql<Row>`SELECT record, version FROM ${t}${where} ORDER BY id`.pipe(
              wrap("could not list EGS records")
            )
            return yield* Effect.forEach(rows, decodeRow)
          }),
        remove: (id) =>
          sql`DELETE FROM ${t} WHERE id = ${id}`.pipe(Effect.asVoid, wrap(`could not remove EGS "${id}"`)),
        save: (record) =>
          sql.withTransaction(
            Effect.gen(function*() {
              const rows = yield* select(record.id, true).pipe(wrap(`could not read EGS "${record.id}"`))
              const next = yield* bumped(record)
              if (rows[0] === undefined) {
                yield* insert(next).pipe(wrap(`could not insert EGS "${record.id}"`))
                return
              }
              const stored = Number(rows[0].version)
              if (stored !== record.version) {
                return yield* staleVersion({ id: record.id, stored, given: record.version })
              }
              yield* update(next).pipe(wrap(`could not update EGS "${record.id}"`))
            })
          ).pipe(wrap(`could not save EGS "${record.id}"`)),
        advance: (id, f) =>
          sql.withTransaction(
            Effect.gen(function*() {
              const rows = yield* select(id, true).pipe(wrap(`could not lock EGS "${id}"`))
              if (rows[0] === undefined) return yield* new EgsNotFound({ id, message: `no EGS with id "${id}"` })
              const stored = yield* decodeRow(rows[0])
              const { value, head } = yield* f(stored.chain)
              yield* update(yield* bumped(stored, head)).pipe(wrap(`could not advance the chain of EGS "${id}"`))
              return value
            })
          ).pipe(wrap(`could not advance the chain of EGS "${id}"`))
      })
    })
  )
