/**
 * XSD stage: validates an invoice against the OASIS UBL 2.1 Invoice schema
 * with libxml2 (WASM, in-process).
 *
 * libxml2-wasm compiles WebAssembly when it loads, which workerd and React Native
 * (Hermes) do not allow. So it is loaded on first use only, and where it cannot load
 * the stage returns one `XSD-UNAVAILABLE` warning instead of failing: every other
 * check still runs.
 */
import type * as Libxml2 from "libxml2-wasm"
import type { Issue } from "../Errors.js"
import { xsdFiles } from "./xsd.generated.js"

const ENTRY = "maindoc/UBL-Invoice-2.1.xsd"

type Lib = typeof Libxml2

let loading: Promise<Lib | Error> | undefined
let loaded: Lib | Error | undefined
let cached: Libxml2.XsdValidator | undefined

/** Loads libxml2-wasm once; an `Error` when this runtime cannot run it. */
export const loadXsd = (): Promise<Lib | Error> =>
  loading ??= import("libxml2-wasm").then(
    (lib) => (loaded = lib),
    (cause: unknown) => {
      loading = undefined // try again next time; where WASM can't run, the runtime fails fast again
      return (loaded = cause instanceof Error ? cause : new Error(String(cause)))
    }
  )

/** Whether `loadXsd` has finished, so `validateXsdSync` can run. */
export const xsdLoaded = (): boolean => loaded !== undefined

/** Compiles the UBL Invoice schema once; its imports resolve from the bundled files. */
const validator = (lib: Lib): Libxml2.XsdValidator => {
  const { XmlBufferInputProvider, XmlDocument, XsdValidator, xmlCleanupInputProvider, xmlRegisterInputProvider } = lib
  if (cached !== undefined) return cached
  const encoder = new TextEncoder()
  const buffers = Object.fromEntries(Object.entries(xsdFiles).map(([name, text]) => [name, encoder.encode(text)]))
  xmlRegisterInputProvider(new XmlBufferInputProvider(buffers))
  try {
    const schema = XmlDocument.fromBuffer(buffers[ENTRY]!, { url: ENTRY })
    try {
      cached = XsdValidator.fromDoc(schema)
    } finally {
      schema.dispose()
    }
  } finally {
    xmlCleanupInputProvider()
  }
  return cached
}

const issue = (message: string, xpath: string | undefined, line: number | undefined): Issue => ({
  code: "XSD",
  category: "XSD",
  severity: "error",
  message: `${message.trim()}${line === undefined || line === 0 ? "" : ` (line ${line})`}`,
  fix: "Change the XML so it conforms to the UBL 2.1 Invoice schema at this element.",
  ...(xpath === undefined ? {} : { xpath })
})

const unavailable = (cause: Error): Issue => ({
  code: "XSD-UNAVAILABLE",
  category: "XSD",
  severity: "warning",
  message: `The XSD schema check was skipped: this runtime cannot load libxml2-wasm (${cause.message.slice(0, 160)})`,
  fix: "Nothing to do for the invoice: the other checks still ran. For the full XSD check, validate on Node, Bun or Deno."
})

/** Validates `xml` against the UBL 2.1 Invoice XSD; returns one issue per schema error. */
export const validateXsd = async (xml: string): Promise<ReadonlyArray<Issue>> => {
  await loadXsd()
  return validateXsdSync(xml)
}

/** `validateXsd` once `loadXsd` has finished. */
export const validateXsdSync = (xml: string): ReadonlyArray<Issue> => {
  const lib = loaded
  if (lib === undefined) throw new Error("The XSD validator is not loaded yet: await Validation.load() once before validateSync")
  if (lib instanceof Error) return [unavailable(lib)]
  const { XmlDocument, XmlParseError, XmlValidateError } = lib
  const schema = validator(lib)
  let doc: Libxml2.XmlDocument
  try {
    doc = XmlDocument.fromString(xml)
  } catch (error) {
    if (error instanceof XmlParseError) return error.details.map((d) => issue(d.message, undefined, d.line))
    throw error
  }
  try {
    schema.validate(doc)
    return []
  } catch (error) {
    if (error instanceof XmlValidateError) return error.details.map((d) => issue(d.message, d.xpath, d.line))
    throw error
  } finally {
    doc.dispose()
  }
}
