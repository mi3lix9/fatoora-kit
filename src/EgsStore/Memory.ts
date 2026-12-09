/** In-memory EGS store: tests, demos, single-process tools. Nothing survives a restart. */
import { Effect, Layer, Option, Ref } from "effect"
import type { Record } from "../Egs/Record.js"
import { EgsNotFound } from "../Errors.js"
import { EgsStore } from "../EgsStore.js"
import { bumped, makeLocks, matches, staleVersion } from "./Internal.js"

/**
 * `EgsStore` held in a `Ref`. `save`, `advance` and `remove` of one id are
 * serialized by a per-id lock. Every `save` stores `version + 1`; a save whose
 * `version` differs from the stored one fails with `EgsStoreError`.
 */
export const layerMemory: Layer.Layer<EgsStore> = Layer.effect(
  EgsStore,
  Effect.gen(function*() {
    const ref = yield* Ref.make<ReadonlyMap<string, Record>>(new Map())
    const locked = makeLocks()

    const put = (record: Record) =>
      Ref.update(ref, (map) => new Map(map).set(record.id, record))

    return EgsStore.of({
      get: (id) => Effect.map(Ref.get(ref), (map) => Option.fromNullishOr(map.get(id))),
      list: (filter) =>
        Effect.map(Ref.get(ref), (map) =>
          [...map.values()].filter((record) => matches(record, filter)).sort((a, b) => a.id.localeCompare(b.id))),
      remove: (id) =>
        locked(id, Ref.update(ref, (map) => {
          const next = new Map(map)
          next.delete(id)
          return next
        })),
      save: (record) =>
        locked(
          record.id,
          Effect.gen(function*() {
            const stored = (yield* Ref.get(ref)).get(record.id)
            if (stored !== undefined && stored.version !== record.version) {
              return yield* staleVersion({ id: record.id, stored: stored.version, given: record.version })
            }
            yield* put(yield* bumped(record))
          })
        ),
      advance: (id, f) =>
        locked(
          id,
          Effect.gen(function*() {
            const stored = (yield* Ref.get(ref)).get(id)
            if (stored === undefined) return yield* new EgsNotFound({ id, message: `no EGS with id "${id}"` })
            const { value, head } = yield* f(stored.chain)
            yield* put(yield* bumped(stored, head))
            return value
          })
        )
    })
  })
)
