/**
 * The single seam between `Egs` and pre-submit validation. `egs.check` and
 * `zatca.validate` both go through `validate`, so wiring slice C
 * (`Validation.validate`: XSD, EN 16931, KSA) happens in this one function.
 */
import { Effect } from "effect"
import type { Issue, ValidationReport } from "../Errors.js"
import type { XmlError } from "../Errors.js"
import * as Validation from "../Validation/index.js"
import type { Stage } from "./Checks.js"
import { pihStage, qrStage, signatureStage } from "./Checks.js"

/** Build a report from a list of issues: `valid` is true when there is no error. */
export const reportOf = (issues: ReadonlyArray<Issue>): ValidationReport => {
  const errors = issues.filter((i) => i.severity === "error")
  const warnings = issues.filter((i) => i.severity === "warning")
  return { valid: errors.length === 0, errors, warnings }
}

/** Options of {@link validate}. */
export interface ValidateOptions {
  /** Extra stages (QR, SIGNATURE, PIH when called from `egs.check`). */
  readonly extraStages?: ReadonlyArray<Stage>
  /**
   * The hash (`Signed.hash`) of the invoice that precedes this one. When given, the PIH stage
   * runs: the invoice's PIH must equal it (`KSA-13` otherwise). Without it there is no chain
   * context, so PIH is not checked (an EGS knows its chain: use `egs.check`).
   */
  readonly previousHash?: string
}

/**
 * Validate a signed or unsigned invoice XML: XSD, EN 16931 and KSA, every stage in
 * `extraStages`, and PIH when `previousHash` is given. Fails only when the text is
 * not parseable XML.
 */
export const validate = (
  xml: string,
  options: ValidateOptions = {}
): Effect.Effect<ValidationReport, XmlError> =>
  Validation.validate(xml, {
    // Checks' stages run on the xmldom document Validation parses.
    extraStages: [
      ...(options.extraStages ?? []),
      ...(options.previousHash === undefined ? [] : [pihStage({ previousHash: options.previousHash })])
    ].map((stage) => ({
      name: stage.name,
      run: (doc, text) => stage.run(doc as unknown as Parameters<Stage["run"]>[0], text)
    }))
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
