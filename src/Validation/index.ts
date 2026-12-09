/**
 * Pre-submit validation: reports locally every error and warning the official
 * ZATCA SDK (R3.4.8) reports, in the SDK's stage order.
 *
 * - `XSD`: UBL 2.1 Invoice schema (libxml2 WASM)
 * - `EN`: EN 16931 business rules (SDK `CEN-EN16931-UBL.xsl`, evaluated with fontoxpath)
 * - `KSA`: ZATCA business rules (SDK `20210819_ZATCA_E-invoice_Validation_Rules.xsl`)
 * - `QR`, `SIGNATURE`, `PIH`: plugged in through `extraStages` by the crypto slice
 */
import { DOMParser } from "@xmldom/xmldom"
import { Effect } from "effect"
import { XmlError, type Issue, type IssueCategory, type ValidationReport } from "../Errors.js"
import { fixFor } from "./Fixes.js"
import { compileRules, toIssue, type CompiledRules } from "./rules/Engine.js"
import { enRules } from "./rules/en.generated.js"
import { ksaRules } from "./rules/ksa.generated.js"
import { loadXsd, validateXsd, validateXsdSync, xsdLoaded } from "./Xsd.js"

export { formatNumber } from "./rules/Engine.js"

/**
 * Loads the XSD validator (libxml2-wasm). `validate` does this by itself; await it once before
 * `validateSync`. Where WebAssembly cannot run (workerd, React Native) the XSD stage then gives one
 * `XSD-UNAVAILABLE` warning and the other stages still run.
 */
export const load = (): Promise<void> => loadXsd().then(() => undefined)

/** Names of the SDK validation stages, in the order the SDK runs them. */
export type StageName = "XSD" | "EN" | "KSA" | "QR" | "SIGNATURE" | "PIH"

/**
 * A validation stage. The built-in stages (XSD, EN, KSA) are always available;
 * QR, SIGNATURE and PIH are supplied by other modules through `extraStages`.
 */
export interface Stage {
  readonly name: IssueCategory
  readonly run: (doc: Document, xml: string) => Effect.Effect<ReadonlyArray<Issue>>
}

/** Options of {@link validate} and {@link validateSync}. */
export interface ValidateOptions {
  /** Stages to run; default: all built-in stages plus every `extraStages` entry. */
  readonly stages?: ReadonlyArray<StageName>
  /** Additional stages (QR, SIGNATURE, PIH from the crypto module, or your own). */
  readonly extraStages?: ReadonlyArray<Stage>
}

const STAGE_ORDER: ReadonlyArray<IssueCategory> = ["XSD", "EN", "KSA", "QR", "SIGNATURE", "PIH"]

let compiled: { readonly en: CompiledRules; readonly ksa: CompiledRules } | undefined
const rules = () => (compiled ??= { en: compileRules(enRules), ksa: compileRules(ksaRules) })

const schematron = (which: "en" | "ksa", doc: Document): ReadonlyArray<Issue> => {
  const set = which === "en" ? enRules : ksaRules
  const category = which === "en" ? "EN" : "KSA"
  try {
    return rules()[which].run(doc).map((f) => {
      const issue = toIssue(f, category, set.namespaces, undefined)
      const fix = fixFor(issue.code, issue.message)
      return fix === undefined ? issue : { ...issue, fix }
    })
  } catch (cause) {
    // The SDK aborts the whole stage when a rule raises a dynamic XPath error (a value of the
    // wrong type, such as a non-boolean ChargeIndicator) and reports it as `SaxonApiException`.
    return [
      {
        code: "SaxonApiException",
        category,
        severity: "error",
        message: `A rule could not be evaluated: ${cause instanceof Error ? cause.message : String(cause)}`,
        fix: "A field holds a value of the wrong type or format (for example a non-numeric amount); correct the field named in the message."
      }
    ]
  }
}

const builtin: Readonly<Record<"XSD" | "EN" | "KSA", Stage>> = {
  XSD: {
    name: "XSD",
    run: (_doc, xml) => xsdLoaded() ? Effect.sync(() => validateXsdSync(xml)) : Effect.promise(() => validateXsd(xml))
  },
  EN: { name: "EN", run: (doc) => Effect.sync(() => schematron("en", doc)) },
  KSA: { name: "KSA", run: (doc) => Effect.sync(() => schematron("ksa", doc)) }
}

const ROOTS = new Set(["Invoice", "CreditNote", "DebitNote"])

/** Parses `xml` strictly (like the SDK, a leading BOM or whitespace is ignored). */
const parseDocument = (xml: string): Document => {
  const text = xml.trim().replace(/^[^<]+(?=<)/, "")
  let doc: Document
  try {
    doc = new DOMParser({
      onError: (level, message) => {
        if (level !== "warning") throw new Error(message)
      }
    }).parseFromString(text, "text/xml") as unknown as Document
  } catch (cause) {
    throw new XmlError({ message: `The XML could not be parsed: ${cause instanceof Error ? cause.message : String(cause)}`, cause })
  }
  const root = doc.documentElement
  if (root === null || !ROOTS.has(root.localName)) {
    throw new XmlError({ message: `Expected a UBL Invoice document but found <${root?.localName ?? "nothing"}>.` })
  }
  return doc
}

const selectStages = (options: ValidateOptions): ReadonlyArray<Stage> => {
  const wanted = options.stages === undefined ? undefined : new Set<IssueCategory>(options.stages)
  const all = [builtin.XSD, builtin.EN, builtin.KSA, ...(options.extraStages ?? [])]
  return all
    .filter((s) => wanted === undefined || wanted.has(s.name))
    .sort((a, b) => STAGE_ORDER.indexOf(a.name) - STAGE_ORDER.indexOf(b.name))
}

const toReport = (issues: ReadonlyArray<Issue>): ValidationReport => {
  const seen = new Set<string>()
  const unique = issues.filter((i) => {
    const key = `${i.category}|${i.code}|${i.xpath ?? ""}|${i.message}`
    return seen.has(key) ? false : (seen.add(key), true)
  })
  const errors = unique.filter((i) => i.severity === "error")
  return { valid: errors.length === 0, errors, warnings: unique.filter((i) => i.severity === "warning") }
}

/**
 * Validates an invoice XML string with every requested stage.
 * Fails with `XmlError` only if the XML cannot be parsed or is not an invoice;
 * every rule violation is a value in the returned report.
 */
export const validate = (xml: string, options: ValidateOptions = {}): Effect.Effect<ValidationReport, XmlError> =>
  Effect.gen(function*() {
    const doc = yield* Effect.try({ try: () => parseDocument(xml), catch: (e) => e as XmlError })
    const stages = selectStages(options)
    const issues = yield* Effect.forEach(stages, (s) => s.run(doc, xml))
    return toReport(issues.flat())
  })

/**
 * Synchronous {@link validate}. Throws `XmlError` for unparseable input.
 * Await {@link load} once first when the XSD stage runs (it does by default).
 * Extra stages must complete synchronously (`Effect.runSync`).
 */
export const validateSync = (xml: string, options: ValidateOptions = {}): ValidationReport => {
  if (!xsdLoaded() && selectStages(options).some((s) => s.name === "XSD")) {
    throw new Error("The XSD validator is not loaded yet: await Validation.load() once before validateSync")
  }
  const doc = parseDocument(xml)
  const issues = selectStages(options).flatMap((s) => Effect.runSync(s.run(doc, xml)))
  return toReport(issues)
}
