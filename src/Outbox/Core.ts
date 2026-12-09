/**
 * Outbox: simplified invoices that were signed and handed to the customer but
 * could not be reported to ZATCA yet. They must be reported within 24 hours
 * (BR-KSA-98); the outbox keeps them until a drain succeeds and never drops one.
 *
 * ```ts
 * egs.report(signed).pipe(Effect.catchTag("FatooraUnavailable", () => outbox.enqueue(signed)))
 * // later, from a schedule:
 * outbox.drain({ submit: (signed) => egs.report(signed) })
 * ```
 *
 * Semantics:
 * - `enqueue` is idempotent on the invoice UUID.
 * - `drain` goes oldest first. An item leaves the outbox only after `submit`
 *   succeeds (for `Fatoora`, 200/202/208/409 all count). A crash between a
 *   successful submit and the removal re-submits the item next time, which ZATCA
 *   answers with 409: harmless.
 * - `FatooraUnavailable` is retried with `retry` and, if it persists, ends the
 *   drain early (the outage is not per invoice). The item stays, with `attempts`
 *   and `lastError` updated.
 * - `InvoiceRejected` marks the item `rejected`: it is kept for a human (the
 *   invoice must be corrected and re-issued, per ZATCA) and skipped by later
 *   drains unless `retryRejected` is set.
 * - Any other failure (for example `Unauthorized`) keeps the item pending.
 * - Items older than `warnAfter` (default 20 h) are logged as approaching the
 *   24 h reporting window.
 * - Two drains running at once may submit the same item twice; ZATCA's 409 makes
 *   that harmless, but run one drainer per outbox where you can.
 */
import { Clock, Context, DateTime, Duration, Effect, Layer, Ref, Schedule, Schema } from "effect"
import { Signed } from "../Invoice/Model.js"

/** The outbox storage failed. */
export class OutboxError extends Schema.TaggedError<OutboxError>()("OutboxError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

/** An invoice waiting to be reported. */
export interface Item {
  /** The invoice UUID. */
  readonly id: string
  readonly egsId: string
  readonly signed: Signed
  /** ISO timestamp of `enqueue`. */
  readonly enqueuedAt: string
  /** How many times `submit` was called for this item. */
  readonly attempts: number
  readonly lastAttemptAt?: string
  /** Message of the last failure. */
  readonly lastError?: string
  /** `rejected`: ZATCA refused the invoice; kept for a human, skipped by `drain`. */
  readonly status: "pending" | "rejected"
}

/** Options for `drain`. */
export interface DrainOptions<E, R> {
  /** Report one invoice, e.g. `(signed) => egs.report(signed)`. Fails with a tagged error. */
  readonly submit: (signed: Signed) => Effect.Effect<unknown, E, R>
  /** Retries of `FatooraUnavailable` per item inside one drain. Default 3 with exponential delays from 1 s. */
  readonly retry?: { readonly times: number; readonly schedule?: Schedule.Schedule<unknown, unknown> }
  /** Log a warning for invoices older than this. Default 20 hours. */
  readonly warnAfter?: Duration.Input
  /** Also retry items marked `rejected`. Default false. */
  readonly retryRejected?: boolean
}

/** What one `drain` did. */
export interface DrainResult {
  /** Reported and removed. */
  readonly submitted: number
  /** Still pending after a failure in this drain. */
  readonly failed: number
  /** Newly marked or still `rejected`. */
  readonly rejected: number
  /** Items left in the outbox. */
  readonly remaining: number
  /** The drain stopped at the first item that hit a persistent outage. */
  readonly stoppedEarly: boolean
}

export interface Interface {
  /** Store a signed invoice for later reporting. Re-enqueuing the same UUID is a no-op. */
  readonly enqueue: (signed: Signed) => Effect.Effect<void, OutboxError>
  /** Everything not yet reported, oldest first (including `rejected` items). */
  readonly pending: () => Effect.Effect<ReadonlyArray<Item>, OutboxError>
  /** Try to report every pending item. See the module docs. */
  readonly drain: <E, R>(options: DrainOptions<E, R>) => Effect.Effect<DrainResult, OutboxError, R>
}

export class Outbox extends Context.Service<Outbox, Interface>()("zatca-effect/Outbox") {}

/** The four operations a storage backend provides. */
export interface Backend {
  /** Insert unless an item with this id exists. */
  readonly insert: (item: Item) => Effect.Effect<void, OutboxError>
  /** All items, oldest first. */
  readonly all: Effect.Effect<ReadonlyArray<Item>, OutboxError>
  readonly update: (item: Item) => Effect.Effect<void, OutboxError>
  readonly remove: (id: string) => Effect.Effect<void, OutboxError>
}

const DEFAULT_WARN_AFTER: Duration.Input = "20 hours"
const SAUDI_OFFSET = "+03:00"

const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis))

const messageOf = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const record = error as { readonly _tag?: unknown; readonly message?: unknown }
    const tag = typeof record._tag === "string" ? record._tag : undefined
    const message = typeof record.message === "string" ? record.message : undefined
    if (tag !== undefined && message !== undefined) return `${tag}: ${message}`
    if (message !== undefined) return message
    if (tag !== undefined) return tag
  }
  return String(error)
}

const tagOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && typeof (error as { _tag?: unknown })._tag === "string"
    ? (error as { _tag: string })._tag
    : undefined

/** When the invoice was issued, in epoch millis (issue date/time are Saudi local time). */
const issuedAt = (item: Item): number => {
  const parsed = Date.parse(`${item.signed.invoice.issueDate}T${item.signed.invoice.issueTime}${SAUDI_OFFSET}`)
  return Number.isNaN(parsed) ? Date.parse(item.enqueuedAt) : parsed
}

/** Build the `Outbox` service on a storage backend. */
export const make = (backend: Backend): Interface => {
  const enqueue: Interface["enqueue"] = (signed) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      backend.insert({
        id: signed.invoice.uuid,
        egsId: signed.egsId,
        signed,
        enqueuedAt: iso(now),
        attempts: 0,
        status: "pending"
      }))

  const drain: Interface["drain"] = <E, R>(options: DrainOptions<E, R>) =>
    Effect.gen(function*() {
      const warnAfterMs = Duration.toMillis(Duration.fromInputUnsafe(options.warnAfter ?? DEFAULT_WARN_AFTER))
      const retry = options.retry ?? { times: 3 }
      const items = yield* backend.all
      let submitted = 0
      let failed = 0
      let rejected = 0
      let stoppedEarly = false
      let remaining = items.length

      for (const item of items) {
        if (item.status === "rejected" && options.retryRejected !== true) {
          rejected++
          continue
        }
        const startedAt = yield* Clock.currentTimeMillis
        const ageMs = startedAt - issuedAt(item)
        if (ageMs > warnAfterMs) {
          yield* Effect.logWarning(
            `invoice ${item.id} (EGS ${item.egsId}) is ${(ageMs / 3_600_000).toFixed(1)} h old and still not reported; ` +
              `ZATCA requires reporting within 24 h of issue (BR-KSA-98)`
          )
        }

        const calls = yield* Ref.make(0)
        const stop = yield* Effect.suspend(() =>
          Ref.update(calls, (n) => n + 1).pipe(Effect.andThen(options.submit(item.signed)))
        ).pipe(
          Effect.retry({
            schedule: retry.schedule ?? Schedule.exponential("1 second"),
            times: retry.times,
            while: (error: E) => tagOf(error) === "FatooraUnavailable"
          }),
          // Only typed failures are recorded; defects and interruption propagate untouched.
          Effect.matchEffect({
            onSuccess: () =>
              backend.remove(item.id).pipe(
                Effect.as(false),
                Effect.tap(() => Effect.sync(() => {
                  submitted++
                  remaining--
                }))
              ),
            onFailure: (error) =>
              Effect.gen(function*() {
                const made = yield* Ref.get(calls)
                const now = yield* Clock.currentTimeMillis
                const status: Item["status"] = tagOf(error) === "InvoiceRejected" ? "rejected" : "pending"
                yield* backend.update({
                  ...item,
                  attempts: item.attempts + made,
                  lastAttemptAt: iso(now),
                  lastError: messageOf(error),
                  status
                })
                if (status === "rejected") rejected++
                else failed++
                return tagOf(error) === "FatooraUnavailable"
              })
          })
        )
        if (stop) {
          stoppedEarly = true
          break
        }
      }
      return { submitted, failed, rejected, remaining, stoppedEarly } satisfies DrainResult
    })

  return {
    enqueue,
    pending: () => backend.all,
    drain
  }
}

/** In-memory outbox: tests and single-process tools. Items are lost on restart. */
export const layerMemory: Layer.Layer<Outbox> = Layer.effect(
  Outbox,
  Effect.gen(function*() {
    const items = yield* Ref.make<ReadonlyArray<Item>>([])
    return Outbox.of(make({
      insert: (item) => Ref.update(items, (all) => all.some((i) => i.id === item.id) ? all : [...all, item]),
      all: Ref.get(items),
      update: (item) => Ref.update(items, (all) => all.map((i) => i.id === item.id ? item : i)),
      remove: (id) => Ref.update(items, (all) => all.filter((i) => i.id !== id))
    }))
  })
)
