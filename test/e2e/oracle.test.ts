import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Egs } from "../../src/index.js"
import { layer as testLayer } from "../../src/Testing/index.js"
import { ORACLE_ID, oracleInvoices } from "./oracleCases.js"

const fixtures = join(import.meta.dirname, "../fixtures/e2e")

describe("SDK oracle: invoices signed by egs.sign pass the official validator", () => {
  it.effect("the ten invoices equal the goldens byte for byte and the recorded SDK output has every stage PASSED", () =>
    Effect.gen(function*() {
      const invoices = yield* oracleInvoices
      assert.lengthOf(invoices, 10)
      for (const [name, signed] of invoices) {
        assert.strictEqual(signed.xml, readFileSync(join(fixtures, `${name}.xml`), "utf8"), `${name}: XML differs from the golden`)
        const report = readFileSync(join(fixtures, "oracle", `${name}.txt`), "utf8")
        const stages = report.split("\n").filter((line) => /validation result :/.test(line))
        assert.isAtLeast(stages.length, 4, `${name}: SDK stages`)
        for (const line of stages) assert.match(line, /: PASSED$/, `${name}: ${line}`)
        assert.include(report, "GLOBAL VALIDATION RESULT = PASSED")
        assert.include(report, "RESULT: PASSED")
        assert.notInclude(report, "[ERROR]")
      }
    }).pipe(Effect.provide(testLayer())))

  it.effect("our own checks agree with the SDK on the same invoices, and the chain is continuous", () =>
    Effect.gen(function*() {
      const invoices = yield* oracleInvoices
      const egs = yield* Egs.load(ORACLE_ID)
      let previous: string | undefined
      for (const [name, signed] of invoices) {
        const report = yield* egs.check(signed, previous === undefined ? {} : { previousHash: previous })
        assert.deepStrictEqual(report.errors, [], name)
        previous = signed.hash
      }
      assert.deepStrictEqual(
        invoices.map(([, signed]) => signed.invoice.icv),
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
      )
    }).pipe(Effect.provide(testLayer())))
})
