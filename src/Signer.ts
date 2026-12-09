/**
 * Where ECDSA secp256k1 signing happens. `Signer.layerLocal` signs in-process
 * with the PEM in the EGS record; a KMS/HSM adapter implements the same
 * interface and the private key never leaves the vault.
 *
 * CONTRACT FILE: the interface is fixed; `layerLocal` lives in `src/Crypto/`.
 */
import { Context, type Effect } from "effect"
import type { CryptoError } from "./Errors.js"
import type { KeyRef } from "./Egs/Record.js"

export interface GeneratedKey {
  readonly key: KeyRef
  /** Uncompressed SEC1 public key point (65 bytes, 0x04 || X || Y). */
  readonly publicKey: Uint8Array
}

export interface Interface {
  /** Create a new secp256k1 key pair for an EGS. */
  readonly generate: (egsId: string) => Effect.Effect<GeneratedKey, CryptoError>
  /** Public key of an existing key. */
  readonly publicKey: (key: KeyRef) => Effect.Effect<Uint8Array, CryptoError>
  /**
   * Sign `message` (the signer hashes it with SHA-256) and return the DER
   * encoded ECDSA signature.
   */
  readonly sign: (key: KeyRef, message: Uint8Array) => Effect.Effect<Uint8Array, CryptoError>
}

export class Signer extends Context.Service<Signer, Interface>()("zatca-effect/Signer") {}
