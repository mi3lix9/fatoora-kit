/**
 * File-backed EGS store: one JSON file per EGS in a directory.
 *
 * - Writes are atomic: the new content goes to a temporary file in the same
 *   directory, which is then renamed over the record. A crash leaves the old
 *   record or the new one, never half of one.
 * - `save`, `advance` and `remove` of one id hold an in-process mutex and a lock
 *   file (`<id>.lock`, created exclusively), so two processes sharing the
 *   directory cannot advance the same chain at once. The holder refreshes the
 *   lock's mtime while it works (every `lockStaleAfter / 4`), so only a lock that
 *   stopped being refreshed for `lockStaleAfter` (a crashed process) is taken
 *   over. The lock file carries a per-holder token: release never deletes a lock
 *   that is not the holder's own, and a takeover puts back a lock that turns out
 *   to be live.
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

const decodeLock = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ token: Schema.String })))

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
      const heartbeatEvery = Duration.millis(Math.max(5, Math.floor(staleAfter / 4)))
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

      /** The token a lock file carries, if it parses. */
      const tokenIn = (text: string): string | undefined =>
        Option.getOrUndefined(Option.map(decodeLock(text), (lock) => lock.token))

      /** Park `path` under a unique name: only one caller wins the right to look at or remove this lock. */
      const park = (path: string, tag: string) => {
        const parked = `${path}.${tag}.${crypto.randomUUID()}`
        return Effect.as(fs.rename(path, parked), parked)
      }

      /** Remove a lock file whose owner is gone, unless a live holder refreshed it meanwhile. */
      const stealIfStale = (path: string) =>
        Effect.gen(function*() {
          const info = yield* fs.stat(path)
          const modified = Option.getOrUndefined(info.mtime)
          if (modified === undefined) return
          const now = yield* Clock.currentTimeMillis
          if (now - modified.getTime() <= staleAfter) return
          // rename is atomic: only one process wins the right to remove it
          const parked = yield* park(path, "stale")
          // rename keeps the mtime. If the lock we now hold is fresh, a live holder refreshed it (or a new lock replaced
          // the stale one) between our stat and the rename: put it back. `link` fails if yet another lock exists.
          const parkedInfo = yield* fs.stat(parked)
          const parkedAt = Option.getOrUndefined(parkedInfo.mtime)
          const after = yield* Clock.currentTimeMillis
          if (parkedAt !== undefined && after - parkedAt.getTime() <= staleAfter) {
            yield* Effect.ignore(fs.link(parked, path))
          }
          yield* fs.remove(parked, { force: true })
        }).pipe(Effect.ignore)

      /** Create the lock file with a fresh token; the token proves ownership to the heartbeat and to release. */
      const tryLock = (path: string): Effect.Effect<string, LockBusy | EgsStoreError> => {
        const token = crypto.randomUUID()
        return Effect.flatMap(DateTime.now, (now) =>
          fs.writeFileString(path, JSON.stringify({ token, at: DateTime.formatIso(now) }), { flag: "wx", mode: 0o600 })
        ).pipe(
          Effect.as(token),
          Effect.catchIf(isReason("AlreadyExists"), () => Effect.andThen(stealIfStale(path), Effect.fail(new LockBusy()))),
          Effect.mapError((error): LockBusy | EgsStoreError =>
            error instanceof LockBusy ? error : storeError(`could not lock "${path}"`)(error)
          )
        )
      }

      /** Keep the lock's mtime fresh while the holder works, so a long `advance` is never mistaken for a crash. */
      const heartbeat = (path: string, token: string) =>
        Effect.gen(function*() {
          while (true) {
            yield* Effect.sleep(heartbeatEvery)
            const alive = yield* fs.readFileString(path).pipe(
              Effect.flatMap((text) =>
                tokenIn(text) === token
                  ? Effect.flatMap(Clock.currentTimeMillis, (now) => fs.utimes(path, new Date(now), new Date(now))).pipe(Effect.as(true))
                  : Effect.succeed(false)
              ),
              Effect.orElseSucceed(() => true) // a transient error: try again next tick
            )
            if (!alive) return // the lock is no longer ours; nothing left to keep alive
          }
        })

      /** Remove the lock only if it is still ours: never delete another holder's lock. */
      const release = (path: string, token: string) =>
        Effect.gen(function*() {
          const parked = yield* park(path, "release")
          const text = yield* fs.readFileString(parked).pipe(Effect.orElseSucceed(() => ""))
          // someone else's lock (ours was stolen): put it back; `link` fails if a newer lock exists
          if (tokenIn(text) !== token) yield* Effect.ignore(fs.link(parked, path))
          yield* fs.remove(parked, { force: true })
        }).pipe(Effect.ignore)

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
            (token) =>
              Effect.scoped(
                Effect.andThen(Effect.forkScoped(heartbeat(lockPath(id), token)), effect)
              ),
            (token) => release(lockPath(id), token)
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
