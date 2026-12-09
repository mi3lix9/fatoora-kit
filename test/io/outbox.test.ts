import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Logger, References } from "effect"
import { TestClock } from "effect/testing"
import { NodeFileSystem } from "@effect/platform-node"
import { writeFileSync } from "node:fs"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { FatooraUnavailable, InvoiceRejected, Unauthorized } from "../../src/Errors.js"
import * as Outbox from "../../src/Outbox.js"
import { signedInvoice } from "./signedFixture.js"
import { tempDir } from "./stores.js"

const unavailable = () => new FatooraUnavailable({ message: "down", status: 503, retryable: true })
const rejected = () =>
  new InvoiceRejected({ message: "no", status: 400, errors: [], warnings: [], retryable: false })

const sqliteOutbox = Outbox.layerSql().pipe(
  Layer.provideMerge(Layer.effectDiscard(Outbox.createTable()).pipe(Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" }))))
)

// A fresh directory every time the layer is built, so tests do not see each other's files.
const fileOutbox = Layer.unwrap(Effect.sync(() => Outbox.layerFile({ dir: tempDir() }).pipe(Layer.provide(NodeFileSystem.layer))))

/** Move the TestClock until the fiber is done; a backend with real I/O (files) needs real time between steps. */
const settle = <A, E>(fiber: Fiber.Fiber<A, E>) =>
  Effect.gen(function*() {
    while (fiber.pollUnsafe() === undefined) {
      yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 2)))
      yield* TestClock.adjust("1 second")
    }
  })

const backends = [
  ["memory", Outbox.layerMemory],
  ["file", fileOutbox],
  ["sqlite", sqliteOutbox]
] as const

describe.each(backends)("Outbox on %s", (_, layer) => {
  const run = <A, E>(effect: Effect.Effect<A, E, Outbox.Outbox>) => effect.pipe(Effect.provide(layer))

  it.effect("drains oldest first and removes what was reported", () =>
    run(Effect.gen(function*() {
      const outbox = yield* Outbox.Outbox
      for (const id of ["a", "b", "c"]) {
        yield* outbox.enqueue(signedInvoice({ uuid: id }))
        yield* TestClock.adjust("5 millis")
      }
      const sent: Array<string> = []
      const result = yield* outbox.drain({ submit: (s) => Effect.sync(() => { sent.push(s.invoice.uuid) }) })
      assert.deepStrictEqual(sent, ["a", "b", "c"])
      assert.deepStrictEqual(result, { submitted: 3, failed: 0, rejected: 0, remaining: 0, stoppedEarly: false })
      assert.lengthOf(yield* outbox.pending(), 0)
    })))

  it.effect("enqueue is idempotent on the invoice uuid", () =>
    run(Effect.gen(function*() {
      const outbox = yield* Outbox.Outbox
      yield* outbox.enqueue(signedInvoice({ uuid: "dup" }))
      yield* outbox.enqueue(signedInvoice({ uuid: "dup" }))
      assert.lengthOf(yield* outbox.pending(), 1)
    })))

  it.effect("a failing item is kept with attempts and last error, and retried by the next drain", () =>
    run(Effect.gen(function*() {
      const outbox = yield* Outbox.Outbox
      yield* outbox.enqueue(signedInvoice({ uuid: "keep" }))
      const first = yield* outbox.drain({
        submit: () => Effect.fail(new Unauthorized({ message: "bad csid", fix: "renew", retryable: false }))
      })
      assert.deepStrictEqual(first, { submitted: 0, failed: 1, rejected: 0, remaining: 1, stoppedEarly: false })
      const [item] = yield* outbox.pending()
      assert.strictEqual(item!.attempts, 1)
      assert.strictEqual(item!.status, "pending")
      assert.include(item!.lastError ?? "", "bad csid")
      assert.isDefined(item!.lastAttemptAt)

      const second = yield* outbox.drain({ submit: () => Effect.void })
      assert.strictEqual(second.submitted, 1)
      assert.lengthOf(yield* outbox.pending(), 0)
    })))

  it.effect("FatooraUnavailable is retried with the schedule, then stops the drain and keeps everything", () =>
    run(Effect.gen(function*() {
      const outbox = yield* Outbox.Outbox
      for (const id of ["a", "b"]) {
        yield* outbox.enqueue(signedInvoice({ uuid: id }))
        yield* TestClock.adjust("5 millis")
      }
      const calls: Array<string> = []
      const fiber = yield* Effect.forkChild(outbox.drain({
        submit: (s) => Effect.sync(() => calls.push(s.invoice.uuid)).pipe(Effect.andThen(Effect.fail(unavailable()))),
        retry: { times: 2 }
      }))
      yield* settle(fiber)
      const result = yield* Fiber.join(fiber)
      assert.deepStrictEqual(calls, ["a", "a", "a"]) // 1 try + 2 retries, then the outage ends the drain
      assert.deepStrictEqual(result, { submitted: 0, failed: 1, rejected: 0, remaining: 2, stoppedEarly: true })
      const items = yield* outbox.pending()
      assert.deepStrictEqual(items.map((i) => [i.id, i.attempts]), [["a", 3], ["b", 0]])
      assert.include(items[0]!.lastError ?? "", "FatooraUnavailable")
    })))

  it.effect("recovers inside one drain when a retry succeeds", () =>
    run(Effect.gen(function*() {
      const outbox = yield* Outbox.Outbox
      yield* outbox.enqueue(signedInvoice({ uuid: "flaky" }))
      let n = 0
      const fiber = yield* Effect.forkChild(outbox.drain({
        submit: () => (++n < 3 ? Effect.fail(unavailable()) : Effect.void)
      }))
      yield* settle(fiber)
      const result = yield* Fiber.join(fiber)
      assert.strictEqual(result.submitted, 1)
      assert.strictEqual(n, 3)
    })))

  it.effect("a rejected invoice is kept, flagged, and skipped until retryRejected", () =>
    run(Effect.gen(function*() {
      const outbox = yield* Outbox.Outbox
      yield* outbox.enqueue(signedInvoice({ uuid: "bad" }))
      yield* TestClock.adjust("5 millis")
      yield* outbox.enqueue(signedInvoice({ uuid: "good" }))
      const submit = (s: { readonly invoice: { readonly uuid: string } }) =>
        s.invoice.uuid === "bad" ? Effect.fail(rejected()) : Effect.void

      const first = yield* outbox.drain({ submit })
      assert.deepStrictEqual(first, { submitted: 1, failed: 0, rejected: 1, remaining: 1, stoppedEarly: false })
      assert.deepStrictEqual((yield* outbox.pending()).map((i) => [i.id, i.status]), [["bad", "rejected"]])

      let calls = 0
      const second = yield* outbox.drain({ submit: () => Effect.sync(() => { calls++ }) })
      assert.strictEqual(calls, 0)
      assert.strictEqual(second.rejected, 1)

      const third = yield* outbox.drain({ submit: () => Effect.sync(() => { calls++ }), retryRejected: true })
      assert.strictEqual(calls, 1)
      assert.strictEqual(third.submitted, 1)
    })))

  it.effect("warns about invoices close to the 24 h window, without dropping them", () =>
    run(Effect.gen(function*() {
      const outbox = yield* Outbox.Outbox
      // Issued 22 h before "now" (TestClock starts at the epoch: 1970-01-01T00:00Z = 03:00 Saudi time).
      yield* outbox.enqueue(signedInvoice({ uuid: "old", issueDate: "1969-12-31", issueTime: "05:00:00" }))
      yield* outbox.enqueue(signedInvoice({ uuid: "fresh", issueDate: "1970-01-01", issueTime: "02:00:00" }))
      const messages: Array<string> = []
      const logger = Logger.make<unknown, void>((options) => { messages.push(String(options.message)) })
      const result = yield* outbox.drain({ submit: () => Effect.fail(unavailable()), retry: { times: 0 } }).pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(References.MinimumLogLevel, "Warn")
      )
      assert.strictEqual(result.stoppedEarly, true)
      const warned = messages.filter((m) => m.includes("old") && m.includes("24 h"))
      assert.lengthOf(warned, 1)
      assert.include(warned[0]!, "22.0 h old")
      assert.lengthOf(yield* outbox.pending(), 2)
    })))
})

describe("Outbox on file", () => {
  it.effect("queued invoices survive a restart: a new outbox on the same directory sees them, in order", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const open = () => Outbox.layerFile({ dir }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.gen(function*() {
        const outbox = yield* Outbox.Outbox
        // Same millisecond on purpose: the order must come from the file, not from the clock.
        for (const id of ["b", "a", "c"]) yield* outbox.enqueue(signedInvoice({ uuid: id }))
        yield* outbox.drain({ submit: (s) => (s.invoice.uuid === "b" ? Effect.fail(unavailable()) : Effect.void), retry: { times: 0 } })
      }).pipe(Effect.provide(open()))
      const after = yield* Effect.flatMap(Outbox.Outbox, (outbox) => outbox.pending()).pipe(Effect.provide(open()))
      // The outage on "b" ended the drain: nothing was lost, and the queue order is the enqueue order.
      assert.deepStrictEqual(after.map((i) => [i.id, i.attempts, i.status]), [["b", 1, "pending"], ["a", 0, "pending"], ["c", 0, "pending"]])
      assert.include(after[0]!.lastError ?? "", "FatooraUnavailable")
      assert.deepStrictEqual(after[0]!.signed.invoice.uuid, "b")
    }))

  it.effect("keeps the first-in-first-out order across a restart", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const open = () => Outbox.layerFile({ dir }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.gen(function*() {
        const outbox = yield* Outbox.Outbox
        for (const id of ["z", "m", "a"]) yield* outbox.enqueue(signedInvoice({ uuid: id }))
      }).pipe(Effect.provide(open()))
      const ids = yield* Effect.flatMap(Outbox.Outbox, (outbox) => outbox.pending()).pipe(Effect.provide(open()))
      assert.deepStrictEqual(ids.map((i) => i.id), ["z", "m", "a"])
    }))

  it.effect("an unreadable file fails with OutboxError instead of being skipped", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const layer = Outbox.layerFile({ dir }).pipe(Layer.provide(NodeFileSystem.layer))
      writeFileSync(`${dir}/broken.json`, "{ not json")
      const failure = yield* Effect.flatMap(Outbox.Outbox, (outbox) => outbox.pending()).pipe(Effect.provide(layer), Effect.flip)
      assert.strictEqual(failure._tag, "OutboxError")
      assert.include(failure.message, "broken.json")
    }))
})

describe("Outbox on sql", () => {
  it.effect("items survive a new outbox instance on the same database (durability)", () =>
    Effect.gen(function*() {
      const db = Layer.effectDiscard(Outbox.createTable()).pipe(Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })))
      yield* Effect.gen(function*() {
        const first = yield* Outbox.Outbox.pipe(Effect.provide(Outbox.layerSql()))
        yield* first.enqueue(signedInvoice({ uuid: "persist" }))
        const second = yield* Outbox.Outbox.pipe(Effect.provide(Outbox.layerSql()))
        const [item] = yield* second.pending()
        assert.strictEqual(item!.id, "persist")
        assert.strictEqual(item!.signed.xml, "<Invoice>persist</Invoice>")
        assert.strictEqual(item!.signed.invoice.totals.payable, "115.00")
      }).pipe(Effect.provide(db))
    }))

  it.effect("rejects a table name that is not an identifier", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(
        Effect.flatMap(Outbox.Outbox, (o) => o.pending()).pipe(
          Effect.provide(Outbox.layerSql({ table: "a b" }).pipe(Layer.provide(SqliteClient.layer({ filename: ":memory:" }))))
        )
      )
      assert.include(error.message, "invalid table name")
    }))
})

