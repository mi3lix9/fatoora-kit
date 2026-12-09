/**
 * The public service values. Each service tag is merged with its layers, so one
 * name carries both: `yield* EgsStore` reads the service and `EgsStore.layerSql`
 * is a layer for it. The internal modules keep the tags separate from the layers
 * (to avoid import cycles); this file joins them once.
 */
import { Layer } from "effect"
import { layerLocal, layerSandbox } from "../Crypto/LocalSigner.js"
import { EgsStore as EgsStoreTag } from "../EgsStore.js"
import type { Interface as EgsStoreInterface, ListFilter as EgsStoreListFilter } from "../EgsStore.js"
import * as Stores from "../EgsStore/index.js"
import { Fatoora as FatooraTag } from "../Fatoora.js"
import type {
  Auth as FatooraAuth,
  CsidResponse as FatooraCsidResponse,
  Interface as FatooraInterface,
  InvoiceRequest as FatooraInvoiceRequest,
  InvoiceResponse as FatooraInvoiceResponse,
  ValidationResults as FatooraValidationResults
} from "../Fatoora.js"
import * as FatooraLayers from "../Fatoora/index.js"
import * as OutboxModule from "../Outbox.js"
import { Signer as SignerTag } from "../Signer.js"
import * as ZatcaEnvModule from "../ZatcaEnv.js"
import { ZatcaEnv as ZatcaEnvTag } from "../ZatcaEnv.js"
import type { GeneratedKey as SignerGeneratedKey, Interface as SignerInterface } from "../Signer.js"

/**
 * Where EGS records (keys, CSIDs, ICV/PIH chain) live. The tag, and its layers:
 * `layerMemory`, `layerFile`, `layerSql`, plus `conformance` to prove your own
 * implementation, `migrations` for SQL and `makeCipher` for encrypted files.
 */
export const EgsStore = Object.assign(EgsStoreTag, {
  /** In-memory store (tests, demos). */
  layerMemory: Stores.layerMemory,
  /** One JSON file per EGS in a directory; optionally encrypted. Needs `FileSystem`. */
  layerFile: Stores.layerFile,
  /** SQL table through `effect/sql` (Postgres, SQLite, D1, ...). Needs `SqlClient`. */
  layerSql: Stores.layerSql,
  /** The shared test suite every implementation must pass, concurrent signing included. */
  conformance: Stores.conformance,
  /** SQL migrations for the default table. */
  migrations: Stores.migrations,
  /** SQL migrations for a custom table name. */
  makeMigrations: Stores.makeMigrations,
  /** Create the default table directly (when you do not use a migrator). */
  createTable: Stores.createTable,
  /** Build the AES-GCM cipher `layerFile` uses for `encryptionKey`. */
  makeCipher: Stores.makeCipher,
  /** A fresh random encryption key for `layerFile`. */
  generateEncryptionKey: Stores.generateEncryptionKey,
  /** Raised by `conformance` when an implementation misbehaves. */
  ConformanceError: Stores.ConformanceError
})
export type EgsStore = EgsStoreTag
export declare namespace EgsStore {
  export type Interface = EgsStoreInterface
  export type ListFilter = EgsStoreListFilter
  export type FileOptions = Stores.FileOptions
  export type SqlOptions = Stores.SqlOptions
  export type Cipher = Stores.Cipher
}

/**
 * Where ECDSA secp256k1 signing happens. `Signer.layerLocal` signs in-process;
 * `Signer.make(implementation)` wraps your KMS/HSM adapter so the private key
 * never leaves the vault.
 */
export const Signer = Object.assign(SignerTag, {
  /** In-process signer; the PEM lives in the EGS record. */
  layerLocal,
  /**
   * Sandbox only: every new EGS gets the ZATCA SDK's sample key, the only key that matches the
   * certificate the sandbox issues. Pass `Data/Certificates/ec-secp256k1-priv-key.pem` from the SDK.
   */
  layerSandbox,
  /** A layer for your own `Signer` implementation (KMS, HSM, remote signer). */
  make: (implementation: SignerInterface): Layer.Layer<SignerTag> => Layer.succeed(SignerTag, SignerTag.of(implementation))
})
export type Signer = SignerTag
export declare namespace Signer {
  export type Interface = SignerInterface
  export type GeneratedKey = SignerGeneratedKey
}

/**
 * The FATOORA HTTP API, one method per endpoint. `Fatoora.layer` talks to
 * ZATCA over `HttpClient`; `Fatoora.make(implementation)` wraps your own (a
 * recorder, a proxy, a fake).
 */
export const Fatoora = Object.assign(FatooraTag, {
  /** FATOORA over `HttpClient`, 30 s timeout, no retry. Needs `ZatcaEnv` and an `HttpClient`. */
  layer: FatooraLayers.layer,
  /** Same with options (`timeout`, `retry` for the invoice endpoints). */
  layerWith: FatooraLayers.layerWith,
  /** A layer for your own `Fatoora` implementation. */
  make: (implementation: FatooraInterface): Layer.Layer<FatooraTag> => Layer.succeed(FatooraTag, FatooraTag.of(implementation))
})
export type Fatoora = FatooraTag
export declare namespace Fatoora {
  export type Interface = FatooraInterface
  export type Auth = FatooraAuth
  export type CsidResponse = FatooraCsidResponse
  export type InvoiceRequest = FatooraInvoiceRequest
  export type InvoiceResponse = FatooraInvoiceResponse
  export type ValidationResults = FatooraValidationResults
  export type Options = FatooraLayers.Options
}

/**
 * Simplified invoices that could not be reported yet (24 h window). Provide it
 * and `egs.submit` queues on a FATOORA outage; `drain` reports them later.
 */
export const Outbox = Object.assign(OutboxModule.Outbox, {
  /** In-memory outbox. Queued invoices are lost on restart. */
  layerMemory: OutboxModule.layerMemory,
  /** One JSON file per queued invoice in a directory; survives restarts. Needs `FileSystem`. */
  layerFile: OutboxModule.layerFile,
  /** SQL outbox through `effect/sql`. */
  layerSql: OutboxModule.layerSql,
  /** An outbox on your own storage backend (insert, all, update, remove). */
  make: OutboxModule.make,
  /** SQL migrations for the outbox table. */
  migrations: OutboxModule.migrations,
  /** SQL migrations for a custom table name. */
  makeMigrations: OutboxModule.makeMigrations,
  /** Create the outbox table directly. */
  createTable: OutboxModule.createTable
})
export type Outbox = OutboxModule.Outbox
export declare namespace Outbox {
  export type Interface = OutboxModule.Interface
  export type Backend = OutboxModule.Backend
  export type Item = OutboxModule.Item
  export type DrainOptions<E, R> = OutboxModule.DrainOptions<E, R>
  export type DrainResult = OutboxModule.DrainResult
  export type SqlOptions = OutboxModule.SqlOptions
  export type FileOptions = OutboxModule.FileOptions
}

export const OutboxError = OutboxModule.OutboxError
export type OutboxError = OutboxModule.OutboxError

/**
 * Which FATOORA environment to talk to: `ZatcaEnv.Sandbox`, `.Simulation`,
 * `.Production` (layers), `ZatcaEnv.make({ name, baseUrl })` for a proxy and
 * `ZatcaEnv.layerConfig` to read `ZATCA_ENV`. Provide exactly one; forgetting
 * it is a compile error. It is read when the `Zatca` layer is built.
 */
export const ZatcaEnv = Object.assign(ZatcaEnvTag, {
  /** Developer portal: sandbox with test certificates; OTPs from sandbox.zatca.gov.sa. */
  Sandbox: ZatcaEnvModule.Sandbox,
  /** Pre-production simulation portal: real OTPs, test-signed certificates. */
  Simulation: ZatcaEnvModule.Simulation,
  /** Production: legally binding. */
  Production: ZatcaEnvModule.Production,
  /** Custom environment, e.g. behind a proxy. */
  make: ZatcaEnvModule.make,
  /** Reads `ZATCA_ENV` ("sandbox" | "simulation" | "production") and optional `ZATCA_BASE_URL`. */
  layerConfig: ZatcaEnvModule.layerConfig
})
export type ZatcaEnv = ZatcaEnvTag
export declare namespace ZatcaEnv {
  export type Interface = ZatcaEnvModule.Interface
}
