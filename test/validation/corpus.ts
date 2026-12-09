/** Shared loading of the validation corpus and the SDK oracle results. */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { applyEdits, type Mutation } from "../../scripts/lib/mutate.js"
import { load, validateSync } from "../../src/Validation/index.js"

await load()

const fixtures = join(import.meta.dirname, "..", "fixtures")
const readText = (path: string) => readFileSync(join(fixtures, path), "utf8")

/** One SDK stage as stored by `scripts/oracle-validation.ts`. */
export interface OracleStage {
  readonly result: "PASSED" | "FAILED"
  readonly errors: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
}
export interface OracleResult {
  readonly global: string
  readonly stages: Readonly<Partial<Record<"XSD" | "EN" | "KSA" | "QR" | "SIGNATURE" | "PIH", OracleStage>>>
}

/** What both sides are compared on: XSD pass/fail, and rule ids by severity for EN and KSA. */
export interface Signature {
  readonly XSD: boolean
  readonly EN: { readonly errors: ReadonlyArray<string>; readonly warnings: ReadonlyArray<string> }
  readonly KSA: { readonly errors: ReadonlyArray<string>; readonly warnings: ReadonlyArray<string> }
}

const unique = (xs: ReadonlyArray<string>) => [...new Set(xs)].sort()

/** Signature of an SDK result (QR / SIGNATURE / PIH are ignored: other slice). */
export const oracleSignature = (r: OracleResult): Signature => ({
  XSD: (r.stages.XSD?.errors.length ?? 0) > 0,
  EN: { errors: unique(r.stages.EN?.errors ?? []), warnings: unique(r.stages.EN?.warnings ?? []) },
  KSA: { errors: unique(r.stages.KSA?.errors ?? []), warnings: unique(r.stages.KSA?.warnings ?? []) }
})

/** Signature of our result for `xml`. */
export const ourSignature = (xml: string): Signature => {
  const report = validateSync(xml)
  const pick = (category: "EN" | "KSA") => ({
    errors: unique(report.errors.filter((i) => i.category === category).map((i) => i.code)),
    warnings: unique(report.warnings.filter((i) => i.category === category).map((i) => i.code))
  })
  return { XSD: report.errors.some((i) => i.category === "XSD"), EN: pick("EN"), KSA: pick("KSA") }
}

export interface Case {
  readonly name: string
  readonly xml: string
  readonly oracle: OracleResult
}

const samples: Record<string, OracleResult> = JSON.parse(readText("validation/oracle/samples.json"))
const mutationOracle: Record<string, OracleResult> = JSON.parse(readText("validation/oracle/mutations.json"))
export const mutations: ReadonlyArray<Mutation> = JSON.parse(readText("validation/mutations.json"))

/** The 19 official samples. */
export const sampleCases: ReadonlyArray<Case> = Object.entries(samples).map(([name, oracle]) => ({
  name,
  xml: readText(`sdk/${name}`),
  oracle
}))

/** One case per mutation, keyed like the oracle (`<id>@<n-th mutation with that id>`). */
export const mutationCases: ReadonlyArray<Case> = (() => {
  const seen = new Map<string, number>()
  return mutations.map((m) => {
    const n = seen.get(m.id) ?? 0
    seen.set(m.id, n + 1)
    const name = `${m.id}@${n}`
    const oracle = mutationOracle[name]
    if (oracle === undefined) throw new Error(`no oracle result for ${name}: run scripts/oracle-validation.ts`)
    return { name, xml: applyEdits(readText(`sdk/${m.sample}`), m.edits), oracle }
  })
})()
