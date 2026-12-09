/** One mapping of a `Schema` decoding failure to our `Issue`s, shared by every constructor that validates input with a schema. */
import { type Schema, SchemaIssue } from "effect"
import type { Issue } from "../Errors.js"

/** The rule id of the ZATCA / EN 16931 rule a malformed field breaks, `INPUT-SCHEMA` when it is not one of them. */
const schemaCode = (path: ReadonlyArray<string | number>): string => {
  const key = path.join(".")
  if (key === "issueDate" || key.endsWith("Date") || key.endsWith("start") || key.endsWith("end")) return "BR-KSA-F-01"
  if (key === "issueTime" || key.endsWith("issueTime")) return "BR-KSA-F-02"
  if (key === "seller.vatNumber") return "BR-KSA-39"
  if (key === "buyer.vatNumber") return "BR-KSA-44"
  if (key === "number") return "BR-02"
  return "INPUT-SCHEMA"
}

/** Every problem of a schema error as an `INPUT` issue with the path to the field. `input` names the type in the fix hint. */
export const schemaIssues = (error: Schema.SchemaError, input: string): ReadonlyArray<Issue> =>
  SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map((entry): Issue => {
    const path = (entry.path ?? []).map((segment) => (typeof segment === "number" ? segment : String(segment)))
    return {
      code: schemaCode(path),
      category: "INPUT",
      severity: "error",
      message: entry.message,
      fix: path.length === 0 ? `Pass an object as documented for ${input}` : `Correct the value at ${path.join(".")}`,
      path
    }
  })
