/**
 * Write the proof PDFs to test/fixtures/pdf/generated/.
 *   bun scripts/pdf-samples.ts
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { Effect } from "effect"
import { scenarios } from "../test/pdf/scenarios.js"

const out = new URL("../test/fixtures/pdf/generated/", import.meta.url)
mkdirSync(out, { recursive: true })
for (const s of scenarios) {
  const bytes = await Effect.runPromise(s.run)
  writeFileSync(new URL(`${s.name}.pdf`, out), bytes)
  console.log(`${s.name}.pdf  ${bytes.length} bytes`)
}
