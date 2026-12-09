/** Helpers shared by the EgsStore layers. Not exported from the package. */
import { Clock, DateTime, Effect, Semaphore } from "effect"
import { ChainHead, Record } from "../Egs/Record.js"
import { EgsStoreError } from "../Errors.js"

/** The error every store raises for a save whose `version` is not the stored one. */
export const staleVersion = (input: { readonly id: string; readonly stored: number; readonly given: number }) =>
  new EgsStoreError({
    message:
      `stale version for EGS "${input.id}": stored version is ${input.stored}, the record being saved has ${input.given}. ` +
      `Re-read the record (EgsStore.get) and apply your change to it`
  })

/** A new version of `record`: `version + 1`, `updatedAt` now, optionally a new chain head. */
export const bumped = (record: Record, chain?: ChainHead): Effect.Effect<Record> =>
  Effect.map(Clock.currentTimeMillis, (millis) =>
    new Record({
      ...record,
      ...(chain === undefined ? {} : { chain }),
      version: record.version + 1,
      updatedAt: DateTime.formatIso(DateTime.makeUnsafe(millis))
    }))

/** One in-process mutex per EGS id. */
export const makeLocks = () => {
  const locks = new Map<string, Semaphore.Semaphore>()
  return <A, E, R>(id: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    let lock = locks.get(id)
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1)
      locks.set(id, lock)
    }
    return Semaphore.withPermits(lock, 1)(effect)
  }
}

/** Does a record match a `list` filter? */
export const matches = (record: Record, filter: { readonly vatNumber?: string; readonly env?: Record["env"] } | undefined) =>
  (filter?.vatNumber === undefined || record.seller.vatNumber === filter.vatNumber) &&
  (filter?.env === undefined || record.env === filter.env)
