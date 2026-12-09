/**
 * Runs the official ZATCA SDK (Java 11) as an oracle over the validation corpus and stores
 * the normalised results (rule ids + severity per stage) as committed fixtures.
 *
 *   node --experimental-strip-types scripts/oracle-validation.ts [--only <id>,<id>]
 *
 * `--only a,b` re-runs just those mutation ids and merges them into the stored results.
 * Environment: SDK_DIR (default internal/zatca/official/sdk/zatca-einvoicing-sdk-Java-238-R3.4.8),
 * JAVA_HOME (default /home/linuxbrew/.linuxbrew/opt/openjdk@11), JOBS (default 4).
 *
 * Writes test/fixtures/validation/oracle/{samples,mutations}.json and, for the crypto-stage
 * cases, test/fixtures/validation/stages/<name>.{xml,json}.
 */
import { execFile } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { applyEdits, type Mutation } from "./lib/mutate.ts"

const sdkSrc = resolve(process.env["SDK_DIR"] ?? "internal/zatca/official/sdk/zatca-einvoicing-sdk-Java-238-R3.4.8")
const java = join(process.env["JAVA_HOME"] ?? "/home/linuxbrew/.linuxbrew/opt/openjdk@11", "bin/java")
const jobs = Number(process.env["JOBS"] ?? 4)
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1]!.split(",") : undefined
const samplesDir = resolve("test/fixtures/sdk")
const outDir = resolve("test/fixtures/validation")

/** One SDK stage result. */
interface StageResult {
  result: "PASSED" | "FAILED"
  errors: Array<{ code: string; message: string }>
  warnings: Array<{ code: string; message: string }>
}
type Stages = Partial<Record<"XSD" | "EN" | "KSA" | "QR" | "SIGNATURE" | "PIH", StageResult>>

// Private copy of the SDK with the Windows paths of config.json rewritten.
const sdk = mkdtempSync(join(tmpdir(), "zatca-sdk-"))
cpSync(sdkSrc, sdk, { recursive: true })
const configPath = join(sdk, "Configuration/config.json")
const config = readFileSync(configPath, "utf8").replace(/^\uFEFF/, "")
writeFileSync(
  configPath,
  config
    .replaceAll("C:\\\\SDK\\\\zatca-einvoicing-sdk-Java-238-R3.4.8", sdk)
    .replaceAll("\\\\", "/")
    .replaceAll("Rules/schematrons", "Rules/Schematrons")
)
const jar = join(sdk, "Apps/zatca-einvoicing-sdk-238-R3.4.8.jar")

const parse = (output: string): { global: string; stages: Stages } => {
  const stages: Stages = {}
  const lines: string[] = []
  for (const raw of output.split("\n")) {
    if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d+ \[/.test(raw)) lines.push(raw)
    else if (lines.length > 0 && raw.trim() !== "") lines[lines.length - 1] += `\n${raw}`
  }
  let current: { stage: keyof Stages; kind: "errors" | "warnings" } | undefined
  let global = "UNKNOWN"
  for (const line of lines) {
    const msg = line.replace(/^\S+ \S+ \[\w+\] \S+ - /, "")
    const res = /^\[(XSD|EN|KSA|QR|SIGNATURE|PIH)\] validation result : (PASSED|FAILED)/.exec(msg)
    if (res !== null) {
      const stage = res[1] as keyof Stages
      stages[stage] = { result: res[2] as "PASSED" | "FAILED", errors: [], warnings: [] }
      continue
    }
    const section = /^(xsd|en|ksa|qr|signature|pih) validation (errors|warnings) :/.exec(msg)
    if (section !== null) {
      current = { stage: section[1]!.toUpperCase() as keyof Stages, kind: section[2] as "errors" | "warnings" }
      continue
    }
    const code = /^CODE : (.*?), MESSAGE : ([\s\S]*)$/.exec(msg)
    if (code !== null && current !== undefined) {
      const target = stages[current.stage] ?? (stages[current.stage] = { result: "FAILED", errors: [], warnings: [] })
      target[current.kind].push({ code: code[1]!.trim(), message: code[2]!.trim() })
      continue
    }
    const g = /GLOBAL VALIDATION RESULT = (\w+)/.exec(msg)
    if (g !== null) global = g[1]!
  }
  return { global, stages }
}

const runSdk = (file: string): Promise<{ global: string; stages: Stages }> =>
  new Promise((done, fail) => {
    execFile(
      java,
      ["-jar", jar, "-config", configPath, "-validate", "-invoice", file],
      {
        env: { ...process.env, FATOORA_HOME: join(sdk, "Apps"), SDK_CONFIG: configPath },
        maxBuffer: 64 * 1024 * 1024,
        cwd: sdk
      },
      (error, stdout, stderr) => {
        const out = `${stdout}\n${stderr}`
        if (!out.includes("GLOBAL VALIDATION RESULT")) fail(new Error(`SDK produced no result for ${file}: ${error?.message ?? ""}\n${out.slice(0, 500)}`))
        else done(parse(out))
      }
    )
  })

/** Runs `fn` over `items` with at most `jobs` in flight. */
const pool = async <A, B>(items: ReadonlyArray<A>, fn: (a: A) => Promise<B>): Promise<B[]> => {
  const out = new Array<B>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(jobs, items.length) }, async () => {
      for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!)
    })
  )
  return out
}

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".xml") ? [join(dir, e.name)] : []
  )

/** Compact form kept in the committed oracle files: rule ids by severity, plus messages for debugging. */
const compact = (r: { global: string; stages: Stages }) => ({
  global: r.global,
  stages: Object.fromEntries(
    Object.entries(r.stages).map(([stage, s]) => [
      stage,
      {
        result: s!.result,
        errors: s!.errors.map((e) => e.code).sort(),
        warnings: s!.warnings.map((w) => w.code).sort()
      }
    ])
  )
})

const tmp = mkdtempSync(join(tmpdir(), "zatca-oracle-"))
try {
  // 1. The 19 official samples.
  const samples = walk(samplesDir).sort()
  const sampleResults = await pool(samples, async (f) => [relative(samplesDir, f), compact(await runSdk(f))] as const)
  writeFileSync(join(outDir, "oracle/samples.json"), `${JSON.stringify(Object.fromEntries(sampleResults), null, 1)}\n`)
  console.log(`samples: ${samples.length}`)

  // 2. The mutation corpus (rule parity).
  const mutations: Mutation[] = JSON.parse(readFileSync(join(outDir, "mutations.json"), "utf8"))
  const selected = mutations.filter((m) => only === undefined || only.some((o) => m.id === o))
  for (const m of mutations) applyEdits(readFileSync(join(samplesDir, m.sample), "utf8"), m.edits) // fail fast on a bad edit
  const mutationResults = await pool(selected, async (m, ) => {
    const key = `${m.id}@${mutations.filter((x) => x.id === m.id).indexOf(m)}`
    const xml = applyEdits(readFileSync(join(samplesDir, m.sample), "utf8"), m.edits)
    const file = join(tmp, `${key.replace(/[^\w.-]/g, "_")}.xml`)
    writeFileSync(file, xml)
    return [key, compact(await runSdk(file))] as const
  })
  const mutationFile = join(outDir, "oracle/mutations.json")
  const previous = only === undefined ? {} : JSON.parse(readFileSync(mutationFile, "utf8"))
  writeFileSync(mutationFile, `${JSON.stringify({ ...previous, ...Object.fromEntries(mutationResults) }, null, 1)}\n`)
  console.log(`mutations: ${selected.length}`)

  // 3. Crypto-stage cases (tampered signature / QR / PIH): full messages for the later slice.
  const stageCases: Array<Mutation & { name: string }> = JSON.parse(readFileSync(join(outDir, "stage-mutations.json"), "utf8"))
  mkdirSync(join(outDir, "stages"), { recursive: true })
  await pool(stageCases, async (c) => {
    const xml = applyEdits(readFileSync(join(samplesDir, c.sample), "utf8"), c.edits)
    const file = join(tmp, `${c.name}.xml`)
    writeFileSync(file, xml)
    const result = await runSdk(file)
    writeFileSync(join(outDir, "stages", `${c.name}.xml`), xml)
    writeFileSync(
      join(outDir, "stages", `${c.name}.json`),
      `${JSON.stringify({ name: c.name, sample: c.sample, note: c.note, edits: c.edits, ...result }, null, 1)}\n`
    )
  })
  console.log(`stage cases: ${stageCases.length}`)
} finally {
  rmSync(tmp, { recursive: true, force: true })
  rmSync(sdk, { recursive: true, force: true })
}
