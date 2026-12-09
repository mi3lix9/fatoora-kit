import { it as effectIt } from "@effect/vitest"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import type { Issue } from "../../src/Errors.js"
import { XmlError } from "../../src/Errors.js"
import { fixFor } from "../../src/Validation/Fixes.js"
import { load, validate, validateSync, type Stage } from "../../src/Validation/index.js"
import { ksaRules } from "../../src/Validation/rules/ksa.generated.js"
import { formatNumber } from "../../src/Validation/rules/Engine.js"
import { mutationCases, sampleCases } from "./corpus.js"

const standard = sampleCases.find((c) => c.name.endsWith("Standard_Invoice.xml"))!.xml
const broken = mutationCases.find((c) => c.name === "BR-KSA-17@0")!.xml

describe("validate", () => {
  effectIt.effect("returns a clean report for an official sample", () =>
    Effect.gen(function*() {
      const report = yield* validate(standard)
      expect(report).toEqual({ valid: true, errors: [], warnings: [] })
    }))

  effectIt.effect("reports rule violations as values, with severity, xpath and fix", () =>
    Effect.gen(function*() {
      const report = yield* validate(broken)
      expect(report.valid).toBe(false)
      expect(report.errors).toContainEqual(
        expect.objectContaining({ code: "BR-KSA-17", category: "KSA", severity: "error", xpath: "/ubl:Invoice/cac:PaymentMeans", fix: expect.any(String) })
      )
    }))

  effectIt.effect("fails with XmlError on malformed XML or a non-invoice root", () =>
    Effect.gen(function*() {
      const malformed = yield* Effect.flip(validate("<Invoice><a></Invoice>"))
      const notInvoice = yield* Effect.flip(validate("<html/>"))
      expect(malformed).toBeInstanceOf(XmlError)
      expect(notInvoice).toBeInstanceOf(XmlError)
    }))

  effectIt.effect("runs only the requested stages", () =>
    Effect.gen(function*() {
      const onlyXsd = yield* validate(broken, { stages: ["XSD"] })
      expect(onlyXsd.valid).toBe(true) // BR-KSA-17 is a KSA rule
      const onlyKsa = yield* validate(broken, { stages: ["KSA"] })
      expect(onlyKsa.errors.map((e) => e.code)).toEqual(["BR-KSA-17"])
    }))

  effectIt.effect("merges extra stages (QR / SIGNATURE / PIH plug-ins) into the report", () =>
    Effect.gen(function*() {
      const issue: Issue = { code: "KSA-13", category: "PIH", severity: "error", message: "PIH is inValid" }
      const pih: Stage = { name: "PIH", run: () => Effect.succeed([issue]) }
      const report = yield* validate(standard, { extraStages: [pih] })
      expect(report.errors).toEqual([issue])
      const filtered = yield* validate(standard, { extraStages: [pih], stages: ["XSD", "EN", "KSA"] })
      expect(filtered.valid).toBe(true)
    }))

  it("validateSync agrees with validate", async () => {
    await load()
    expect(validateSync(broken).errors.map((e) => e.code)).toEqual(["BR-KSA-17"])
  })
})

describe("fix hints", () => {
  it("BR-KSA-25 asks for the buyer name; EDU/HEA stay allowed on simplified invoices (SDK: buyer name mandatory)", () => {
    const fix = fixFor("BR-KSA-25", "")
    expect(fix).toContain("buyer a name")
    expect(fix).not.toMatch(/do not use/i)
  })
  it("exist for every KSA rule", () => {
    const missing = ksaRules.modes
      .flatMap((m) => m.rules.flatMap((r) => r.asserts))
      .filter((a) => fixFor(a.id, a.message) === undefined)
      .map((a) => a.id)
    expect([...new Set(missing)]).toEqual([])
  })
})

describe("format-number (XSLT picture strings used by the schematrons)", () => {
  // Expected values were produced by Saxon (the SDK's XSLT processor): half-even on the shortest decimal form.
  it.each([
    [0.125, "0.00", "0.12"],
    [0.375, "0.00", "0.38"],
    [2.675, "0.00", "2.68"],
    [2.5, "0", "2"],
    [3.5, "0", "4"],
    [0.5, "#.00", ".50"],
    [0, "#.00", ".00"],
    [1234.5, "#.00", "1234.50"],
    [-1.005, "0.00", "-1.00"],
    [-0.001, "#.00", "-.00"],
    [1e-7, "0.00", "0.00"],
    [1e21, "0", "1000000000000000000000"]
  ])("format-number(%d, '%s') = %s", (value, picture, expected) => {
    expect(formatNumber(value, picture)).toBe(expected)
  })
})
