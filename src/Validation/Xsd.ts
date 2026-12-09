/**
 * XSD stage: validates an invoice against the OASIS UBL 2.1 Invoice schema
 * with libxml2 (WASM, in-process, synchronous after module load).
 */
import {
  XmlBufferInputProvider,
  XmlDocument,
  XmlParseError,
  XmlValidateError,
  XsdValidator,
  xmlCleanupInputProvider,
  xmlRegisterInputProvider
} from "libxml2-wasm"
import type { Issue } from "../Errors.js"
import { xsdFiles } from "./xsd.generated.js"

const ENTRY = "maindoc/UBL-Invoice-2.1.xsd"

let cached: XsdValidator | undefined

/** Compiles the UBL Invoice schema once; its imports resolve from the bundled files. */
const validator = (): XsdValidator => {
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

/** Validates `xml` against the UBL 2.1 Invoice XSD; returns one issue per schema error. */
export const validateXsd = (xml: string): ReadonlyArray<Issue> => {
  const schema = validator()
  let doc: XmlDocument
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
