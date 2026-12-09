/**
 * Evaluates a generated schematron {@link RuleSet} with fontoxpath (XPath 3.1)
 * over an xmldom document, keeping the SDK's schxslt semantics: inside one
 * pattern a context node fires only the first matching rule, in priority order.
 */
import { evaluateXPathToNodes, evaluateXPath, registerCustomXPathFunction } from "fontoxpath"
import type { Issue } from "../../Errors.js"
import type { RuleAssert, RuleSet } from "./types.js"

const FN_NS = "http://www.w3.org/2005/xpath-functions"

/**
 * Exact `round-half-even` of the binary double `x` to `digits` fraction digits,
 * as a plain decimal string (no exponent). XSLT `format-number` promotes its
 * argument to double and rounds that exact value, so JS `toFixed` is not enough
 * (it rounds exact ties up).
 */
const roundHalfEven = (x: number, digits: number): { int: string; frac: string } => {
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, Math.abs(x))
  const bits = view.getBigUint64(0)
  const expBits = Number((bits >> 52n) & 0x7ffn)
  const frac = bits & 0xfffffffffffffn
  const mantissa = expBits === 0 ? frac : frac | (1n << 52n)
  const exponent = (expBits === 0 ? 1 : expBits) - 1075
  const scale = 10n ** BigInt(digits)
  let scaled: bigint
  if (exponent >= 0) scaled = mantissa * (1n << BigInt(exponent)) * scale
  else {
    const num = mantissa * scale
    const den = 1n << BigInt(-exponent)
    const q = num / den
    const r = num % den
    const twice = r * 2n
    scaled = twice > den || (twice === den && (q & 1n) === 1n) ? q + 1n : q
  }
  const s = scaled.toString().padStart(digits + 1, "0")
  return { int: s.slice(0, s.length - digits), frac: s.slice(s.length - digits) }
}

/**
 * `fn:format-number` for the pictures the ZATCA/CEN schematrons use
 * (`0`, `0.00`, `#.00`): optional integer digits, then a fraction part.
 */
export const formatNumber = (value: number | null, picture: string): string => {
  if (value === null || Number.isNaN(value)) return "NaN"
  const match = /^([#0,]*)(?:\.([0#]*))?$/.exec(picture)
  if (match === null) throw new Error(`format-number: unsupported picture "${picture}"`)
  const intPart = match[1] ?? ""
  const fracPart = match[2] ?? ""
  const minInt = [...intPart].filter((c) => c === "0").length
  const minFrac = [...fracPart].filter((c) => c === "0").length
  const rounded = roundHalfEven(value, fracPart.length)
  let int = rounded.int.replace(/^0+/, "")
  if (int.length < minInt) int = int.padStart(minInt, "0")
  let frac = rounded.frac
  while (frac.length > minFrac && frac.endsWith("0")) frac = frac.slice(0, -1)
  let body = frac.length > 0 ? `${int}.${frac}` : int
  if (body === "") body = "0"
  const negative = value < 0 && /[1-9]/.test(rounded.int + rounded.frac)
  return negative ? `-${body}` : body
}

let registered = false
const registerFunctions = () => {
  if (registered) return
  registered = true
  registerCustomXPathFunction(
    { namespaceURI: FN_NS, localName: "format-number" },
    ["xs:double?", "xs:string"],
    "xs:string",
    (_ctx, value, picture) => formatNumber(value, picture)
  )
}

/**
 * XPath selecting every node an XSLT match pattern matches. XSLT patterns are
 * matched against ancestors, so relative alternatives become `//alt`.
 */
export const patternToXPath = (pattern: string): string => {
  const parts: string[] = []
  let depth = 0
  let quote = ""
  let start = 0
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!
    if (quote !== "") {
      if (c === quote) quote = ""
    } else if (c === "'" || c === '"') quote = c
    else if (c === "[" || c === "(") depth++
    else if (c === "]" || c === ")") depth--
    else if (c === "|" && depth === 0) {
      parts.push(pattern.slice(start, i))
      start = i + 1
    }
  }
  parts.push(pattern.slice(start))
  return parts.map((p) => p.trim()).map((alt) => (alt.startsWith("/") ? alt : `//${alt}`)).join(" | ")
}

/** A failure of one assert on one node. */
export interface RuleFailure {
  readonly assert: RuleAssert
  readonly node: Node
}

/** A rule set compiled for repeated evaluation. */
export interface CompiledRules {
  /** Runs every pattern against `doc`; `now` replaces `current-dateTime()` / `current-date()`. */
  readonly run: (doc: Node, now?: Date) => ReadonlyArray<RuleFailure>
}

/**
 * Compiles a rule set. Expressions are parsed and statically compiled once
 * (fontoxpath caches compiled expressions by text and options).
 */
export const compileRules = (set: RuleSet): CompiledRules => {
  registerFunctions()
  const namespaceResolver = (prefix: string): string | null => set.namespaces[prefix] ?? null
  const options = { language: evaluateXPath.XPATH_3_1_LANGUAGE, namespaceResolver }
  const patterns = set.patterns.map((p) => ({
    rules: p.rules.map((r) => ({ match: patternToXPath(r.context), asserts: r.asserts }))
  }))
  return {
    run: (doc, _now) => {
      const failures: RuleFailure[] = []
      for (const pattern of patterns) {
        const seen = new Set<Node>()
        for (const rule of pattern.rules) {
          const nodes = evaluateXPathToNodes<Node>(rule.match, doc, null, null, options)
          for (const node of nodes) {
            if (seen.has(node)) continue
            seen.add(node)
            for (const assert of rule.asserts) {
              for (const failed of evaluateXPathToNodes<Node>(assert.expr, node, null, null, options)) {
                failures.push({ assert, node: failed })
              }
            }
          }
        }
      }
      return failures
    }
  }
}

/** Builds an XPath such as `/Invoice/cac:InvoiceLine[2]/cbc:ID` for a node. */
export const xpathOf = (node: Node, prefixes: Readonly<Record<string, string>>): string => {
  const byUri = new Map(Object.entries(prefixes).map(([p, u]) => [u, p] as const))
  const segments: string[] = []
  for (let n: Node | null = node; n !== null && n.nodeType !== 9; n = n.nodeType === 2 ? (n as Attr).ownerElement : n.parentNode) {
    if (n.nodeType === 2) {
      segments.unshift(`@${(n as Attr).name}`)
    } else if (n.nodeType === 1) {
      const el = n as Element
      const prefix = el.namespaceURI === null ? undefined : byUri.get(el.namespaceURI)
      const name = prefix === undefined || el.namespaceURI === null ? el.localName : `${prefix}:${el.localName}`
      let index = 1
      let total = 0
      for (let s = el.parentNode?.firstChild ?? null; s !== null; s = s.nextSibling) {
        if (s.nodeType === 1 && (s as Element).localName === el.localName && (s as Element).namespaceURI === el.namespaceURI) {
          total++
          if (s === el) index = total
        }
      }
      segments.unshift(total > 1 ? `${name}[${index}]` : name)
    }
  }
  return `/${segments.join("/")}`
}

/** Maps a failure to the public {@link Issue} shape. */
export const toIssue = (
  failure: RuleFailure,
  category: "EN" | "KSA",
  prefixes: Readonly<Record<string, string>>,
  fix: string | undefined
): Issue => ({
  code: failure.assert.id,
  category,
  severity: failure.assert.flag,
  message: failure.assert.message,
  ...(fix === undefined ? {} : { fix }),
  xpath: xpathOf(failure.node, prefixes)
})
