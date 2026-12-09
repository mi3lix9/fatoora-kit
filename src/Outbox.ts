/**
 * Outbox for simplified invoices that could not be reported to ZATCA yet.
 * `Outbox.layerMemory`, `Outbox.layerSql`, `Outbox.migrations`. See `Core.ts`
 * for the semantics.
 */
export * from "./Outbox/Core.js"
export { createTable, layerSql, makeMigrations, migrations, type SqlOptions } from "./Outbox/Sql.js"
