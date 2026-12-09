/**
 * The single seam between `Egs` and pre-submit validation. `egs.check` and
 * `zatca.validate` both go through `validate`, so wiring slice C
 * (`Validation.validate`: XSD, EN 16931, KSA) is a change to this one function.
 */
import { Effect } from "effect"
import type { Issue, ValidationReport } from "../Errors.js"
import type { XmlError } from "../Errors.js"
import { parse } from "../Xml/index.js"
import type { Stage } from "./Checks.js"
import { qrStage, signatureStage } from "./Checks.js"

/** Build a report from a list of issues: `valid` is true when there is no error. */
export const reportOf = (issues: ReadonlyArray<Issue>): ValidationReport => {
  const errors = issues.filter((i) => i.severity === "error")
  const warnings = issues.filter((i) => i.severity === "warning")
  return { valid: errors.length === 0, errors, warnings }
}

/**
 * Validate a signed or unsigned invoice XML: every stage in `extraStages`
 * (QR, SIGNATURE, PIH when called from `egs.check`) plus the XML stages.
 * Fails only when the text is not parseable XML.
 */
export const validate = (
  xml: string,
  options: { readonly extraStages?: ReadonlyArray<Stage> } = {}
): Effect.Effect<ValidationReport, XmlError> =>
  Effect.gen(function*() {
    // TODO(lead): call Validation.validate(xml, { extraStages }) and return its report.
    // Until slice C is merged only the extra stages run.
    const doc = yield* parse(xml)
    const issues: Array<Issue> = []
    for (const stage of options.extraStages ?? []) issues.push(...(yield* stage.run(doc, xml)))
    return reportOf(issues)
  })

const signedOnly = (stage: Stage): Stage => ({
  name: stage.name,
  run: (doc, xml) =>
    doc.getElementsByTagNameNS("http://www.w3.org/2000/09/xmldsig#", "Signature").length === 0
      ? Effect.succeed([])
      : stage.run(doc, xml)
})

/**
 * Stages `zatca.validate(xml)` runs when there is no EGS context: QR and
 * SIGNATURE, only on documents that carry a signature (an unsigned invoice is
 * not an error here).
 */
export const defaultStages: ReadonlyArray<Stage> = [signedOnly(qrStage), signedOnly(signatureStage)]
