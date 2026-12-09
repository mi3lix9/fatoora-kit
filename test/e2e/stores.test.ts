import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import * as Egs from "../../src/Egs/index.js"
import { layer as testLayer } from "../../src/Testing/index.js"
import { fileLayer, sqliteLayer, tempDir } from "../io/stores.js"
import { egsInput, onboarded, simplified, standard } from "./helpers.js"

const flow = Effect.gen(function*() {
  const egs = yield* onboarded("egs-1")
  const other = yield* Egs.make(egsInput("egs-2", ["simplified"]))
  const first = yield* egs.sign(yield* simplified("INV-1"))
  const second = yield* egs.sign(yield* standard("INV-2"))
  assert.strictEqual((yield* egs.submit(first)).status, "REPORTED")
  assert.strictEqual((yield* egs.submit(second)).status, "CLEARED")
  assert.strictEqual(second.invoice.pih, first.hash)
  assert.deepStrictEqual((yield* egs.status).chain, { icv: 2, hash: second.hash })
  assert.deepStrictEqual((yield* other.status).chain.icv, 0)
  assert.deepStrictEqual((yield* Egs.list()).map((h) => h.id), ["egs-1", "egs-2"])
  assert.deepStrictEqual((yield* Egs.list({ vatNumber: "399999999900003", env: "sandbox" })).map((h) => h.id), ["egs-1", "egs-2"])
  // 10 concurrent signs through the store's lock.
  const infos = yield* Effect.all(Array.from({ length: 10 }, (_, n) => simplified(`C-${n}`)))
  const signed = yield* Effect.all(infos.map((info) => egs.sign(info)), { concurrency: "unbounded" })
  assert.deepStrictEqual(signed.map((s) => s.invoice.icv).sort((a, b) => a! - b!), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  assert.strictEqual((yield* egs.status).chain.icv, 12)
  yield* Egs.remove("egs-2")
  assert.deepStrictEqual((yield* Egs.list()).map((h) => h.id), ["egs-1"])
})

describe("the same flow on every store", () => {
  it.effect("memory", () => flow.pipe(Effect.provide(testLayer())))
  it.effect("file", () => flow.pipe(Effect.provide(testLayer({ store: fileLayer({ dir: tempDir() }) }))))
  it.effect("file, encrypted", () =>
    Effect.gen(function*() {
      const { generateEncryptionKey } = yield* Effect.promise(() => import("../../src/EgsStore/index.js"))
      const encryptionKey = yield* generateEncryptionKey
      yield* flow.pipe(Effect.provide(testLayer({ store: fileLayer({ dir: tempDir(), encryptionKey }) })))
    }))
  it.effect("sqlite", () => flow.pipe(Effect.provide(testLayer({ store: sqliteLayer() }))))
})
