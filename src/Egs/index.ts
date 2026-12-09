/**
 * `Egs`: an e-invoicing device (EGS unit) and everything it does.
 *
 * ```ts
 * const egs = yield* Egs.make({ id: "riyadh-pos-1", seller, device, branch, issues: ["simplified"] })
 * yield* egs.onboard({ otp: "123345" })
 * const signed = yield* egs.sign(yield* Invoice.simplified({ number: "INV-1", lines }))
 * yield* egs.submit(signed)
 * ```
 *
 * Every function takes one plain object. The handle holds only the device id;
 * its methods read and write the `EgsStore`, so they work across processes.
 * Each method's `R` names the services it uses: forget `ZatcaEnv` and the
 * program does not compile.
 */
import { Clock, DateTime, Effect, Option, Schema, SchemaIssue } from "effect"
import { handle } from "./Handle.js"
import type { Handle } from "./Handle.js"
import { Device, INITIAL_PIH, Issues, Record } from "./Record.js"
import type { CryptoError, EgsNotFound, EgsStoreError, Issue } from "../Errors.js"
import { InvalidInput } from "../Errors.js"
import { EgsStore } from "../EgsStore.js"
import type { ListFilter } from "../EgsStore.js"
import { Seller } from "../Invoice/Model.js"
import { Signer } from "../Signer.js"
import { ZatcaEnv } from "../ZatcaEnv.js"

export type { Handle, Lifecycle, OnboardError, Queued, Services, SignError, Status, StoreError, SubmitError } from "./Handle.js"
export { ChainHead, Credentials, Device, Environment, INITIAL_PIH, Issues, KeyRef, Record } from "./Record.js"
export type { ListFilter }

/** Input of `Egs.make`. */
export interface MakeInput {
  /** Your key for the device (`Egs.load(id)` later). Any non-empty string, unique per store. */
  readonly id: string
  /** The taxpayer. `vatNumber` goes into the CSR and must equal the VAT number of the certificate (sandbox: 399999999900003). */
  readonly seller: Seller
  /** The device identity: CSR serial `1-<solution>|2-<model>|3-<serial>`. */
  readonly device: Device
  /** CSR branch: `name` is the organizational unit, `industry` the business category. */
  readonly branch: { readonly name: string; readonly industry: string }
  /** Invoice kinds this EGS may issue; becomes the CSR `title` (`1100` for both). */
  readonly issues: Record["issues"]
}

const MakeInputSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  seller: Seller,
  device: Device,
  branch: Schema.Struct({ name: Schema.String, industry: Schema.String }),
  issues: Issues
})

const invalid = (error: Schema.SchemaError): InvalidInput => {
  const issues = SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map((entry): Issue => {
    const path = (entry.path ?? []).map((segment) => (typeof segment === "number" ? segment : String(segment)))
    return {
      code: path.join(".") === "seller.vatNumber" ? "BR-KSA-39" : "INPUT-SCHEMA",
      category: "INPUT",
      severity: "error",
      message: entry.message,
      fix: `Correct the value at ${path.join(".") || "the input"}`,
      path
    }
  })
  return new InvalidInput({ message: `Invalid EGS input: ${issues[0]?.message ?? ""}`, issues })
}

/**
 * Create an EGS: generate its key through the `Signer`, save a `Record` (the
 * environment comes from `ZatcaEnv`, the chain starts at ICV 0 with the initial
 * PIH) and return the handle. The device cannot sign until `egs.onboard`.
 * Fails with `InvalidInput` for bad input or a duplicate `id`.
 */
export const make = Effect.fn("Egs.make")(function*(input: MakeInput): Effect.fn.Return<Handle, InvalidInput | CryptoError | EgsStoreError, EgsStore | Signer | ZatcaEnv> {
  const parsed = yield* Schema.decodeUnknownEffect(MakeInputSchema, { errors: "all" })(input).pipe(Effect.mapError(invalid))
  const env = yield* ZatcaEnv
  const store = yield* EgsStore
  const signer = yield* Signer
  if (Option.isSome(yield* store.get(parsed.id))) {
    return yield* new InvalidInput({
      message: `An EGS with id "${parsed.id}" already exists`,
      issues: [{
        code: "EGS-DUPLICATE",
        category: "INPUT",
        severity: "error",
        message: `An EGS with id "${parsed.id}" already exists`,
        fix: "Use Egs.load(id) to get it, or pick another id",
        path: ["id"]
      }]
    })
  }
  const generated = yield* signer.generate(parsed.id)
  const now = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis))
  yield* store.save(
    new Record({
      id: parsed.id,
      env: env.name,
      seller: parsed.seller,
      device: parsed.device,
      branch: parsed.branch,
      issues: parsed.issues,
      key: generated.key,
      chain: { icv: 0, hash: INITIAL_PIH },
      version: 0,
      createdAt: now,
      updatedAt: now
    })
  )
  return handle(parsed.id)
})

/** Get the handle of an existing EGS. Fails with `EgsNotFound` when the store has none. */
export const load = (id: string): Effect.Effect<Handle, EgsNotFound | EgsStoreError, EgsStore> =>
  Effect.flatMap(handle(id).record, () => Effect.succeed(handle(id)))

/** Handles of the stored EGS devices, optionally filtered by `vatNumber` (multi-branch, multi-tenant) or `env`. */
export const list = (filter?: ListFilter): Effect.Effect<ReadonlyArray<Handle>, EgsStoreError, EgsStore> =>
  Effect.gen(function*() {
    const store = yield* EgsStore
    return (yield* store.list(filter)).map((r) => handle(r.id))
  })

/** Delete an EGS from the store: its key, credentials and chain are gone. Removing an unknown id does nothing. */
export const remove = (id: string): Effect.Effect<void, EgsStoreError, EgsStore> =>
  Effect.gen(function*() {
    const store = yield* EgsStore
    yield* store.remove(id)
  })
