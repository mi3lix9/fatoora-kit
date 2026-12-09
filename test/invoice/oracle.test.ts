import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import * as Invoice from "../../src/Invoice/index.js"
import { cases, PIH_SEED } from "./cases.js"

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "invoice")

/** The SDK also warns BR-KSA-98 on every simplified invoice: "report within 24 hours". */
const ALWAYS_ALLOWED = ["BR-KSA-98"]

describe("SDK oracle goldens (regenerate with `bun scripts/oracle-invoice.ts`)", () => {
  for (const entry of cases) {
    describe(entry.name, () => {
      it.effect("the golden XML is what Invoice.toXml writes today", () =>
        Effect.gen(function*() {
          const base = yield* Invoice.make({ kind: entry.kind, ...entry.input } as Invoice.MakeInput)
          const info = new Invoice.Info({ ...base, icv: entry.icv, pih: PIH_SEED })
          expect(Invoice.toXml(info)).toBe(readFileSync(join(FIXTURES, `${entry.name}.xml`), "utf8"))
        }))

      it("the SDK signed it and passed XSD, EN and KSA with no errors", () => {
        const file = join(FIXTURES, "oracle", `${entry.name}.txt`)
        expect(existsSync(file)).toBe(true)
        const lines = readFileSync(file, "utf8").split("\n")
        expect(lines).toContain("sign: OK")
        expect(lines).toContain("RESULT: PASSED")
        for (const stage of ["XSD", "EN", "KSA", "PIH"]) {
          expect(lines.some((line) => line.endsWith(`[${stage}] validation result : PASSED`))).toBe(true)
        }
        expect(lines.filter((line) => line.startsWith("[ERROR]") && line.includes("CODE :"))).toEqual([])
        const warned = lines.flatMap((line) => /\[WARN\].*CODE : ([A-Za-z0-9-]+),/.exec(line)?.[1] ?? [])
        expect(warned.filter((code) => ![...ALWAYS_ALLOWED, ...(entry.warnings ?? [])].includes(code))).toEqual([])
      })
    })
  }
})
