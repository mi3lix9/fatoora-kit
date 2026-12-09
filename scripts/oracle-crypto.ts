/**
 * Regenerates the crypto goldens in `test/fixtures/crypto/` from the official
 * ZATCA Java SDK (R3.4.8). Needs Java 11 (Java 16+ cannot verify secp256k1).
 * CI does not run this; it runs the committed goldens.
 *
 *   bun scripts/oracle-crypto.ts
 *
 * Environment:
 *   SDK_DIR    SDK folder (default: internal/zatca/official/sdk/zatca-einvoicing-sdk-Java-238-R3.4.8,
 *              looked up in this checkout, then in the main checkout)
 *   JAVA_HOME  Java 11 home (default: /home/linuxbrew/.linuxbrew/opt/openjdk@11)
 *
 * The SDK is copied under the OS temp dir with its `C:\SDK\...` config paths
 * rewritten; the original folder is never modified.
 */
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Redacted } from "effect"
import * as Certificate from "../src/Crypto/Certificate.ts"
import { layerLocal } from "../src/Crypto/LocalSigner.ts"
import * as Signature from "../src/Signature.ts"
import { SIGNING_TIME, longSellerInvoice, sampleFiles, tamperedAmount } from "../test/crypto/samples.ts"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const goldens = join(root, "test/fixtures/crypto")
const SDK_NAME = "zatca-einvoicing-sdk-Java-238-R3.4.8"

const findSdk = (): string => {
  const candidates = [
    process.env.SDK_DIR,
    join(root, "internal/zatca/official/sdk", SDK_NAME),
    join("/home/agent/.t3/projects/zatca-effect/internal/zatca/official/sdk", SDK_NAME)
  ]
  for (const c of candidates) if (c !== undefined && existsSync(join(c, "Apps"))) return c
  throw new Error(`SDK not found; set SDK_DIR (looked in ${candidates.filter(Boolean).join(", ")})`)
}

const work = mkdtempSync(join(tmpdir(), "zatca-oracle-"))
const sdk = join(work, "sdk")
cpSync(findSdk(), sdk, { recursive: true })
const configPath = join(sdk, "Configuration/config.json")
writeFileSync(
  configPath,
  readFileSync(configPath, "utf8")
    .replaceAll(`C:\\\\SDK\\\\${SDK_NAME}`, sdk)
    .replaceAll("\\\\", "/")
    .replaceAll("Rules/schematrons", "Rules/Schematrons") // case-sensitive file systems
)
const javaHome = process.env.JAVA_HOME ?? "/home/linuxbrew/.linuxbrew/opt/openjdk@11"
const env = {
  ...process.env,
  JAVA_HOME: javaHome,
  PATH: `${javaHome}/bin:${process.env.PATH ?? ""}`,
  FATOORA_HOME: join(sdk, "Apps"),
  SDK_CONFIG: configPath
}

/** Run `fatoora` and return its combined output. The wrapper does not quote arguments, so paths must have no spaces. */
const fatoora = (...args: Array<string>): string => {
  try {
    return execFileSync(join(sdk, "Apps/fatoora"), args, { env, cwd: work, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string }
    return `${err.stdout ?? ""}${err.stderr ?? ""}`
  }
}
execFileSync("chmod", ["+x", join(sdk, "Apps/fatoora")])

const grab = (output: string, pattern: RegExp, what: string): string => {
  const m = pattern.exec(output)
  if (m === null) throw new Error(`SDK output has no ${what}:\n${output}`)
  return m[1]!.trim()
}

const sha256Hex = (s: string): string => createHash("sha256").update(s).digest("hex")

/** Stage results of `fatoora -validate`: `{ XSD: "PASSED", ... }` plus `GLOBAL`. */
const validate = (file: string): Record<string, string> => {
  const out = fatoora("-validate", "-invoice", file)
  const stages: Record<string, string> = {}
  for (const m of out.matchAll(/\[([A-Z]+)\] validation result : (\w+)/g)) stages[m[1]!] = m[2]!
  stages.GLOBAL = grab(out, /GLOBAL VALIDATION RESULT = (\w+)/, "global result")
  return stages
}

const writeJson = (name: string, value: unknown): void => {
  mkdirSync(goldens, { recursive: true })
  writeFileSync(join(goldens, name), `${JSON.stringify(value, null, 2)}\n`)
  console.log(`wrote test/fixtures/crypto/${name}`)
}

// Safe copies of every sample (spaces in names break the fatoora wrapper).
const inDir = join(work, "in")
mkdirSync(inDir)
const samples = sampleFiles().map((rel, i) => {
  const file = join(inDir, `s${String(i).padStart(2, "0")}.xml`)
  cpSync(join(root, "test/fixtures/sdk", rel), file)
  return { rel, file }
})

// 1. Invoice hash and QR of every sample.
const hashes: Record<string, string> = {}
const qrs: Record<string, string> = {}
for (const s of samples) {
  hashes[s.rel] = grab(fatoora("-generateHash", "-invoice", s.file), /INVOICE HASH = (\S+)/, "hash")
  qrs[s.rel] = grab(fatoora("-qr", "-invoice", s.file), /QR code = (\S+)/, "QR")
}
writeJson("hashes.json", hashes)
writeJson("qr.json", qrs)

// 2. QR for a seller name longer than 127 bytes (BER long-form length).
const longFile = join(inDir, "long.xml")
writeFileSync(longFile, longSellerInvoice())
writeJson("qr-long-seller.json", { qr: grab(fatoora("-qr", "-invoice", longFile), /QR code = (\S+)/, "QR") })

// 3. CSR from the SDK (its CertificationRequestInfo is compared structurally in the tests).
const csrConfig = join(sdk, "Data/Input/csr-config-example-EN.properties")
fatoora("-csr", "-csrConfig", csrConfig, "-privateKey", join(work, "csr-key.pem"), "-generatedCsr", join(work, "csr.b64"))
// The SDK ignores -generatedCsr and writes `generated-csr-<timestamp>.csr` into its working directory.
const generated = readdirSync(work).find((f) => f.startsWith("generated-csr"))
if (generated === undefined) throw new Error("SDK did not write a CSR")
writeJson("csr.json", {
  config: Object.fromEntries(
    readFileSync(csrConfig, "utf8").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => l.split(/=(.*)/s).slice(0, 2) as [string, string])
  ),
  /** base64 of the PEM, as FATOORA expects; made with a throwaway key that is not kept. */
  csr: readFileSync(join(work, generated), "utf8").trim()
})

// 4. Our signed output through the SDK validator.
const cert = await Effect.runPromise(Certificate.parse(readFileSync(join(root, "test/fixtures/sdk/cert.pem"), "utf8")))
const key = { _tag: "Local" as const, privateKeyPem: Redacted.make(readFileSync(join(root, "test/fixtures/sdk/ec-secp256k1-priv-key.pem"), "utf8")) }
const signOnce = (xml: string) =>
  Effect.runPromise(Signature.sign({ xml, certificate: cert, key, signingTime: SIGNING_TIME }).pipe(Effect.provide(layerLocal)))

const ours: Record<string, { sha256: string; stages: Record<string, string> }> = {}
const outDir = join(work, "out")
mkdirSync(outDir)
for (const s of samples) {
  const signed = await signOnce(readFileSync(s.file, "utf8"))
  const file = join(outDir, basename(s.file))
  writeFileSync(file, signed.xml)
  ours[s.rel] = { sha256: sha256Hex(signed.xml), stages: validate(file) }
}
writeJson("validate-ours.json", {
  signingTime: SIGNING_TIME,
  note: "SDK -validate on our Signature.sign output. The SDK skips the QR and SIGNATURE stages for standard invoices.",
  samples: ours
})

// 5. The SDK must reject a tampered simplified invoice.
const simplified = samples.find((s) => s.rel.endsWith("Simplified_Invoice.xml"))!
const signed = await signOnce(readFileSync(simplified.file, "utf8"))
const tamperedFile = join(outDir, "tampered.xml")
writeFileSync(tamperedFile, tamperedAmount(signed.xml))
writeJson("validate-tampered.json", { sample: relative(join(root, "test/fixtures/sdk"), join(root, "test/fixtures/sdk", simplified.rel)), stages: validate(tamperedFile) })

rmSync(work, { recursive: true, force: true })
console.log("done")
