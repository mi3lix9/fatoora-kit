/**
 * Strict XML parsing, serialization and Canonical XML 1.1 over xmldom.
 *
 * ZATCA invoices have no comments, DTDs or `xml:base`, so the canonicalizer
 * implements the subset of C14N 1.1 those documents need: namespace rendering,
 * attribute ordering, text and attribute escaping, comments dropped. The
 * `xml:*` attribute inheritance rule for subsets is not implemented.
 */
import { DOMParser, XMLSerializer } from "@xmldom/xmldom"
import type {
  Document as XmlDocument,
  Element as XmlElement,
  Node as XmlNode,
  ProcessingInstruction
} from "@xmldom/xmldom"
import { Effect } from "effect"
import { XmlError } from "../Errors.js"

/** xmldom's DOM types (the global DOM lib types are a different, incompatible set). */
export type { XmlDocument, XmlElement, XmlNode }

const ELEMENT = 1
const TEXT = 3
const CDATA = 4
const PI = 7
const COMMENT = 8

/** Namespace URI of the XML namespace, implicitly bound to `xml`. */
const XML_NS = "http://www.w3.org/XML/1998/namespace"
const XMLNS_NS = "http://www.w3.org/2000/xmlns/"

/** Parse XML text synchronously; throws an `Error` listing every parser problem (wrapped by `parse`). */
const parseSync = (text: string): XmlDocument => {
  const problems: Array<string> = []
  const parser = new DOMParser({
    onError: (level, message) => {
      problems.push(`${level}: ${message}`)
    }
  })
  const doc = parser.parseFromString(text, "application/xml")
  if (problems.length > 0) throw new Error(problems.join("; "))
  const root = doc.documentElement
  if (root === null) throw new Error("document has no root element")
  return doc
}

/**
 * Parse XML text. Any parser warning, error or fatal error fails with
 * `XmlError`; a document without a root element also fails.
 */
export const parse = (text: string): Effect.Effect<XmlDocument, XmlError> =>
  Effect.try({
    try: () => parseSync(text),
    catch: (cause) =>
      new XmlError({
        message: `Invalid XML: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause
      })
  })

/** Serialize a node (a document or element) back to XML text, unchanged otherwise. */
export const serialize = (node: XmlNode): string => new XMLSerializer().serializeToString(node)

const escapeText = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#xD;")

const escapeAttr = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;")
    .replace(/\t/g, "&#x9;")
    .replace(/\n/g, "&#xA;")
    .replace(/\r/g, "&#xD;")

/** Code-point order, as C14N requires (not UTF-16 unit order). */
const compareCodePoints = (a: string, b: string): number => {
  const ia = a[Symbol.iterator]()
  const ib = b[Symbol.iterator]()
  for (;;) {
    const x = ia.next()
    const y = ib.next()
    if (x.done === true) return y.done === true ? 0 : -1
    if (y.done === true) return 1
    const d = x.value.codePointAt(0)! - y.value.codePointAt(0)!
    if (d !== 0) return d
  }
}

interface RenderedNs {
  readonly prefix: string
  readonly uri: string
}

/** Namespace declarations written on an element itself (not inherited). */
const ownNamespaces = (el: XmlElement): Array<RenderedNs> => {
  const out: Array<RenderedNs> = []
  const attrs = el.attributes
  for (let i = 0; i < attrs.length; i++) {
    const a = attrs.item(i)!
    if (a.name === "xmlns") out.push({ prefix: "", uri: a.value })
    else if (a.name.startsWith("xmlns:")) out.push({ prefix: a.name.slice(6), uri: a.value })
  }
  return out
}

const render = (
  node: XmlNode,
  /** Namespace bindings already rendered in the output on the ancestor axis (prefix -> uri). */
  rendered: ReadonlyMap<string, string>,
  out: Array<string>
): void => {
  switch (node.nodeType) {
    case ELEMENT: {
      const el = node as XmlElement
      // In-scope bindings declared on this element.
      const declared = new Map<string, string>()
      for (const ns of ownNamespaces(el)) declared.set(ns.prefix, ns.uri)
      // Which ones to emit: those that differ from what the output already has.
      // The default namespace `xmlns=""` is emitted only if the output has a non-empty default.
      const emit: Array<RenderedNs> = []
      for (const [prefix, uri] of declared) {
        const current = rendered.get(prefix)
        if (prefix === "" && uri === "" && (current === undefined || current === "")) continue
        if (current !== uri) emit.push({ prefix, uri })
      }
      emit.sort((a, b) => compareCodePoints(a.prefix, b.prefix))
      const nextRendered = new Map(rendered)
      for (const ns of emit) nextRendered.set(ns.prefix, ns.uri)

      out.push("<", el.tagName)
      for (const ns of emit) {
        out.push(" xmlns", ns.prefix === "" ? "" : `:${ns.prefix}`, '="', escapeAttr(ns.uri), '"')
      }
      // Attributes: sorted by (namespace uri, local name); unqualified first (empty uri).
      const attrs: Array<{ uri: string; local: string; name: string; value: string }> = []
      for (let i = 0; i < el.attributes.length; i++) {
        const a = el.attributes.item(i)!
        if (a.name === "xmlns" || a.name.startsWith("xmlns:")) continue
        const colon = a.name.indexOf(":")
        const local = colon === -1 ? a.name : a.name.slice(colon + 1)
        const prefix = colon === -1 ? "" : a.name.slice(0, colon)
        const uri = a.namespaceURI ?? (prefix === "xml" ? XML_NS : "")
        attrs.push({ uri, local, name: a.name, value: a.value })
      }
      attrs.sort((a, b) => compareCodePoints(a.uri, b.uri) || compareCodePoints(a.local, b.local))
      for (const a of attrs) out.push(" ", a.name, '="', escapeAttr(a.value), '"')
      out.push(">")
      for (let c = el.firstChild; c !== null; c = c.nextSibling) render(c, nextRendered, out)
      out.push("</", el.tagName, ">")
      return
    }
    case TEXT:
    case CDATA:
      out.push(escapeText(node.nodeValue ?? ""))
      return
    case PI: {
      const data = node.nodeValue ?? ""
      out.push("<?", (node as ProcessingInstruction).target, data === "" ? "" : ` ${data}`, "?>")
      return
    }
    case COMMENT:
      // Canonical XML without comments.
      return
    default:
      return
  }
}

/**
 * Canonical XML 1.1 (`http://www.w3.org/2006/12/xml-c14n11`), without
 * comments, of a document or an element subtree.
 *
 * For an element that is not the document element, in-scope namespaces
 * declared on its ancestors are included on it (C14N is non-exclusive).
 */
export const canonicalize = (node: XmlNode): string => {
  const out: Array<string> = []
  if (node.nodeType === 9) {
    // Document: process top-level children; PIs before/after the root are separated by "\n".
    const doc = node as XmlDocument
    let seenRoot = false
    for (let c = doc.firstChild; c !== null; c = c.nextSibling) {
      if (c.nodeType === ELEMENT) {
        render(c, new Map(), out)
        seenRoot = true
      } else if (c.nodeType === PI && (c as ProcessingInstruction).target !== "xml") {
        if (seenRoot) out.push("\n")
        render(c, new Map(), out)
        if (!seenRoot) out.push("\n")
      }
    }
    return out.join("")
  }
  // Subtree: seed the rendered set empty and let in-scope ancestor namespaces be emitted on the apex.
  const inScope = new Map<string, string>()
  const chain: Array<XmlElement> = []
  for (let p = node.parentNode; p !== null && p.nodeType === ELEMENT; p = p.parentNode) chain.unshift(p as XmlElement)
  for (const el of chain) for (const ns of ownNamespaces(el)) inScope.set(ns.prefix, ns.uri)
  if (node.nodeType === ELEMENT) {
    // Render apex with inherited namespaces folded in as if declared on it.
    const el = node as XmlElement
    const clone = el.cloneNode(true) as XmlElement
    for (const [prefix, uri] of inScope) {
      const attr = prefix === "" ? "xmlns" : `xmlns:${prefix}`
      if (!clone.hasAttribute(attr)) clone.setAttributeNS(XMLNS_NS, attr, uri)
    }
    render(clone, new Map(), out)
  } else {
    render(node, new Map(), out)
  }
  return out.join("")
}
