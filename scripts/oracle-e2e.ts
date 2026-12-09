/**
 * Runs the ten invoices signed by `egs.sign` (with the SDK's own test
 * certificate and key) through the official ZATCA Java SDK (R3.4.8) and records
 * the results as golden fixtures, so CI needs no Java:
 *
 *   test/fixtures/e2e/<name>.xml          the signed XML `egs.sign` produced
 *   test/fixtures/e2e/oracle/<name>.txt   `fatoora -validate` output (stages and result)
 *
 * Usage (needs Java 11; Java 16+ cannot verify secp256k1 signatures):
 *
 *   bun scripts/oracle-e2e.ts
 *
 * Environment: ZATCA_SDK_DIR (the unpacked SDK folder) and JAVA11_HOME, as in
 * scripts/oracle-invoice.ts. The SDK is copied to a temp folder; the original
 * is never touched. Before each invoice its previous hash is written to the SDK's
 * pih.txt (the SDK has no chain, it compares the PIH with that file). Exits
 * non-zero unless every stage passes for every invoice.
 */
import { spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import { layer as testLayer } from "../src/Testing/index.js"
import { oracleInvoices } from "../test/e2e/oracleCases.js"

const root = resolve(import.meta.dirname, "..")
const SDK_NAME = "zatca-einvoicing-sdk-Java-238-R3.4.8"
const sdkSource = [
  process.env.ZATCA_SDK_DIR,
  join(root, "internal/zatca/official/sdk", SDK_NAME),
  `/home/agent/.t3/projects/zatca-effect/internal/zatca/official/sdk/${SDK_NAME}`
].find((candidate) => candidate !== undefined && existsSync(candidate))
if (sdkSource === undefined) throw new Error("SDK not found: set ZATCA_SDK_DIR")
const javaHome = process.env.JAVA11_HOME ?? "/home/linuxbrew/.linuxbrew/opt/openjdk@11"

const work = mkdtempSync(join(tmpdir(), "zatca-oracle-e2e-"))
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

const run = (args: ReadonlyArray<string>): Promise<string> =>
  new Promise((done) => {
    const child = spawn(join(sdk, "Apps/fatoora"), [...args], { env, cwd: work })
    let out = ""
    child.stdout.on("data", (chunk) => (out += String(chunk)))
    child.stderr.on("data", (chunk) => (out += String(chunk)))
    child.on("close", () => done(out))
  })

/** Drops the banner and the timestamps, keeping the stable log lines. */
const normalize = (output: string): Array<string> =>
  output
    .split("\n")
    .filter((line) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d+ \[/.test(line))
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d+ /, "").replace(/\s+$/, ""))

const outDir = join(root, "test/fixtures/e2e")
mkdirSync(join(outDir, "oracle"), { recursive: true })

const invoices = await Effect.runPromise(oracleInvoices.pipe(Effect.provide(testLayer())))
let failed = 0
for (const [name, signed] of invoices) {
  writeFileSync(join(outDir, `${name}.xml`), signed.xml)
  const file = join(work, `${name}.xml`)
  writeFileSync(file, signed.xml)
  // The SDK's PIH stage compares the invoice's PIH with the hash in pih.txt: put the previous hash of this invoice there.
  writeFileSync(join(sdk, "Data/PIH/pih.txt"), signed.invoice.pih ?? "")
  const lines = normalize(await run(["-validate", "-invoice", file]))
  const stages = lines.filter((line) => /VALIDATION RESULT/.test(line))
  const passed =
    lines.some((line) => line.includes("GLOBAL VALIDATION RESULT = PASSED")) &&
    stages.length > 0 &&
    stages.every((line) => /= PASSED/.test(line))
  writeFileSync(join(outDir, "oracle", `${name}.txt`), `${[`case: ${name}`, ...lines, `RESULT: ${passed ? "PASSED" : "FAILED"}`].join("\n")}\n`)
  console.log(`${passed ? "PASS" : "FAIL"} ${name}`)
  if (!passed) {
    failed += 1
    console.log(lines.join("\n"))
  }
}
rmSync(work, { recursive: true, force: true })
console.log(`\n${invoices.length - failed}/${invoices.length} passed the SDK`)
if (failed > 0) process.exit(1)
