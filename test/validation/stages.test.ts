/**
 * Parity of the QR, SIGNATURE and PIH stages with the official SDK (R3.4.8) on the 21 tampered invoices
 * in `test/fixtures/validation/stages` (see its README). For every fixture and every stage the SDK ran:
 * the same pass/fail, and the same issue codes (errors and warnings apart).
 *
 * Two SDK behaviours are applied when selecting what to compare, because ours differs on purpose:
 * - the SDK runs QR and SIGNATURE only on simplified invoices; `egs.check` runs them on every invoice (stricter);
 * - the SDK compares the PIH with one configured value (`Data/PIH/pih.txt`); we pass that value as `previousHash`.
 *   It is the PIH of the untouched sample, so it is read from the fixture data.
 */
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { it } from "@effect/vitest"
import { Effect } from "effect"
import { describe, expect } from "vitest"
import { qrStage, signatureStage } from "../../src/Egs/Checks.js"
import { validate } from "../../src/Egs/Validate.js"
import type { Issue } from "../../src/Errors.js"
import { isSimplified } from "../../src/Qr/index.js"
import { parse } from "../../src/Xml/index.js"

const dir = join(import.meta.dirname, "..", "fixtures", "validation", "stages")
const read = (name: string) => readFileSync(join(dir, name), "utf8")

type StageName = "QR" | "SIGNATURE" | "PIH"
interface SdkStage {
  readonly result: "PASSED" | "FAILED"
  readonly errors: ReadonlyArray<{ readonly code: string }>
  readonly warnings: ReadonlyArray<{ readonly code: string }>
}
interface SdkResult {
  readonly name: string
  readonly stages: Readonly<Partial<Record<StageName, SdkStage>>>
}

const cases = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ name: f.replace(/\.json$/, ""), sdk: JSON.parse(read(f)) as SdkResult, xml: read(f.replace(/\.json$/, ".xml")) }))

/** The SDK's configured PIH equals the PIH of the untouched signed sample. */
const configuredPih = /<cbc:ID>PIH<\/cbc:ID>[\s\S]*?<cbc:EmbeddedDocumentBinaryObject[^>]*>\s*([^<\s]+)\s*</.exec(
  read("untouched-simplified.xml")
)![1]!

/** SDK exception class names (`NullPointerException`, ...) are Java artifacts, not rules. */
const sdkCodes = (issues: ReadonlyArray<{ readonly code: string }>) => issues.map((i) => i.code).filter((c) => !c.endsWith("Exception")).sort()
const ours = (issues: ReadonlyArray<Issue>, stage: StageName, severity: Issue["severity"]) =>
  issues.filter((i) => i.category === stage && i.severity === severity).map((i) => i.code).sort()

const run = (xml: string) =>
  validate(xml, { extraStages: [qrStage, signatureStage], previousHash: configuredPih })

describe("QR, SIGNATURE and PIH agree with the SDK on tampered invoices", () => {
  it("there are 21 fixtures", () => expect(cases).toHaveLength(21))

  for (const c of cases) {
    it.effect(c.name, () =>
      Effect.gen(function*() {
        const report = yield* run(c.xml)
        const issues = [...report.errors, ...report.warnings]
        const simplified = isSimplified(yield* parse(c.xml))
        // The SDK ran QR and SIGNATURE only for simplified invoices: compare what it ran.
        expect(Object.keys(c.sdk.stages).includes("QR")).toBe(simplified)
        for (const stage of ["QR", "SIGNATURE", "PIH"] as const) {
          const sdk = c.sdk.stages[stage]
          if (sdk === undefined) continue
          const errors = ours(issues, stage, "error")
          expect({ stage, passed: errors.length === 0 }).toEqual({ stage, passed: sdk.result === "PASSED" })
          expect({ stage, errors }).toEqual({ stage, errors: sdkCodes(sdk.errors) })
          expect({ stage, warnings: ours(issues, stage, "warning") }).toEqual({ stage, warnings: sdkCodes(sdk.warnings) })
        }
      }))
  }

  // Stricter than the SDK on purpose: it skips SIGNATURE (and QR) on standard invoices, we do not.
  it.effect("a standard invoice with a tampered signature value is rejected here although the SDK skips the stage", () =>
    Effect.gen(function*() {
      const c = cases.find((x) => x.name === "standard-signature-tampered")!
      expect(c.sdk.stages.SIGNATURE).toBeUndefined()
      const report = yield* run(c.xml)
      expect(ours([...report.errors], "SIGNATURE", "error")).toContain("signatureValue")
    }))
})
