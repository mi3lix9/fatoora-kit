/** Store layers under test, shared by the store and outbox tests. */
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { NodeFileSystem } from "@effect/platform-node"
import { Layer } from "effect"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Store from "../../src/EgsStore/index.js"

export const tempDir = () => mkdtempSync(join(tmpdir(), "zatca-egs-"))

export const fileLayer = (options: Partial<Store.FileOptions> = {}) =>
  Store.layerFile({ dir: tempDir(), ...options }).pipe(Layer.provide(NodeFileSystem.layer))

/** In-memory SQLite with the migrations applied. */
export const sqliteClient = SqliteMigrator.layer({ loader: Store.migrations, table: "zatca_effect_migrations" }).pipe(
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" }))
)

export const sqliteLayer = (options: Store.SqlOptions = {}) => Store.layerSql(options).pipe(Layer.provide(sqliteClient))
