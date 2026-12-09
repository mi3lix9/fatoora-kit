/**
 * Adapters from plain async callbacks to the `EgsStore` and `Signer` services,
 * for apps that do not use Effect: bring your own tables or KMS as four or
 * three functions.
 */
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect"
import { ZatcaError, toZatcaError } from "./Error.js"
import { conformance as effectConformance } from "../EgsStore/Conformance.js"
import { type Device, Record } from "../Egs/Record.js"
import type { Seller } from "../Invoice/Model.js"
import type { ChainHead } from "../Egs/Record.js"
import { CryptoError, EgsNotFound, EgsStoreError } from "../Errors.js"
import { EgsStore } from "../EgsStore.js"
import { Signer } from "../Signer.js"

const codec = Schema.toCodecJson(Record)
const encode = Schema.encodeSync(codec)
const decode = Schema.decodeUnknownEffect(codec)

/** A CSID as stored: the secret is a plain string, encrypt it in your storage. */
export interface CredentialsJson {
  readonly binarySecurityToken: string
  readonly secret: string
  readonly requestId: string
  readonly expiresAt?: string
}

/**
 * A stored EGS as plain JSON, the `Record` schema encoded. Secrets (`key.privateKeyPem`,
 * `compliance.secret`, `production.secret`) are plain strings: encrypt them in your storage,
 * or hold keys in a KMS (`key: { _tag: "Ref" }`). `version` is the optimistic-lock counter,
 * and EVERY write bumps it by one:
 * - `save` receives the version you handed out, rejects it when it is not the stored one, and stores `version + 1`;
 * - `advance` stores the new chain head together with `version + 1`.
 *
 * `advance` must bump it too: a `save` of a record read before an `advance` (a renewal racing a
 * signature) has to be rejected, otherwise it writes the old ICV/PIH chain back and the next invoice
 * reuses an ICV. Prove your store with `conformance(store)`.
 */
export interface RecordJson {
  readonly id: string
  readonly env: "sandbox" | "simulation" | "production"
  readonly seller: Seller
  readonly device: Device
  readonly branch: { readonly name: string; readonly industry: string }
  readonly issues: ReadonlyArray<"standard" | "simplified">
  readonly key: { readonly _tag: "Local"; readonly privateKeyPem: string } | { readonly _tag: "Ref"; readonly ref: string }
  readonly compliance?: CredentialsJson
  readonly production?: CredentialsJson
  readonly chain: ChainHead
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

/** Filter of `list`. */
export interface StoreFilter {
  readonly vatNumber?: string
  readonly env?: "sandbox" | "simulation" | "production"
}

/**
 * Your own EGS storage as async functions. `advance` is the one that matters:
 * lock the device's chain head (a transaction with `SELECT ... FOR UPDATE`, a
 * mutex), call `sign(head)`, store the `head` it returns and return its
 * `value`, so two app instances never issue the same ICV. Throw to abort: the
 * head stays as it was.
 *
 * The contract, which `conformance(store)` checks:
 * - `save` rejects a stale `version` and stores `version + 1`;
 * - `advance` stores the new head AND `version + 1`, so a record read before it can no longer be
 *   saved (otherwise that save would roll the chain back);
 * - concurrent `advance` calls for one id are serialized.
 */
export interface CallbackStore {
  /** The record, or `undefined` / `null` when there is none. */
  readonly get: (id: string) => Promise<RecordJson | undefined | null>
  /** Insert or replace. Reject a stale `version` (optimistic lock) with an error; store `version + 1`. */
  readonly save: (record: RecordJson) => Promise<void>
  readonly list: (filter?: StoreFilter) => Promise<ReadonlyArray<RecordJson>>
  readonly remove: (id: string) => Promise<void>
  readonly advance: <A>(
    id: string,
    sign: (head: ChainHead) => Promise<{ readonly value: A; readonly head: ChainHead }>
  ) => Promise<A>
}

/**
 * Check that your `CallbackStore` honours the contract: get / save / list / remove, a stale `version`
 * rejected, `advance` bumping `version`, secrets round-tripping, and 50 concurrent `advance` calls
 * yielding 50 distinct consecutive ICVs. Run it in your test suite (or at startup) against a
 * scratch database or the real one: it only touches records whose ids it generates, and removes them.
 * Rejects with a `ZatcaError` (`_tag` `ConformanceError`) whose message names the broken step.
 *
 * ```ts
 * import { conformance } from "zatca-effect/promise"
 * await conformance(myStore)
 * ```
 */
export const conformance = async (callbacks: CallbackStore): Promise<void> => {
  const exit = await Effect.runPromiseExit(
    effectConformance(storeLayer(callbacks)).pipe(
      Effect.mapError((error) =>
        error._tag === "ConformanceError" ? new ZatcaError({ _tag: "ConformanceError", message: `${error.step}: ${error.message}` }) : error
      )
    )
  )
  if (Exit.isFailure(exit)) throw toZatcaError(exit.cause)
}

/** Wraps a failure of the signing step so it can cross your `advance` callback and come back as the original error. */
class Passthrough {
  constructor(readonly cause: Cause.Cause<unknown>) {}
}

const storeError = (message: string) => (cause: unknown) => new EgsStoreError({ message, cause })

/** An `EgsStore` layer over callbacks. */
export const storeLayer = (callbacks: CallbackStore): Layer.Layer<EgsStore> =>
  Layer.succeed(
    EgsStore,
    EgsStore.of({
      get: (id) =>
        Effect.tryPromise({ try: () => callbacks.get(id), catch: storeError(`get("${id}") failed`) }).pipe(
          Effect.flatMap((json) =>
            json === undefined || json === null
              ? Effect.succeed(Option.none<Record>())
              : Effect.map(
                decode(json).pipe(Effect.mapError(storeError(`the stored record "${id}" does not match the Record schema`))),
                Option.some
              )
          )
        ),
      save: (record) =>
        Effect.flatMap(Effect.try({ try: () => encode(record) as unknown as RecordJson, catch: storeError("could not encode the record") }), (json) =>
          Effect.tryPromise({ try: () => callbacks.save(json), catch: storeError(`save("${record.id}") failed`) })),
      list: (filter) =>
        Effect.tryPromise({ try: () => callbacks.list(filter), catch: storeError("list() failed") }).pipe(
          Effect.flatMap((rows) =>
            Effect.forEach(rows, (json) =>
              decode(json).pipe(Effect.mapError(storeError("a stored record does not match the Record schema"))))
          )
        ),
      remove: (id) => Effect.tryPromise({ try: () => callbacks.remove(id), catch: storeError(`remove("${id}") failed`) }),
      advance: <A, E, R>(
        id: string,
        f: (head: ChainHead) => Effect.Effect<{ readonly value: A; readonly head: ChainHead }, E, R>
      ) =>
        Effect.gen(function*() {
          const existing = yield* Effect.tryPromise({ try: () => callbacks.get(id), catch: storeError(`get("${id}") failed`) })
          if (existing === undefined || existing === null) {
            return yield* new EgsNotFound({ id, message: `no EGS with id "${id}"` })
          }
          const services = yield* Effect.context<R>()
          const run = Effect.runPromiseExitWith(services)
          return yield* Effect.tryPromise({
            try: () =>
              callbacks.advance(id, async (head) => {
                const exit = await run(f(head))
                if (Exit.isFailure(exit)) throw new Passthrough(exit.cause)
                return exit.value
              }),
            catch: (error) => error
          }).pipe(
            Effect.catch((error): Effect.Effect<never, E | EgsStoreError> =>
              error instanceof Passthrough
                ? Effect.failCause(error.cause as Cause.Cause<E>)
                : Effect.fail(new EgsStoreError({ message: `advance("${id}") failed: ${error instanceof Error ? error.message : String(error)}`, cause: error })))
          )
        })
    })
  )

/**
 * Your own signer (KMS, HSM) as async functions. Keys are opaque ids: `generate`
 * returns the id of a new key and its public key; `publicKey` and `sign` receive
 * that id. The private key never has to leave the vault.
 */
export interface CallbackSigner {
  /** Create a secp256k1 key for an EGS; return its id and the uncompressed public key (65 bytes). */
  readonly generate: (egsId: string) => Promise<{ readonly ref: string; readonly publicKey: Uint8Array }>
  /** Uncompressed public key (65 bytes) of key `ref`. */
  readonly publicKey: (ref: string) => Promise<Uint8Array>
  /** ECDSA over SHA-256 of `message`, DER encoded. */
  readonly sign: (ref: string, message: Uint8Array) => Promise<Uint8Array>
}

const refOf = (key: { readonly _tag: string; readonly ref?: string }): Effect.Effect<string, CryptoError> =>
  key._tag === "Ref" && key.ref !== undefined
    ? Effect.succeed(key.ref)
    : Effect.fail(new CryptoError({ message: "this signer holds key ids only, but the EGS has a local PEM key" }))

/** A `Signer` layer over callbacks. */
export const signerLayer = (callbacks: CallbackSigner): Layer.Layer<Signer> =>
  Layer.succeed(
    Signer,
    Signer.of({
      generate: (egsId) =>
        Effect.tryPromise({
          try: async () => {
            const { ref, publicKey } = await callbacks.generate(egsId)
            return { key: { _tag: "Ref" as const, ref }, publicKey }
          },
          catch: (cause) => new CryptoError({ message: `signer.generate failed: ${cause instanceof Error ? cause.message : String(cause)}`, cause })
        }),
      publicKey: (key) =>
        Effect.flatMap(refOf(key), (ref) =>
          Effect.tryPromise({
            try: () => callbacks.publicKey(ref),
            catch: (cause) => new CryptoError({ message: `signer.publicKey failed: ${cause instanceof Error ? cause.message : String(cause)}`, cause })
          })),
      sign: (key, message) =>
        Effect.flatMap(refOf(key), (ref) =>
          Effect.tryPromise({
            try: () => callbacks.sign(ref, message),
            catch: (cause) => new CryptoError({ message: `signer.sign failed: ${cause instanceof Error ? cause.message : String(cause)}`, cause })
          }))
    })
  )
