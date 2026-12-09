/**
 * Applies data-described mutations (sample + XPath edits) to invoice XML. Used by
 * the oracle script and by the parity tests, so both sides see identical bytes.
 */
import { DOMParser, XMLSerializer } from "@xmldom/xmldom"
import * as fx from "fontoxpath"

// fontoxpath is CommonJS: Node's ESM loader exposes it as `default`, bundlers as named exports.
const api: typeof fx = (fx as unknown as { readonly default?: typeof fx }).default ?? fx
const { evaluateXPath, evaluateXPathToNodes } = api

/** Namespace prefixes available in mutation XPaths and XML fragments. */
export const NAMESPACES: Readonly<Record<string, string>> = {
  ubl: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  ext: "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2",
  sig: "urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2",
  sac: "urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2",
  sbc: "urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2",
  ds: "http://www.w3.org/2000/09/xmldsig#",
  xades: "http://uri.etsi.org/01903/v1.3.2#"
}

/**
 * One edit. Every node the XPath selects is edited. Values and XML fragments may use
 * `$repeat:<text>:<n>` to produce long strings.
 */
export type Edit =
  | { readonly remove: string }
  | { readonly text: string; readonly value: string }
  | { readonly attr: string; readonly name: string; readonly value: string | null }
  | { readonly append: string; readonly xml: string }
  | { readonly insertAfter: string; readonly xml: string }
  | { readonly insertBefore: string; readonly xml: string }
  | { readonly clone: string }

/** A mutation: the rule id(s) it aims at, the sample it starts from, and the edits. */
export interface Mutation {
  readonly id: string
  readonly sample: string
  readonly edits: ReadonlyArray<Edit>
  readonly note?: string
}

const expand = (value: string): string =>
  value.replace(/\$repeat:([^:<"]*):(\d+)/g, (_all, text: string, times: string) => text.repeat(Number(times)))

const resolver = (prefix: string): string | null => NAMESPACES[prefix] ?? null

const select = (doc: Node, xpath: string): Node[] =>
  evaluateXPathToNodes<Node>(xpath, doc, null, null, {
    language: evaluateXPath.XPATH_3_1_LANGUAGE,
    namespaceResolver: resolver
  })

const fragment = (doc: Document, xml: string): Node[] => {
  const decls = Object.entries(NAMESPACES).map(([p, u]) => `xmlns:${p}="${u}"`).join(" ")
  const wrapper = new DOMParser().parseFromString(`<w ${decls}>${expand(xml)}</w>`, "text/xml")
  const out: Node[] = []
  for (let n = wrapper.documentElement!.firstChild; n !== null; n = n.nextSibling) {
    out.push(doc.importNode(n as unknown as Node, true) as unknown as Node)
  }
  return out
}

/** Parses `xml`, applies `edits` in order and serializes. Throws if an XPath selects nothing. */
export const applyEdits = (xml: string, edits: ReadonlyArray<Edit>): string => {
  const doc = new DOMParser().parseFromString(xml, "text/xml") as unknown as Document
  for (const edit of edits) {
    const xpath = Object.values(edit)[0] as string
    const nodes = select(doc, xpath)
    if (nodes.length === 0) throw new Error(`edit selects nothing: ${xpath}`)
    for (const node of nodes) {
      if ("remove" in edit) node.parentNode!.removeChild(node)
      else if ("text" in edit) {
        while (node.firstChild !== null) node.removeChild(node.firstChild)
        node.appendChild(doc.createTextNode(expand(edit.value)))
      } else if ("attr" in edit) {
        const el = node as Element
        if (edit.value === null) el.removeAttribute(edit.name)
        else el.setAttribute(edit.name, expand(edit.value))
      } else if ("append" in edit) for (const n of fragment(doc, edit.xml)) node.appendChild(n)
      else if ("insertAfter" in edit) {
        const ref = node.nextSibling
        for (const n of fragment(doc, edit.xml)) node.parentNode!.insertBefore(n, ref)
      } else if ("insertBefore" in edit) for (const n of fragment(doc, edit.xml)) node.parentNode!.insertBefore(n, node)
      else if ("clone" in edit) node.parentNode!.insertBefore(node.cloneNode(true), node.nextSibling)
    }
  }
  return new XMLSerializer().serializeToString(doc as never)
}
