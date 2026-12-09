/**
 * Runs every invoice case through the official ZATCA Java SDK (R3.4.8) and
 * records the results as golden fixtures, so CI needs no Java:
 *
 *   test/fixtures/invoice/<case>.xml          unsigned XML written by Invoice.toXml
 *   test/fixtures/invoice/oracle/<case>.txt   `fatoora -sign` then `fatoora -validate` output
 *
 * Usage (needs Java 11; Java 16+ cannot verify secp256k1 signatures):
 *
 *   bun scripts/oracle-invoice.ts [name-filter]
 *
 * Environment:
 *   ZATCA_SDK_DIR  the unpacked zatca-einvoicing-sdk-Java-238-R3.4.8 folder
 *                  (default: internal/zatca/official/sdk/... in this repo or the main checkout)
 *   JAVA11_HOME    a Java 11 home (default: /home/linuxbrew/.linuxbrew/opt/openjdk@11)
 *
 * The SDK is copied to a temp folder and its config paths rewritten; the
 * original is never touched.
 */
import { spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import * as Invoice from "../src/Invoice/index.js"
import { type Case, cases, PIH_SEED } from "../test/invoice/cases.js"

const root = resolve(import.meta.dirname, "..")
const SDK_NAME = "zatca-einvoicing-sdk-Java-238-R3.4.8"
const sdkSource = [
  process.env.ZATCA_SDK_DIR,
  join(root, "internal/zatca/official/sdk", SDK_NAME),
  `/home/agent/.t3/projects/zatca-effect/internal/zatca/official/sdk/${SDK_NAME}`
].find((candidate) => candidate !== undefined && existsSync(candidate))
if (sdkSource === undefined) throw new Error("SDK not found: set ZATCA_SDK_DIR")
const javaHome = process.env.JAVA11_HOME ?? "/home/linuxbrew/.linuxbrew/opt/openjdk@11"

const work = mkdtempSync(join(tmpdir(), "zatca-oracle-"))
const sdk = join(work, "sdk")
cpSync(sdkSource, sdk, { recursive: true })
const config = readFileSync(join(sdk, "Configuration/config.json"), "utf8")
  .replaceAll(`C:\\\\SDK\\\\${SDK_NAME}`, sdk)
  .replaceAll("\\\\", "/")
writeFileSync(join(sdk, "Configuration/config.json"), config)
if (!existsSync(join(sdk, "Data/Rules/schematrons"))) symlinkSync("Schematrons", join(sdk, "Data/Rules/schematrons"))

const env = {
  ...process.env,
  JAVA_HOME: javaHome,
  PATH: `${javaHome}/bin:${process.env.PATH ?? ""}`,
  FATOORA_HOME: join(sdk, "Apps"),
  SDK_CONFIG: join(sdk, "Configuration/config.json")
}

const run = (args: ReadonlyArray<string>): Promise<{ code: number; out: string }> =>
  new Promise((done) => {
    const child = spawn(join(sdk, "Apps/fatoora"), [...args], { env, cwd: work })
    let out = ""
    child.stdout.on("data", (chunk) => (out += String(chunk)))
    child.stderr.on("data", (chunk) => (out += String(chunk)))
    child.on("close", (code) => done({ code: code ?? 1, out }))
  })

/** Drops the banner and the timestamps, keeping the stable log lines. */
const normalize = (output: string): Array<string> =>
  output
    .split("\n")
    .filter((line) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d+ \[/.test(line))
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d+ /, "").replace(/\s+$/, ""))
    .filter((line) => !line.includes("INVOICE HASH"))

const outDir = join(root, "test/fixtures/invoice")
mkdirSync(join(outDir, "oracle"), { recursive: true })

const runCase = async (entry: Case): Promise<{ name: string; passed: boolean }> => {
  const base = await Effect.runPromise(Invoice.make({ kind: entry.kind, ...entry.input } as Invoice.MakeInput))
  const info = new Invoice.Info({ ...base, icv: entry.icv, pih: PIH_SEED })
  const xml = Invoice.toXml(info)
  writeFileSync(join(outDir, `${entry.name}.xml`), xml)

  const unsigned = join(work, `${entry.name}.unsigned.xml`)
  const signed = join(work, `${entry.name}.signed.xml`)
  writeFileSync(unsigned, xml)
  const sign = await run(["-sign", "-invoice", unsigned, "-signedInvoice", signed])
  const signLines = normalize(sign.out)
  const signedOk = existsSync(signed) && signLines.some((line) => line.includes("signed successfully"))
  let validateLines: Array<string> = []
  if (signedOk) validateLines = normalize((await run(["-validate", "-invoice", signed])).out)
  const passed = signedOk && validateLines.some((line) => line.includes("GLOBAL VALIDATION RESULT = PASSED"))
  const report = [
    `case: ${entry.name}`,
    `kind: ${entry.kind}`,
    `sign: ${signedOk ? "OK" : "FAILED"}`,
    ...(signedOk ? [] : signLines),
    ...validateLines,
    `RESULT: ${passed ? "PASSED" : "FAILED"}`
  ]
  writeFileSync(join(outDir, "oracle", `${entry.name}.txt`), `${report.join("\n")}\n`)
  return { name: entry.name, passed }
}

const filter = process.argv[2]
const selected = cases.filter((entry) => filter === undefined || entry.name.includes(filter))
const results: Array<{ name: string; passed: boolean }> = []
const queue = [...selected]
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
      const result = await runCase(entry)
      results.push(result)
      console.log(`${result.passed ? "PASS" : "FAIL"} ${result.name}`)
    }
  })
)
rmSync(work, { recursive: true, force: true })
const failed = results.filter((result) => !result.passed)
console.log(`\n${results.length - failed.length}/${results.length} passed the SDK`)
if (failed.length > 0) process.exit(1)
