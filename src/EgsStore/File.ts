/**
 * File-backed EGS store: one JSON file per EGS in a directory.
 *
 * - Writes are atomic: the new content goes to a temporary file in the same
 *   directory, which is then renamed over the record. A crash leaves the old
 *   record or the new one, never half of one.
 * - `save`, `advance` and `remove` of one id hold an in-process mutex and a lock
 *   file (`<id>.lock`, created exclusively), so two processes sharing the
 *   directory cannot advance the same chain at once. A lock file older than
 *   `lockStaleAfter` is treated as left by a crashed process and removed.
 * - With `encryptionKey`, private keys and CSID secrets are AES-256-GCM
 *   encrypted inside the file (see `Codec.ts`).
 *
 * Needs a `FileSystem` (for example `NodeFileSystem.layer` from
 * `@effect/platform-node`). The directory and files are created owner-only
 * (0700 / 0600). Data is renamed into place but not fsynced.
 */
import { Clock, DateTime, Duration, Effect, FileSystem, Layer, Option, type PlatformError, type Redacted, Schedule, Schema } from "effect"
import type { Record } from "../Egs/Record.js"
import { EgsNotFound, EgsStoreError } from "../Errors.js"
import { EgsStore } from "../EgsStore.js"
import { type Cipher, decodeRecord, encodeRecord, makeCipher } from "./Codec.js"
import { bumped, makeLocks, matches, staleVersion } from "./Internal.js"

/** Options for {@link layerFile}. */
export interface FileOptions {
  /** Directory that holds the records. Created if missing. */
  readonly dir: string
  /** 32-byte key (64 hex characters or base64) to encrypt secrets at rest. See `generateEncryptionKey`. */
  readonly encryptionKey?: Redacted.Redacted<string>
  /** How long to wait for another process's lock. Default 10 seconds. */
  readonly lockTimeout?: Duration.Input
  /** Age after which a lock file is considered abandoned. Default 60 seconds. */
  readonly lockStaleAfter?: Duration.Input
}

class LockBusy extends Schema.TaggedError<LockBusy>()("LockBusy", {}) {}

const storeError = (message: string) => (cause: PlatformError.PlatformError) => new EgsStoreError({ message, cause })

const isReason = (tag: "AlreadyExists" | "NotFound") => (error: PlatformError.PlatformError) =>
  error.reason._tag === tag

/** Layer for {@link FileOptions}. */
export const layerFile = (options: FileOptions): Layer.Layer<EgsStore, EgsStoreError, FileSystem.FileSystem> =>
  Layer.effect(
    EgsStore,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const dir = options.dir.replace(/[/\\]+$/, "")
      const lockTimeout = options.lockTimeout ?? "10 seconds"
      const staleAfter = Duration.toMillis(Duration.fromInputUnsafe(options.lockStaleAfter ?? "60 seconds"))
      const cipher: Cipher | undefined = options.encryptionKey === undefined
        ? undefined
        : yield* makeCipher(options.encryptionKey)
      yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(
        Effect.mapError(storeError(`could not create the EGS directory "${dir}"`))
      )

      const name = (id: string) => encodeURIComponent(id)
      const recordPath = (id: string) => `${dir}/${name(id)}.json`
      const lockPath = (id: string) => `${dir}/${name(id)}.lock`
      const inProcess = makeLocks()

      const readRecord = (id: string): Effect.Effect<Option.Option<Record>, EgsStoreError> =>
        fs.readFileString(recordPath(id)).pipe(
          Effect.map(Option.some),
          Effect.catchIf(isReason("NotFound"), () => Effect.succeed(Option.none<string>())),
          Effect.mapError(storeError(`could not read EGS "${id}"`)),
          Effect.flatMap(Option.match({
            onNone: () => Effect.succeed(Option.none<Record>()),
            onSome: (text) => Effect.map(decodeRecord(text, cipher), Option.some)
          }))
        )

      const writeRecord = (record: Record): Effect.Effect<void, EgsStoreError> =>
        Effect.gen(function*() {
          const text = yield* encodeRecord(record, cipher)
          const target = recordPath(record.id)
          const temp = `${target}.${crypto.randomUUID()}.tmp`
          yield* fs.writeFileString(temp, text, { flag: "w", mode: 0o600 }).pipe(
            Effect.andThen(fs.rename(temp, target)),
            Effect.onError(() => Effect.ignore(fs.remove(temp, { force: true }))),
            Effect.mapError(storeError(`could not write EGS "${record.id}"`))
          )
        })

      /** Remove a lock file whose owner is gone. */
      const stealIfStale = (path: string) =>
        Effect.gen(function*() {
          const info = yield* fs.stat(path)
          const modified = Option.getOrUndefined(info.mtime)
          if (modified === undefined) return
          const now = yield* Clock.currentTimeMillis
          if (now - modified.getTime() <= staleAfter) return
          const parked = `${path}.stale.${crypto.randomUUID()}`
          // rename is atomic: only one process wins the right to remove it
          yield* fs.rename(path, parked)
          yield* fs.remove(parked, { force: true })
        }).pipe(Effect.ignore)

      const tryLock = (path: string): Effect.Effect<void, LockBusy | EgsStoreError> =>
        Effect.flatMap(DateTime.now, (now) =>
          fs.writeFileString(path, JSON.stringify({ at: DateTime.formatIso(now) }), { flag: "wx", mode: 0o600 })
        ).pipe(
          Effect.catchIf(isReason("AlreadyExists"), () => Effect.andThen(stealIfStale(path), Effect.fail(new LockBusy()))),
          Effect.mapError((error): LockBusy | EgsStoreError =>
            error instanceof LockBusy ? error : storeError(`could not lock "${path}"`)(error)
          )
        )

      const locked = <A, E, R>(id: string, effect: Effect.Effect<A, E, R>) =>
        inProcess(
          id,
          Effect.acquireUseRelease(
            tryLock(lockPath(id)).pipe(
              Effect.retry({ schedule: Schedule.spaced("15 millis"), while: (error) => error._tag === "LockBusy" }),
              Effect.timeoutOrElse({
                duration: lockTimeout,
                orElse: () =>
                  Effect.fail(
                    new EgsStoreError({
                      message: `timed out waiting for the lock on EGS "${id}" (${lockPath(id)}). ` +
                        `Another process is advancing its chain; if none is, delete the lock file`
                    })
                  )
              }),
              Effect.mapError((error) => error as EgsStoreError)
            ),
            () => effect,
            () => Effect.ignore(fs.remove(lockPath(id), { force: true }))
          )
        )

      return EgsStore.of({
        get: readRecord,
        list: (filter) =>
          Effect.gen(function*() {
            const names = yield* fs.readDirectory(dir).pipe(Effect.mapError(storeError("could not list the EGS directory")))
            const records: Array<Record> = []
            for (const file of names.filter((n) => n.endsWith(".json")).sort()) {
              const text = yield* fs.readFileString(`${dir}/${file}`).pipe(
                Effect.mapError(storeError(`could not read "${file}"`))
              )
              const record = yield* decodeRecord(text, cipher)
              if (matches(record, filter)) records.push(record)
            }
            return records
          }),
        remove: (id) =>
          locked(id, fs.remove(recordPath(id), { force: true }).pipe(Effect.mapError(storeError(`could not remove EGS "${id}"`)))),
        save: (record) =>
          locked(
            record.id,
            Effect.gen(function*() {
              const stored = yield* readRecord(record.id)
              if (Option.isSome(stored) && stored.value.version !== record.version) {
                return yield* staleVersion({ id: record.id, stored: stored.value.version, given: record.version })
              }
              yield* writeRecord(yield* bumped(record))
            })
          ),
        advance: (id, f) =>
          locked(
            id,
            Effect.gen(function*() {
              const stored = yield* readRecord(id)
              if (Option.isNone(stored)) return yield* new EgsNotFound({ id, message: `no EGS with id "${id}"` })
              const { value, head } = yield* f(stored.value.chain)
              yield* writeRecord(yield* bumped(stored.value, head))
              return value
            })
          )
      })
    })
  )
