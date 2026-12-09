/**
 * The one error class the Promise API throws. It carries the tagged error's
 * `_tag`, so `catch (e) { if (e instanceof ZatcaError && e._tag === "InvoiceRejected") ... }`
 * reads like `Effect.catchTag`.
 */
import { Cause } from "effect"
import type { Issue } from "../Errors.js"

/** Failure of any `zatca-effect/promise` call. */
export class ZatcaError extends Error {
  /** The Effect error tag: `InvalidInput`, `InvoiceRejected`, `Unauthorized`, `FatooraUnavailable`, `EgsNotReady`, `ValidationFailed`, ... `Defect` for a bug or an unexpected throw. */
  readonly _tag: string
  /** The first rule id, e.g. `BR-KSA-17`, when there is one. */
  readonly code: string | undefined
  /** Every problem ZATCA or the local checks reported; empty when the error has none. */
  readonly issues: ReadonlyArray<Issue>
  /** Whether trying again later can help (`FatooraUnavailable`). */
  readonly retryable: boolean
  /** One-line instruction that resolves it, when known. */
  readonly fix: string | undefined
  /** HTTP status when the error came from FATOORA. */
  readonly status: number | undefined

  constructor(input: {
    readonly _tag: string
    readonly message: string
    readonly code?: string | undefined
    readonly issues?: ReadonlyArray<Issue>
    readonly retryable?: boolean
    readonly fix?: string | undefined
    readonly status?: number | undefined
    readonly cause?: unknown
  }) {
    super(input.message, input.cause === undefined ? undefined : { cause: input.cause })
    this.name = "ZatcaError"
    this._tag = input._tag
    this.code = input.code
    this.issues = input.issues ?? []
    this.retryable = input.retryable ?? false
    this.fix = input.fix
    this.status = input.status
  }
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined

const issuesOf = (e: Record<string, unknown>): ReadonlyArray<Issue> => {
  if (Array.isArray(e.issues)) return e.issues as ReadonlyArray<Issue>
  if (Array.isArray(e.errors)) return e.errors as ReadonlyArray<Issue>
  const report = record(e.report)
  if (report !== undefined && Array.isArray(report.errors)) return report.errors as ReadonlyArray<Issue>
  return []
}

/** Convert whatever an Effect failed with into a `ZatcaError`. */
export const toZatcaError = (cause: Cause.Cause<unknown>): ZatcaError => {
  const failure = Cause.findErrorOption(cause)
  const value = failure._tag === "Some" ? failure.value : Cause.squash(cause)
  const e = record(value)
  if (value instanceof ZatcaError) return value
  if (e !== undefined && typeof e._tag === "string") {
    const issues = issuesOf(e)
    return new ZatcaError({
      _tag: e._tag,
      message: typeof e.message === "string" ? e.message : e._tag,
      code: issues[0]?.code,
      issues,
      retryable: e.retryable === true,
      fix: typeof e.fix === "string" ? e.fix : issues[0]?.fix,
      status: typeof e.status === "number" ? e.status : undefined,
      cause: value
    })
  }
  return new ZatcaError({
    _tag: "Defect",
    message: value instanceof Error ? value.message : String(value),
    cause: value
  })
}
