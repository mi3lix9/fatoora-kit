/**
 * The persisted state of one EGS unit (an e-invoicing device): identity, key,
 * credentials and the ICV/PIH chain head. This is what an `EgsStore` saves.
 *
 * CONTRACT FILE.
 */
import { Schema } from "effect"
import { Seller } from "../Invoice/Model.js"

export const Environment = Schema.Literals(["sandbox", "simulation", "production"])
export type Environment = typeof Environment.Type

/**
 * Where the EGS private key lives.
 * - `Local`: PEM (SEC1 or PKCS#8) held by the store; `Signer.layerLocal` uses it.
 * - `Ref`: an id in your KMS/HSM; a custom `Signer` resolves it.
 */
export const KeyRef = Schema.Union([
  Schema.TaggedStruct("Local", { privateKeyPem: Schema.Redacted(Schema.String) }),
  Schema.TaggedStruct("Ref", { ref: Schema.String })
])
export type KeyRef = typeof KeyRef.Type

/** A CSID: the X.509 certificate ZATCA issued plus its API secret. */
export const Credentials = Schema.Struct({
  /** `binarySecurityToken` exactly as returned (base64 of the base64 DER cert). */
  binarySecurityToken: Schema.String,
  secret: Schema.Redacted(Schema.String),
  requestId: Schema.String,
  /** Certificate validity end, ISO timestamp, parsed from the certificate. */
  expiresAt: Schema.optionalKey(Schema.String)
})
export type Credentials = typeof Credentials.Type

/** The last signed invoice: the next one gets `icv + 1` and `pih = hash`. */
export const ChainHead = Schema.Struct({
  icv: Schema.Int,
  /** Base64 SHA-256 of the previous invoice. Initial value: base64(sha256("0")). */
  hash: Schema.String
})
export type ChainHead = typeof ChainHead.Type

/** base64(sha256("0")), the PIH of a device's first invoice. */
export const INITIAL_PIH = "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ=="

export const Device = Schema.Struct({
  /** Solution provider name, CSR serial part 1 (`1-<solution>`). */
  solution: Schema.String,
  /** Model or version, CSR serial part 2 (`2-<model>`). */
  model: Schema.String,
  /** Device serial, CSR serial part 3 (`3-<serial>`). */
  serial: Schema.String
})
export type Device = typeof Device.Type

/** The branch in the CSR. */
export const Branch = Schema.Struct({
  /** CSR organizationalUnitName: branch name (or 10-digit TIN for VAT groups). */
  name: Schema.String,
  /** CSR businessCategory. */
  industry: Schema.String
})
export type Branch = typeof Branch.Type

/** Which invoice kinds the EGS may issue: CSR `title` "1100" / "1000" / "0100". */
export const Issues = Schema.NonEmptyArray(Schema.Literals(["standard", "simplified"]))

export class Record extends Schema.Class<Record>("fatoora-kit/Egs/Record")({
  id: Schema.String,
  env: Environment,
  seller: Seller,
  device: Device,
  branch: Branch,
  issues: Issues,
  key: KeyRef,
  /** Compliance CSID, after `onboard` step 1. */
  compliance: Schema.optionalKey(Credentials),
  /** Production CSID, after `onboard` completes. */
  production: Schema.optionalKey(Credentials),
  chain: ChainHead,
  /** Optimistic-lock version, bumped on every save. */
  version: Schema.Int,
  createdAt: Schema.String,
  updatedAt: Schema.String
}) {}
