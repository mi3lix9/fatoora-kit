import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import * as Invoice from "../../src/Invoice/index.js"
import { canonicalLines, diff } from "./canonical.js"
import { PIH_SEED, samples } from "./samples.js"

const SDK = join(import.meta.dirname, "..", "fixtures", "sdk")
const sample = (file: string): string => readFileSync(join(SDK, file), "utf8")

const build = (entry: (typeof samples)[number]) =>
  Invoice.make({ kind: entry.kind, ...entry.input } as Invoice.MakeInput).pipe(
    Effect.map((info) => new Invoice.Info({ ...info, icv: entry.icv, pih: PIH_SEED }))
  )

describe("official SDK samples", () => {
  it("covers all 19 samples", () => {
    expect(samples).toHaveLength(19)
    expect(new Set(samples.map((entry) => entry.file)).size).toBe(19)
  })

  for (const entry of samples) {
    describe(entry.file, () => {
      const official = canonicalLines(sample(entry.file))
      const quirks = entry.quirks ?? []
      const expected = {
        onlyInSample: quirks.flatMap((quirk) => quirk.sample),
        onlyInOurs: quirks.flatMap((quirk) => quirk.ours)
      }

      it.effect("Input -> build -> toXml equals the sample, except its listed quirks", () =>
        Effect.gen(function*() {
          const info = yield* build(entry)
          expect(diff(official, canonicalLines(Invoice.toXml(info)))).toEqual(expected)
        }))

      it.effect("parse(sample) -> toXml equals the sample, except its listed quirks", () =>
        Effect.gen(function*() {
          const parsed = yield* Invoice.parse(sample(entry.file))
          const result = diff(official, canonicalLines(Invoice.toXml(parsed)))
          // Parsing keeps the sample's own (quirky) line amounts, so nothing differs.
          expect(result).toEqual({ onlyInSample: [], onlyInOurs: [] })
        }))
    })
  }
})
