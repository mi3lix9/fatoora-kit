import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { INITIAL_PIH } from "../../src/Egs/Record.js"
import { onboarded, simplified, standard, withZatca } from "./helpers.js"

describe("chain continuity", () => {
  it.effect("20 sequential signs: ICV 1..20, each PIH is the previous hash, the head is the last invoice", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = []
      for (let n = 1; n <= 20; n++) {
        signed.push(yield* egs.sign(n % 2 === 0 ? yield* standard(`INV-${n}`) : yield* simplified(`INV-${n}`)))
      }
      assert.deepStrictEqual(signed.map((s) => s.invoice.icv), Array.from({ length: 20 }, (_, i) => i + 1))
      assert.strictEqual(signed[0]!.invoice.pih, INITIAL_PIH)
      for (let n = 1; n < 20; n++) assert.strictEqual(signed[n]!.invoice.pih, signed[n - 1]!.hash)
      // The XML carries the same chain fields.
      assert.include(signed[19]!.xml, `<cbc:UUID>20</cbc:UUID>`)
      assert.include(signed[19]!.xml, signed[18]!.hash)
      assert.deepStrictEqual((yield* egs.status).chain, { icv: 20, hash: signed[19]!.hash })
      // Every one passes the local checks.
      for (const s of signed) assert.deepStrictEqual((yield* egs.check(s)).errors.filter((e) => e.category !== "PIH"), [])
    })))

  it.effect("50 concurrent signs: distinct consecutive ICVs and an unbroken PIH chain", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded()
      const invoices = []
      for (let n = 1; n <= 50; n++) invoices.push(yield* simplified(`C-${n}`))
      const signed = yield* Effect.all(invoices.map((info) => egs.sign(info)), { concurrency: "unbounded" })
      const byIcv = [...signed].sort((a, b) => a.invoice.icv! - b.invoice.icv!)
      assert.deepStrictEqual(byIcv.map((s) => s.invoice.icv), Array.from({ length: 50 }, (_, i) => i + 1))
      assert.strictEqual(byIcv[0]!.invoice.pih, INITIAL_PIH)
      for (let n = 1; n < 50; n++) assert.strictEqual(byIcv[n]!.invoice.pih, byIcv[n - 1]!.hash)
      assert.strictEqual(new Set(signed.map((s) => s.hash)).size, 50)
      assert.deepStrictEqual((yield* egs.status).chain, { icv: 50, hash: byIcv[49]!.hash })
    })))

  it.effect("a failed sign does not advance the chain", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded("egs-1", ["simplified"])
      const before = (yield* egs.status).chain
      const failure = yield* egs.sign(yield* standard("INV-S")).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "EgsNotReady")
      assert.deepStrictEqual((yield* egs.status).chain, before)
      assert.strictEqual((yield* egs.sign(yield* simplified("INV-OK"))).invoice.icv, 1)
    })))

  it.effect("a kind the EGS does not issue is EgsNotReady with a fix", () =>
    withZatca(Effect.gen(function*() {
      const egs = yield* onboarded("standard-only", ["standard"])
      const failure = yield* egs.sign(yield* simplified("INV-1")).pipe(Effect.flip)
      assert.strictEqual(failure._tag, "EgsNotReady")
      if (failure._tag === "EgsNotReady") {
        assert.match(failure.message, /standard.*cannot sign a simplified/)
        assert.match(failure.fix, /issues/)
      }
    })))
})
