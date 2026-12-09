/**
 * Validate PDFs as PDF/A-3b with veraPDF (Docker) and write a summary.
 *
 *   bun scripts/verapdf.ts [pdf-dir] [summary-file]
 *
 * Defaults: test/fixtures/pdf/generated and test/fixtures/pdf/verapdf/summary.txt.
 * Exits 1 when any file is not compliant. Needs Docker; the unit tests do not.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const dir = resolve(process.argv[2] ?? `${root}/test/fixtures/pdf/generated`)
const summaryFile = resolve(process.argv[3] ?? `${root}/test/fixtures/pdf/verapdf/summary.txt`)
const IMAGE = "ghcr.io/verapdf/cli"
const FLAVOUR = "3b"

const files = readdirSync(dir).filter((f) => f.endsWith(".pdf")).sort()
const lines: Array<string> = []
let failed = 0

const version = execFileSync("docker", ["run", "--rm", IMAGE, "--version"], { encoding: "utf8" }).split("\n")[0]
lines.push(`veraPDF: ${version?.trim()}  (image ${IMAGE}, flavour PDF/A-${FLAVOUR})`)

for (const file of files) {
  const xml = execFileSync("docker", ["run", "--rm", "-v", `${dir}:/data:ro`, IMAGE, "--flavour", FLAVOUR, "--format", "xml", `/data/${file}`], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  })
  const compliant = /isCompliant="true"/.test(xml)
  const detail = /<details\s+([^>]*)>/.exec(xml)?.[1] ?? ""
  const num = (k: string) => /* attribute value */ new RegExp(`${k}="(\\d+)"`).exec(detail)?.[1] ?? "?"
  lines.push(
    `${compliant ? "PASS" : "FAIL"}  ${file}  PDF/A-${FLAVOUR}  rules passed ${num("passedRules")}, failed ${num("failedRules")}; checks passed ${num("passedChecks")}, failed ${num("failedChecks")}`
  )
  if (!compliant) {
    failed++
    for (const m of xml.matchAll(/<rule [^>]*clause="([^"]*)"[^>]*testNumber="(\d+)"[^>]*status="failed"[^>]*>\s*<description>([^<]*)<\/description>/g)) {
      lines.push(`      ${m[1]} test ${m[2]}: ${m[3]}`)
    }
  }
}

mkdirSync(dirname(summaryFile), { recursive: true })
writeFileSync(summaryFile, `${lines.join("\n")}\n`)
console.log(lines.join("\n"))
process.exit(failed === 0 ? 0 : 1)
