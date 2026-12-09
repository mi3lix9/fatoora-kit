/**
 * Outbox for simplified invoices that could not be reported to ZATCA yet.
 * `Outbox.layerMemory`, `Outbox.layerFile`, `Outbox.layerSql`, `Outbox.migrations`. See `Core.ts`
 * for the semantics.
 */
export * from "./Outbox/Core.js"
export { createTable, layerSql, makeMigrations, migrations, type SqlOptions } from "./Outbox/Sql.js"
export { layerFile, type FileOptions } from "./Outbox/File.js"
