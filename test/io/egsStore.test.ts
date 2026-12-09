import { NodeFileSystem } from "@effect/platform-node"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Option, Redacted, Ref } from "effect"
import { SqlClient } from "effect/sql"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { INITIAL_PIH, Record } from "../../src/Egs/Record.js"
import { EgsNotFound, EgsStoreError } from "../../src/Errors.js"
import { EgsStore } from "../../src/EgsStore.js"
import * as Store from "../../src/EgsStore/index.js"
import { fileLayer, sqliteClient, sqliteLayer, tempDir } from "./stores.js"

const record = (id: string) =>
  new Record({
    id,
    env: "sandbox",
    seller: {
      name: "Seller",
      vatNumber: "399999999900003",
      address: { street: "s", building: "1234", district: "d", city: "Riyadh", postalCode: "12211" }
    },
    device: { solution: "s", model: "m", serial: "1" },
    branch: { name: "b", industry: "i" },
    issues: ["simplified"],
    key: { _tag: "Local", privateKeyPem: Redacted.make("PEM-PRIVATE-KEY-MATERIAL") },
    compliance: { binarySecurityToken: "t", secret: Redacted.make("CCSID-SECRET-VALUE"), requestId: "1" },
    production: { binarySecurityToken: "t", secret: Redacted.make("PCSID-SECRET-VALUE"), requestId: "2" },
    chain: { icv: 0, hash: INITIAL_PIH },
    version: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  })

const advanceOnce = (id: string) =>
  Effect.flatMap(EgsStore, (store) =>
    store.advance(id, (head) =>
      Effect.succeed({ value: head.icv + 1, head: { icv: head.icv + 1, hash: `h${head.icv + 1}` } })))

describe("EgsStore.conformance", () => {
  it.effect("memory", () => Store.conformance(Store.layerMemory))
  it.effect("file", () => Store.conformance(fileLayer()))
  it.effect("file, encrypted", () => Store.conformance(fileLayer({ encryptionKey: Redacted.make("a".repeat(64)) })))
  it.effect("sqlite", () => Store.conformance(sqliteLayer()))
  it.effect("sqlite, encrypted", () =>
    Effect.flatMap(Store.generateEncryptionKey, (encryptionKey) => Store.conformance(sqliteLayer({ encryptionKey }))))

  it.effect("rejects a store whose advance has no lock (the check has teeth)", () =>
    Effect.gen(function*() {
      const racy = Layer.effect(
        EgsStore,
        Effect.gen(function*() {
          const ref = yield* Ref.make(new Map<string, Record>())
          return EgsStore.of({
            get: (id) => Effect.map(Ref.get(ref), (m) => Option.fromNullishOr(m.get(id))),
            list: (f) =>
              Effect.map(Ref.get(ref), (m) =>
                [...m.values()].filter((r) =>
                  (f?.vatNumber === undefined || r.seller.vatNumber === f.vatNumber) && (f?.env === undefined || r.env === f.env))),
            remove: (id) => Ref.update(ref, (m) => (m.delete(id), m)),
            // correct optimistic locking; only `advance` lacks a lock
            save: (r) =>
              Effect.gen(function*() {
                const stored = (yield* Ref.get(ref)).get(r.id)
                if (stored !== undefined && stored.version !== r.version) return yield* new EgsStoreError({ message: "stale" })
                yield* Ref.update(ref, (m) => m.set(r.id, new Record({ ...r, version: r.version + 1 })))
              }),
            advance: (id, f) =>
              Effect.gen(function*() {
                const stored = (yield* Ref.get(ref)).get(id)
                if (stored === undefined) return yield* new EgsNotFound({ id, message: "missing" })
                const { value, head } = yield* f(stored.chain)
                yield* Effect.yieldNow
                yield* Ref.update(ref, (m) => m.set(id, new Record({ ...stored, chain: head, version: stored.version + 1 })))
                return value
              })
          })
        })
      )
      const error = yield* Effect.flip(Store.conformance(racy))
      assert.strictEqual(error._tag, "ConformanceError")
      if (error._tag === "ConformanceError") {
        assert.strictEqual(error.step, "concurrent advance")
        assert.include(error.message, "distinct ICVs")
      }
    }))
})

describe("encryption at rest", () => {
  const key = Redacted.make("0123456789abcdef".repeat(4))

  it.effect("file: secrets are not in the file, and come back", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const layer = Store.layerFile({ dir, encryptionKey: key }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.gen(function*() {
        const store = yield* EgsStore
        yield* store.save(record("e1"))
        const got = yield* store.get("e1")
        assert.strictEqual(Option.isSome(got) && Redacted.value((got.value.production as any).secret), "PCSID-SECRET-VALUE")
      }).pipe(Effect.provide(layer))
      const raw = readFileSync(join(dir, "e1.json"), "utf8")
      for (const secret of ["PEM-PRIVATE-KEY-MATERIAL", "CCSID-SECRET-VALUE", "PCSID-SECRET-VALUE"]) {
        assert.notInclude(raw, secret)
      }
      assert.include(raw, "enc:v1:")
      assert.include(raw, "399999999900003") // non-secret fields stay readable
    }))

  it.effect("file: wrong key, or no key, fails loudly", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const open = (encryptionKey?: Redacted.Redacted<string>) =>
        Store.layerFile({ dir, ...(encryptionKey === undefined ? {} : { encryptionKey }) }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.flatMap(EgsStore, (s) => s.save(record("e2"))).pipe(Effect.provide(open(key)))
      const wrong = yield* Effect.flip(Effect.flatMap(EgsStore, (s) => s.get("e2")).pipe(Effect.provide(open(Redacted.make("f".repeat(64))))))
      assert.strictEqual(wrong._tag, "EgsStoreError")
      assert.include(wrong.message, "decrypt")
      const none = yield* Effect.flip(Effect.flatMap(EgsStore, (s) => s.get("e2")).pipe(Effect.provide(open())))
      assert.include(none.message, "no encryptionKey")
    }))

  it.effect("file: a ciphertext moved to another record does not decrypt (bound to id and field)", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const layer = Store.layerFile({ dir, encryptionKey: key }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.flatMap(EgsStore, (s) => Effect.andThen(s.save(record("src")), s.save(record("dst")))).pipe(Effect.provide(layer))
      const src = JSON.parse(readFileSync(join(dir, "src.json"), "utf8"))
      const dst = JSON.parse(readFileSync(join(dir, "dst.json"), "utf8"))
      dst.production.secret = src.production.secret
      writeFileSync(join(dir, "dst.json"), JSON.stringify(dst))
      const error = yield* Effect.flip(Effect.flatMap(EgsStore, (s) => s.get("dst")).pipe(Effect.provide(layer)))
      assert.include(error.message, "decrypt")
    }))

  it.effect("sql: the row holds no plaintext secret", () =>
    Effect.gen(function*() {
      yield* Effect.gen(function*() {
        const store = yield* EgsStore
        const sql = yield* SqlClient.SqlClient
        yield* store.save(record("s1"))
        const rows = yield* sql<{ record: string }>`SELECT record FROM zatca_egs WHERE id = ${"s1"}`
        const raw = rows[0]!.record
        for (const secret of ["PEM-PRIVATE-KEY-MATERIAL", "CCSID-SECRET-VALUE", "PCSID-SECRET-VALUE"]) {
          assert.notInclude(raw, secret)
        }
        const got = yield* store.get("s1")
        assert.strictEqual(Option.isSome(got) && Redacted.value((got.value.compliance as any).secret), "CCSID-SECRET-VALUE")
      }).pipe(Effect.provide(Layer.provideMerge(Store.layerSql({ encryptionKey: key }), sqliteClient)))
    }))

  it.effect("rejects a key that is not 32 bytes", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(Effect.flatMap(EgsStore, (s) => s.list()).pipe(
        Effect.provide(Store.layerFile({ dir: tempDir(), encryptionKey: Redacted.make("too-short") }).pipe(Layer.provide(NodeFileSystem.layer)))
      ))
      assert.include(error.message, "32 bytes")
    }))
})

describe("file store, shared directory", () => {
  it.live("two stores on one directory never hand out the same ICV", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const open = () => Store.layerFile({ dir }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.flatMap(EgsStore, (s) => s.save(record("shared"))).pipe(Effect.provide(open()))
      const batch = (n: number) =>
        Effect.all(Array.from({ length: n }, () => advanceOnce("shared")), { concurrency: "unbounded" }).pipe(Effect.provide(open()))
      const [a, b] = yield* Effect.all([batch(25), batch(25)], { concurrency: 2 })
      const icvs = [...a, ...b].sort((x, y) => x - y)
      assert.deepStrictEqual(icvs, Array.from({ length: 50 }, (_, i) => i + 1))
      assert.deepStrictEqual(readdirSync(dir).sort(), ["shared.json"]) // no temp or lock files left behind
    }))

  it.live("a fresh lock held by another process times out with an actionable error", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const layer = Store.layerFile({ dir, lockTimeout: "200 millis" }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.flatMap(EgsStore, (s) => s.save(record("busy"))).pipe(Effect.provide(layer))
      writeFileSync(join(dir, "busy.lock"), "{}")
      const error = yield* Effect.flip(advanceOnce("busy").pipe(Effect.provide(layer)))
      assert.strictEqual(error._tag, "EgsStoreError")
      assert.include(error.message, "delete the lock file")
    }))

  it.live("a lock left by a crashed process is taken over", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const layer = Store.layerFile({ dir, lockStaleAfter: "30 seconds" }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.flatMap(EgsStore, (s) => s.save(record("crashed"))).pipe(Effect.provide(layer))
      const lock = join(dir, "crashed.lock")
      writeFileSync(lock, "{}")
      const old = new Date(Date.now() - 10 * 60_000)
      utimesSync(lock, old, old)
      assert.strictEqual(yield* advanceOnce("crashed").pipe(Effect.provide(layer)), 1)
      assert.deepStrictEqual(readdirSync(dir).sort(), ["crashed.json"])
    }))

  it.live("a slow holder keeps its lock: a second store waits past lockStaleAfter and never reuses the ICV", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const open = () => Store.layerFile({ dir, lockStaleAfter: "200 millis" }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.flatMap(EgsStore, (s) => s.save(record("slow"))).pipe(Effect.provide(open()))
      const slow = Effect.flatMap(EgsStore, (store) =>
        store.advance("slow", (head) =>
          Effect.sleep("600 millis").pipe(
            Effect.as({ value: head.icv + 1, head: { icv: head.icv + 1, hash: "by-a" } })
          ))).pipe(Effect.provide(open()))
      const other = Effect.sleep("50 millis").pipe(Effect.andThen(advanceOnce("slow")), Effect.provide(open()))
      const [a, b] = yield* Effect.all([slow, other], { concurrency: 2 })
      assert.deepStrictEqual([a, b], [1, 2])
      const final = yield* Effect.flatMap(EgsStore, (s) => s.get("slow")).pipe(Effect.provide(open()))
      assert.strictEqual(Option.getOrThrow(final).chain.icv, 2)
      assert.deepStrictEqual(readdirSync(dir).sort(), ["slow.json"])
    }))

  it.live("a holder that stopped refreshing its lock (dead) is still taken over after lockStaleAfter", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const layer = Store.layerFile({ dir, lockStaleAfter: "200 millis" }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.flatMap(EgsStore, (s) => s.save(record("dead"))).pipe(Effect.provide(layer))
      writeFileSync(join(dir, "dead.lock"), JSON.stringify({ token: "dead-holder", at: "2026-01-01T00:00:00.000Z" }))
      assert.strictEqual(yield* advanceOnce("dead").pipe(Effect.provide(layer)), 1)
      assert.deepStrictEqual(readdirSync(dir).sort(), ["dead.json"])
    }))

  it.live("release never deletes a lock that belongs to another holder", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const layer = Store.layerFile({ dir }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.flatMap(EgsStore, (s) => s.save(record("taken"))).pipe(Effect.provide(layer))
      const lock = join(dir, "taken.lock")
      const theirs = JSON.stringify({ token: "someone-else", at: "2026-01-01T00:00:00.000Z" })
      // Our lock is replaced by another holder's while we work (as if it had been taken over).
      const result = yield* Effect.flatMap(EgsStore, (store) =>
        store.advance("taken", (head) =>
          Effect.sync(() => writeFileSync(lock, theirs)).pipe(
            Effect.as({ value: head.icv + 1, head: { icv: head.icv + 1, hash: "h" } })
          ))).pipe(Effect.provide(layer))
      assert.strictEqual(result, 1)
      assert.strictEqual(readFileSync(lock, "utf8"), theirs)
    }))

  it.live("a record file that is not a record fails with EgsStoreError instead of crashing", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const layer = Store.layerFile({ dir }).pipe(Layer.provide(NodeFileSystem.layer))
      for (const [id, content] of [["null", "null"], ["array", "[]"], ["number", "5"], ["holes", '{"id":"holes","key":null,"production":null}']] as const) {
        writeFileSync(join(dir, `${id}.json`), content)
        const error = yield* Effect.flip(Effect.flatMap(EgsStore, (s) => s.get(id)).pipe(Effect.provide(layer)))
        assert.strictEqual(error._tag, "EgsStoreError")
      }
    }))

  it.live("ids with path characters stay inside the directory", () =>
    Effect.gen(function*() {
      const dir = tempDir()
      const layer = Store.layerFile({ dir }).pipe(Layer.provide(NodeFileSystem.layer))
      yield* Effect.flatMap(EgsStore, (s) => s.save(record("../../evil/id"))).pipe(Effect.provide(layer))
      assert.deepStrictEqual(readdirSync(dir), ["..%2F..%2Fevil%2Fid.json"])
    }))
})

describe("sql store", () => {
  it.effect("rejects a table name that is not an identifier", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(
        Effect.flatMap(EgsStore, (s) => s.list()).pipe(Effect.provide(Store.layerSql({ table: "x; DROP TABLE y" }).pipe(Layer.provide(sqliteClient))))
      )
      assert.include(error.message, "invalid table name")
    }))

  it.effect.each([
    ["clickhouse", "clickhouse", "pg"],
    ["Cloudflare D1", "sqlite", "d1"]
  ] as const)("refuses %s when the layer is built: no atomic advance there", ([, dialect, driver]) =>
    Effect.gen(function*() {
      const fake = {
        driver,
        onDialectOrElse: (cases: { readonly orElse: () => unknown } & { readonly [key: string]: (() => unknown) | undefined }) =>
          (cases[dialect] ?? cases.orElse)()
      } as unknown as SqlClient.SqlClient
      const layer = Store.layerSql().pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, fake)))
      const error = yield* Effect.flip(Layer.build(layer).pipe(Effect.scoped))
      assert.strictEqual(error._tag, "EgsStoreError")
      assert.include(error.message, "custom EgsStore")
    }))

  it.effect("a custom table works", () =>
    Effect.gen(function*() {
      const layer = Store.layerSql({ table: "my_egs" }).pipe(
        Layer.provideMerge(Layer.effectDiscard(Effect.flatMap(SqlClient.SqlClient, () => Store.createTable("my_egs"))).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" }))
        ))
      )
      yield* Store.conformance(layer)
    }))

  it.effect("migrations are idempotent", () =>
    Effect.gen(function*() {
      yield* Effect.gen(function*() {
        yield* Store.createTable()
        yield* Store.createTable()
      }).pipe(Effect.provide(sqliteClient))
    }))
})
