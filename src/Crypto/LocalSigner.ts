/**
 * `Signer.layerLocal`: ECDSA in-process (secp256k1 or P-256, from the key), with the PEM held in the EGS
 * record. Keys that live in a KMS/HSM (`KeyRef` `Ref`) need a custom `Signer`.
 */
import { Effect, Layer } from "effect"
import { CryptoError } from "../Errors.js"
import { Signer } from "../Signer.js"
import { ZatcaEnv } from "../ZatcaEnv.js"
import type { GeneratedKey } from "../Signer.js"
import * as Keys from "./Keys.js"

/** Local signer layer: `generate` makes a `Local` key, `sign` is ECDSA over SHA-256(message), DER encoded. */
const local = Signer.of({
    generate: (_egsId) =>
      Effect.sync((): GeneratedKey => {
        const pair = Keys.generate()
        return { key: Keys.localRef(pair.privateKey), publicKey: pair.publicKey }
      }),
    publicKey: (key) => Effect.map(Keys.keyOf(key), (k) => Keys.publicKey(k.privateKey, k.curve)),
    sign: (key, message) =>
      Effect.flatMap(Keys.keyOf(key), (k) =>
        Effect.try({
          try: () => Keys.ecdsa(k.curve).sign(message, k.privateKey, { format: "der", prehash: true }),
          catch: (cause) =>
            new CryptoError({
              message: `ECDSA signing failed: ${cause instanceof Error ? cause.message : String(cause)}`,
              cause
            })
        }))
})

export const layerLocal: Layer.Layer<Signer> = Layer.succeed(Signer, local)

/**
 * Sandbox-only signer: every new EGS gets the ZATCA SDK's sample key
 * (`Data/Certificates/ec-secp256k1-priv-key.pem` in the SDK download). The sandbox
 * answers the production CSID call with the SDK's sample certificate whatever CSR
 * it gets, so only that key makes invoices that verify there. Never use it in
 * simulation or production: it fails with `CryptoError` unless `ZatcaEnv` is the sandbox.
 */
export const layerSandbox = (sdkKeyPem: string): Layer.Layer<Signer, CryptoError, ZatcaEnv> =>
  Layer.effect(
    Signer,
    Effect.gen(function*() {
      const env = yield* ZatcaEnv
      if (env.name !== "sandbox") {
        return yield* new CryptoError({
          message: `Signer.layerSandbox is for the sandbox only, but ZatcaEnv is ${env.name}: use the default signer`
        })
      }
      const scalar = yield* Keys.parsePem(sdkKeyPem)
      return Signer.of({
        ...local,
        generate: (_egsId) => Effect.succeed({ key: Keys.localRef(scalar), publicKey: Keys.publicKey(scalar) })
      })
    })
  )
