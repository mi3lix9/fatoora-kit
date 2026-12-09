/**
 * File-backed outbox: one JSON file per queued invoice in a directory, named after the invoice
 * UUID. Queued invoices are already signed and handed to the customer, so they survive a restart.
 *
 * - Writes are atomic: the content goes to a temporary file in the same directory, which is
 *   renamed into place. A crash leaves the old file or the new one, never half of one.
 * - Same semantics as `layerMemory` and `layerSql`: `enqueue` is idempotent on the UUID, `all` /
 *   `pending` are oldest first (a sequence number in the file orders items queued in the same
 *   millisecond), and nothing is dropped: an unreadable file fails the call with `OutboxError`.
 * - Operations of one process are serialized. Two processes sharing the directory can both
 *   `drain`; ZATCA answers the double report with 409, which counts as success. Run one drainer.
 *
 * Needs a `FileSystem` (for example `NodeFileSystem.layer` from `@effect/platform-node`).
 * The directory and files are created owner-only (0700 / 0600).
 */
import { Effect, FileSystem, Layer, Option, Schema, Semaphore } from "effect"
import { Signed } from "../Invoice/Model.js"
import { type Item, Outbox, OutboxError, make } from "./Core.js"

/** Options for {@link layerFile}. */
export interface FileOptions {
  /** Directory that holds the queued invoices. Created if missing. */
  readonly dir: string
}

const Stored = Schema.Struct({
  id: Schema.String,
  egsId: Schema.String,
  /** Position in the queue: oldest first. */
  seq: Schema.Number,
  enqueuedAt: Schema.String,
  attempts: Schema.Number,
  lastAttemptAt: Schema.optionalKey(Schema.String),
  lastError: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["pending", "rejected"]),
  signed: Signed
})
type Stored = typeof Stored.Type

const codec = Schema.fromJsonString(Schema.toCodecJson(Stored))
const encode = Schema.encodeSync(codec)
const decode = Schema.decodeUnknownEffect(codec)

const failed = (message: string) => (cause: unknown) => new OutboxError({ message, cause })

const toItem = ({ seq: _seq, ...item }: Stored): Item => item

/** `Outbox` on a directory of JSON files. See the module docs. */
export const layerFile = (options: FileOptions): Layer.Layer<Outbox, OutboxError, FileSystem.FileSystem> =>
  Layer.effect(
    Outbox,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const dir = options.dir.replace(/[/\\]+$/, "")
      const lock = Semaphore.makeUnsafe(1)
      yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(
        Effect.mapError(failed(`could not create the outbox directory "${dir}"`))
      )

      const pathOf = (id: string) => `${dir}/${encodeURIComponent(id)}.json`

      const readFile = (path: string, label: string): Effect.Effect<Option.Option<Stored>, OutboxError> =>
        fs.readFileString(path).pipe(
          Effect.map(Option.some),
          Effect.catchIf((error) => error.reason._tag === "NotFound", () => Effect.succeed(Option.none<string>())),
          Effect.mapError(failed(`could not read outbox item ${label}`)),
          Effect.flatMap(Option.match({
            onNone: () => Effect.succeed(Option.none<Stored>()),
            onSome: (text) =>
              Effect.map(
                Effect.mapError(decode(text), () => new OutboxError({ message: `stored outbox item ${label} is unreadable` })),
                Option.some
              )
          }))
        )

      const writeFile = (stored: Stored): Effect.Effect<void, OutboxError> =>
        Effect.gen(function*() {
          const target = pathOf(stored.id)
          const temp = `${target}.${crypto.randomUUID()}.tmp`
          yield* fs.writeFileString(temp, encode(stored), { flag: "w", mode: 0o600 }).pipe(
            Effect.andThen(fs.rename(temp, target)),
            Effect.onError(() => Effect.ignore(fs.remove(temp, { force: true }))),
            Effect.mapError(failed(`could not write outbox item ${stored.id}`))
          )
        })

      /** Every stored item, oldest first. */
      const readAll: Effect.Effect<ReadonlyArray<Stored>, OutboxError> = Effect.gen(function*() {
        const names = yield* fs.readDirectory(dir).pipe(Effect.mapError(failed("could not read the outbox directory")))
        const items: Array<Stored> = []
        for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
          const found = yield* readFile(`${dir}/${name}`, name)
          if (Option.isSome(found)) items.push(found.value)
        }
        return items.sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id))
      })

      const exclusive = <A, E>(effect: Effect.Effect<A, E>) => Semaphore.withPermits(lock, 1)(effect)

      return Outbox.of(make({
        insert: (item) =>
          exclusive(Effect.gen(function*() {
            if (Option.isSome(yield* readFile(pathOf(item.id), item.id))) return
            const all = yield* readAll
            const seq = all.reduce((max, s) => Math.max(max, s.seq), 0) + 1
            yield* writeFile({ ...item, seq })
          })),
        all: exclusive(Effect.map(readAll, (all) => all.map(toItem))),
        update: (item) =>
          exclusive(Effect.gen(function*() {
            const existing = yield* readFile(pathOf(item.id), item.id)
            if (Option.isSome(existing)) yield* writeFile({ ...item, seq: existing.value.seq })
          })),
        remove: (id) =>
          exclusive(fs.remove(pathOf(id), { force: true }).pipe(Effect.mapError(failed(`could not remove outbox item ${id}`))))
      }))
    })
  )
