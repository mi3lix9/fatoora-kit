/**
 * The one error class the Promise API throws. It carries the tagged error's
 * `_tag`, so `catch (e) { if (e instanceof ZatcaError && e._tag === "InvoiceRejected") ... }`
 * reads like `Effect.catchTag`.
 */
import { Cause, Predicate } from "effect"
import type { Issue } from "../Errors.js"
import { messageOf, tagOf } from "../internal/errorInfo.js"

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

const issuesOf = (e: { readonly [x: PropertyKey]: unknown }): ReadonlyArray<Issue> => {
  if (Array.isArray(e.issues)) return e.issues as ReadonlyArray<Issue>
  if (Array.isArray(e.errors)) return e.errors as ReadonlyArray<Issue>
  if (Predicate.isObject(e.report) && Array.isArray(e.report.errors)) return e.report.errors as ReadonlyArray<Issue>
  return []
}

/** Convert whatever an Effect failed with into a `ZatcaError`. */
export const toZatcaError = (cause: Cause.Cause<unknown>): ZatcaError => {
  const failure = Cause.findErrorOption(cause)
  const value = failure._tag === "Some" ? failure.value : Cause.squash(cause)
  if (value instanceof ZatcaError) return value
  const tag = tagOf(value)
  if (tag !== undefined && Predicate.isObject(value)) {
    const issues = issuesOf(value)
    return new ZatcaError({
      _tag: tag,
      message: messageOf(value) ?? tag,
      code: issues[0]?.code,
      issues,
      retryable: value.retryable === true,
      fix: Predicate.isString(value.fix) ? value.fix : issues[0]?.fix,
      status: Predicate.isNumber(value.status) ? value.status : undefined,
      cause: value
    })
  }
  return new ZatcaError({
    _tag: "Defect",
    message: value instanceof Error ? value.message : String(value),
    cause: value
  })
}
