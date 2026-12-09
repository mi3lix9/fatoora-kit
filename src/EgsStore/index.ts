/**
 * EGS store layers, conformance suite and SQL migrations. The lead re-exports
 * this namespace from `src/EgsStore.ts` / `src/index.ts`.
 */
export { type Cipher, generateEncryptionKey, makeCipher } from "./Codec.js"
export { ConformanceError, conformance } from "./Conformance.js"
export { type FileOptions, layerFile } from "./File.js"
export { layerMemory } from "./Memory.js"
export { createTable, layerSql, makeMigrations, migrations, type SqlOptions } from "./Sql.js"
