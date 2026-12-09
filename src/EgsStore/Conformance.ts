/**
 * `conformance(layer)`: a framework-agnostic check that an `EgsStore`
 * implementation honours the contract. Run it against your own store in any
 * test runner (or a startup script); it fails with a `ConformanceError` that
 * names the broken step.
 *
 * ```ts
 * it.effect("MyEgsStore is a valid EgsStore", () => EgsStore.conformance(MyEgsStore))
 * ```
 *
 * It exercises: get / save / list / remove, optimistic-lock rejection of a stale
 * `version`, secrets surviving a round trip, `advance` on a missing id,
 * `advance` leaving the head unchanged when it fails, `advance` invalidating a
 * stale record, and 50 concurrent `advance` calls yielding 50 distinct
 * consecutive ICVs. It only touches records whose ids it generates, and removes
 * them afterwards.
 */
import { Effect, Layer, Option, Redacted, Schema } from "effect"
import { INITIAL_PIH, Record } from "../Egs/Record.js"
import { EgsNotFound, EgsStoreError } from "../Errors.js"
import { EgsStore } from "../EgsStore.js"

/** A conformance step failed. `step` names it, `message` says what was wrong. */
export class ConformanceError extends Schema.TaggedError<ConformanceError>()("ConformanceError", {
  step: Schema.String,
  message: Schema.String
}) {}

const CONCURRENCY = 50

const sampleRecord = (input: { readonly id: string; readonly vatNumber: string; readonly env: Record["env"] }) =>
  new Record({
    id: input.id,
    env: input.env,
    seller: {
      name: "Conformance Seller",
      vatNumber: input.vatNumber,
      address: {
        street: "King Fahd Road",
        building: "1234",
        district: "Olaya",
        city: "Riyadh",
        postalCode: "12211"
      }
    },
    device: { solution: "zatca-effect", model: "conformance", serial: "1" },
    branch: { name: "Main", industry: "Retail" },
    issues: ["simplified"],
    key: { _tag: "Local", privateKeyPem: Redacted.make("-----BEGIN EC PRIVATE KEY-----\nconformance\n-----END EC PRIVATE KEY-----") },
    compliance: { binarySecurityToken: "compliance-token", secret: Redacted.make("compliance-secret"), requestId: "1" },
    production: { binarySecurityToken: "production-token", secret: Redacted.make("production-secret"), requestId: "2" },
    chain: { icv: 0, hash: INITIAL_PIH },
    version: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  })

/**
 * Run the conformance suite against a layer. The layer is built once.
 * Fails with `ConformanceError` (or the layer's own error) and succeeds with `void`.
 */
export const conformance = <E, R>(layer: Layer.Layer<EgsStore, E, R>): Effect.Effect<void, ConformanceError | E, R> =>
  Effect.gen(function*() {
    const store = yield* EgsStore
    const run = crypto.randomUUID().slice(0, 8)
    const created: Array<string> = []
    const id = (name: string) => {
      const value = `conformance-${run}-${name}`
      created.push(value)
      return value
    }

    const expect = (step: string, ok: boolean, message: string) =>
      ok ? Effect.void : Effect.fail(new ConformanceError({ step, message }))

    /** Run an effect that must succeed; a store error becomes a ConformanceError for `step`. */
    const must = <A, E2>(step: string, effect: Effect.Effect<A, E2>) =>
      Effect.catch(effect, (error) =>
        Effect.fail(
          new ConformanceError({
            step,
            message: `failed unexpectedly: ${error instanceof Error ? error.message : JSON.stringify(error)}`
          })
        ))

    /** Run an effect that must fail; return the failure. */
    const mustFail = <A, E2>(step: string, effect: Effect.Effect<A, E2>) =>
      Effect.matchEffect(effect, {
        onFailure: Effect.succeed,
        onSuccess: () => Effect.fail(new ConformanceError({ step, message: "succeeded but was expected to fail" }))
      })

    const read = (step: string, recordId: string) =>
      must(step, store.get(recordId)).pipe(
        Effect.flatMap((found) =>
          Option.isSome(found)
            ? Effect.succeed(found.value)
            : Effect.fail(new ConformanceError({ step, message: `record "${recordId}" is missing` }))
        )
      )

    const body = Effect.gen(function*() {
      // get / save
      const a = id("a")
      const missing = yield* must("get missing", store.get(a))
      yield* expect("get missing", Option.isNone(missing), "get of an unknown id must return None")

      const first = sampleRecord({ id: a, vatNumber: "399999999900003", env: "sandbox" })
      yield* must("save new", store.save(first))
      const saved = yield* read("get after save", a)
      yield* expect("save new", saved.version === 1, `a new record saved with version 0 must be stored as version 1, got ${saved.version}`)
      yield* expect("save new", saved.chain.icv === 0 && saved.chain.hash === INITIAL_PIH, "the chain head must be stored as given")
      yield* expect("secrets", Redacted.value(saved.compliance!.secret) === "compliance-secret" &&
        Redacted.value(saved.production!.secret) === "production-secret" &&
        saved.key._tag === "Local" && Redacted.value(saved.key.privateKeyPem).includes("conformance"),
      "private key and CSID secrets must round-trip unchanged")
      yield* expect("save new", saved.seller.vatNumber === "399999999900003" && saved.env === "sandbox", "fields must round-trip")

      // optimistic lock
      const stale = yield* mustFail("stale save", store.save(first))
      yield* expect("stale save", stale instanceof EgsStoreError, "saving a stale version must fail with EgsStoreError")
      const again = yield* read("stale save", a)
      yield* expect("stale save", again.version === 1, "a rejected save must not change the stored record")
      yield* must("save current version", store.save(saved))
      const second = yield* read("get after second save", a)
      yield* expect("save current version", second.version === 2, `saving the current version must bump it to 2, got ${second.version}`)

      // list
      const b = id("b")
      yield* must("save second", store.save(sampleRecord({ id: b, vatNumber: "311111111100003", env: "production" })))
      const ids = (filter?: Parameters<typeof store.list>[0]) =>
        Effect.map(must("list", store.list(filter)), (rows) => rows.map((r) => r.id).filter((x) => created.includes(x)).sort())
      yield* expect("list", JSON.stringify(yield* ids()) === JSON.stringify([a, b].sort()), "list() must return every saved record")
      yield* expect("list", JSON.stringify(yield* ids({ vatNumber: "311111111100003" })) === JSON.stringify([b]), "list({ vatNumber }) must filter")
      yield* expect("list", JSON.stringify(yield* ids({ env: "sandbox" })) === JSON.stringify([a]), "list({ env }) must filter")
      yield* expect("list", (yield* ids({ vatNumber: "311111111100003", env: "sandbox" })).length === 0, "list with both filters must intersect")

      // advance
      const unknown = yield* mustFail("advance missing", store.advance(id("nope"), () => Effect.succeed({ value: 1, head: { icv: 1, hash: "x" } })))
      yield* expect("advance missing", unknown instanceof EgsNotFound, "advance on an unknown id must fail with EgsNotFound")

      const c = id("c")
      yield* must("save chain record", store.save(sampleRecord({ id: c, vatNumber: "399999999900003", env: "sandbox" })))
      const before = yield* read("advance setup", c)

      const boom = yield* mustFail("advance failure", store.advance(c, () => Effect.fail("boom" as const)))
      yield* expect("advance failure", boom === "boom", "advance must surface the error of f unchanged")
      const afterFailure = yield* read("advance failure", c)
      yield* expect("advance failure", afterFailure.chain.icv === before.chain.icv && afterFailure.chain.hash === before.chain.hash &&
        afterFailure.version === before.version, "a failed advance must leave the head and version unchanged")

      const seen = yield* must("advance", store.advance(c, (head) =>
        Effect.succeed({ value: head, head: { icv: head.icv + 1, hash: "hash-1" } })))
      yield* expect("advance", seen.icv === 0 && seen.hash === INITIAL_PIH, "f must receive the stored head")
      const advanced = yield* read("advance", c)
      yield* expect("advance", advanced.chain.icv === 1 && advanced.chain.hash === "hash-1", "advance must store the head f returns")

      const racing = yield* mustFail("save after advance", store.save(before))
      yield* expect("save after advance", racing instanceof EgsStoreError,
        "a record read before an advance must not be saveable (it would overwrite the chain head)")
      const intact = yield* read("save after advance", c)
      yield* expect("save after advance", intact.chain.icv === 1, "the chain head must survive a rejected stale save")

      // concurrent advance
      const d = id("d")
      yield* must("save concurrent record", store.save(sampleRecord({ id: d, vatNumber: "399999999900003", env: "sandbox" })))
      const icvs = yield* Effect.all(
        Array.from({ length: CONCURRENCY }, () =>
          store.advance(d, (head) =>
            Effect.yieldNow.pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.as({ value: head.icv + 1, head: { icv: head.icv + 1, hash: `hash-${head.icv + 1}` } })
            ))),
        { concurrency: "unbounded" }
      ).pipe(Effect.mapError((error) =>
        new ConformanceError({ step: "concurrent advance", message: `an advance failed: ${error instanceof Error ? error.message : JSON.stringify(error)}` })
      ))
      const sorted = [...icvs].sort((x, y) => x - y)
      yield* expect("concurrent advance", new Set(icvs).size === CONCURRENCY,
        `${CONCURRENCY} concurrent advances produced ${new Set(icvs).size} distinct ICVs (duplicates would break the PIH chain)`)
      yield* expect("concurrent advance", sorted.every((icv, i) => icv === i + 1), `ICVs must be 1..${CONCURRENCY} without gaps, got ${sorted.join(",")}`)
      const last = yield* read("concurrent advance", d)
      yield* expect("concurrent advance", last.chain.icv === CONCURRENCY && last.chain.hash === `hash-${CONCURRENCY}`,
        `the final head must be ICV ${CONCURRENCY}, got ${last.chain.icv}`)

      // remove
      yield* must("remove", store.remove(a))
      yield* expect("remove", Option.isNone(yield* must("remove", store.get(a))), "a removed record must be gone")
      yield* must("remove missing", store.remove(a))
    })

    yield* body.pipe(
      Effect.ensuring(Effect.ignore(Effect.forEach(created, (recordId) => store.remove(recordId), { discard: true })))
    )
  }).pipe(Effect.provide(layer))
