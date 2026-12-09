/**
 * Measures warm validation time per invoice over the official samples.
 *
 *   bun scripts/bench-validation.ts        (or any TS runner that resolves ".js" imports to ".ts")
 */
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { load, validateSync } from "../src/Validation/index.js"

await load()

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".xml") ? [join(dir, e.name)] : []
  )

const xmls = walk("test/fixtures/sdk").map((f) => readFileSync(f, "utf8"))
const start = performance.now()
validateSync(xmls[0]!)
console.log(`cold (first call, schema + rules compile): ${(performance.now() - start).toFixed(0)} ms`)
for (const xml of xmls) validateSync(xml) // warm up
const times: number[] = []
for (let round = 0; round < 5; round++) {
  for (const xml of xmls) {
    const t = performance.now()
    validateSync(xml)
    times.push(performance.now() - t)
  }
}
times.sort((a, b) => a - b)
const pct = (p: number) => times[Math.min(times.length - 1, Math.floor(times.length * p))]!.toFixed(1)
console.log(`warm over ${times.length} runs: median ${pct(0.5)} ms, p95 ${pct(0.95)} ms, max ${times[times.length - 1]!.toFixed(1)} ms`)
