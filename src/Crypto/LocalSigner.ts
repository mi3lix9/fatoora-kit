/**
 * `Signer.layerLocal`: ECDSA secp256k1 in-process, with the PEM held in the EGS
 * record. Keys that live in a KMS/HSM (`KeyRef` `Ref`) need a custom `Signer`.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js"
import { Effect, Layer } from "effect"
import { CryptoError } from "../Errors.js"
import { Signer } from "../Signer.js"
import type { GeneratedKey } from "../Signer.js"
import * as Keys from "./Keys.js"

/** Local signer layer: `generate` makes a `Local` key, `sign` is ECDSA over SHA-256(message), DER encoded. */
export const layerLocal: Layer.Layer<Signer> = Layer.succeed(
  Signer,
  Signer.of({
    generate: (_egsId) =>
      Effect.sync((): GeneratedKey => {
        const pair = Keys.generate()
        return { key: Keys.localRef(pair.privateKey), publicKey: pair.publicKey }
      }),
    publicKey: (key) => Effect.map(Keys.scalarOf(key), Keys.publicKey),
    sign: (key, message) =>
      Effect.flatMap(Keys.scalarOf(key), (scalar) =>
        Effect.try({
          try: () => secp256k1.sign(message, scalar, { format: "der", prehash: true }),
          catch: (cause) =>
            new CryptoError({
              message: `ECDSA signing failed: ${cause instanceof Error ? cause.message : String(cause)}`,
              cause
            })
        }))
  })
)
