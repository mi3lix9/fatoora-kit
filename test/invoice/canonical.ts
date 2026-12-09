/**
 * Canonical form of an invoice XML for comparing our output with an official
 * sample. Both are parsed and flattened to `path = text {attrs}` lines.
 *
 * Normalized away (they carry no invoice data):
 * - `ext:UBLExtensions`, `cac:Signature`, the `QR` AdditionalDocumentReference
 * - whitespace around text and between elements
 * - number formatting: `00.00`, `0.6`, `15` and `15.00` compare as numbers
 * - `schemeID` / `schemeAgencyID` on tax category and tax scheme IDs
 * - `languageID` on notes
 * - zero-valued optional monetary totals (the samples are inconsistent about
 *   writing `AllowanceTotalAmount`, `ChargeTotalAmount`, `PrepaidAmount`,
 *   `PayableRoundingAmount` when they are 0)
 * - a repeated `cac:TaxCategory` inside one `cac:AllowanceCharge` (one sample
 *   writes it twice)
 */
import { DOMParser, type Element } from "@xmldom/xmldom"
import * as D from "../../src/internal/decimal.js"

const OPTIONAL_ZERO_TOTALS = new Set(["cbc:AllowanceTotalAmount", "cbc:ChargeTotalAmount", "cbc:PrepaidAmount", "cbc:PayableRoundingAmount"])
const NUMERIC = new Set(["cbc:InvoicedQuantity", "cbc:BaseQuantity", "cbc:Percent"])

const children = (element: Element): Array<Element> => {
  const out: Array<Element> = []
  for (let index = 0; index < element.childNodes.length; index++) {
    const node = element.childNodes.item(index)
    if (node !== null && node.nodeType === 1) out.push(node as Element)
  }
  return out
}

const textOf = (element: Element): string => (element.textContent ?? "").trim()

const named = (element: Element, name: string): Array<Element> => children(element).filter((child) => child.nodeName === name)

const isDropped = (parent: Element, element: Element): boolean => {
  if (element.nodeName === "ext:UBLExtensions") return true
  if (parent.nodeName === "Invoice" && element.nodeName === "cac:Signature") return true
  if (
    parent.nodeName === "Invoice" &&
    element.nodeName === "cac:AdditionalDocumentReference" &&
    named(element, "cbc:ID").some((id) => textOf(id) === "QR")
  ) {
    return true
  }
  if (parent.nodeName === "cac:LegalMonetaryTotal" && OPTIONAL_ZERO_TOTALS.has(element.nodeName)) {
    return D.isZero(D.parse(textOf(element)))
  }
  if (parent.nodeName === "cac:AllowanceCharge" && element.nodeName === "cac:TaxCategory") {
    return named(parent, "cac:TaxCategory")[0] !== element
  }
  return false
}

const attributesOf = (parent: Element, element: Element): string => {
  const attrs: Array<string> = []
  for (let index = 0; index < element.attributes.length; index++) {
    const attr = element.attributes.item(index)
    if (attr === null || attr.name.startsWith("xmlns")) continue
    const scheme = attr.name === "schemeID" || attr.name === "schemeAgencyID"
    const inTax = parent.nodeName === "cac:TaxScheme" || parent.nodeName === "cac:TaxCategory" || parent.nodeName === "cac:ClassifiedTaxCategory"
    if (scheme && inTax) continue
    if (attr.name === "languageID" && element.nodeName === "cbc:Note") continue
    attrs.push(`${attr.name}=${attr.value}`)
  }
  return attrs.sort().join(",")
}

const walk = (parent: Element, element: Element, path: string, out: Array<string>): void => {
  const kept = children(element).filter((child) => !isDropped(element, child))
  if (kept.length === 0) {
    const attrs = attributesOf(parent, element)
    const raw = textOf(element)
    const numeric = element.hasAttribute("currencyID") || NUMERIC.has(element.nodeName)
    const value = numeric && raw !== "" ? D.canonical(raw) : raw
    out.push(`${path} = ${value}${attrs === "" ? "" : ` {${attrs}}`}`)
    return
  }
  const counts = new Map<string, number>()
  for (const child of kept) {
    const index = (counts.get(child.nodeName) ?? 0) + 1
    counts.set(child.nodeName, index)
    walk(element, child, `${path}/${child.nodeName}[${index}]`, out)
  }
}

/**
 * Flatten an invoice XML to canonical lines.
 *
 * @param xml an unsigned, signed or cleared invoice
 * @returns one line per leaf element, in document order
 */
export const canonicalLines = (xml: string): Array<string> => {
  const doc = new DOMParser({ onError: (level, message) => { if (level !== "warning") throw new Error(message) } }).parseFromString(xml, "text/xml")
  const root = doc.documentElement
  if (root === null) throw new Error("no root element")
  const out: Array<string> = []
  walk(root, root, "Invoice", out)
  return out
}

/** Lines present on one side only. */
export const diff = (sample: ReadonlyArray<string>, ours: ReadonlyArray<string>): { onlyInSample: Array<string>; onlyInOurs: Array<string> } => {
  const sampleSet = new Set(sample)
  const oursSet = new Set(ours)
  return {
    onlyInSample: sample.filter((line) => !oursSet.has(line)),
    onlyInOurs: ours.filter((line) => !sampleSet.has(line))
  }
}
