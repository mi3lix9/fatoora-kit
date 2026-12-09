/**
 * `Fatoora.layer`: the FATOORA HTTP API on top of Effect's `HttpClient`.
 *
 * ## Status handling (invoice endpoints)
 *
 * | Status | Result |
 * |---|---|
 * | 200 | success |
 * | 202 | success, accepted with warnings (`validation.warnings`) |
 * | 208 (clearance) / 409 (reporting) | **success**: hash already submitted within 24 h (announcement 2025-08-06). The body is read leniently |
 * | 303 | clearance switched off by ZATCA. `clear` re-sends the invoice to the reporting endpoint and returns that response (no `clearedXml`); see {@link layerWith} |
 * | 400 | `InvoiceRejected` with every `errorMessages` / `warningMessages` entry as an `Issue` (category `SERVER`); a 400 whose message says clearance is deactivated is handled like 303 |
 * | 401, 403 | `Unauthorized` with a fix hint |
 * | 404, and any other 4xx whose body is the API gateway's `httpCode` / `httpMessage` / `moreInformation` envelope | `FatooraUnavailable` (retryable): ZATCA's gateway answers this intermittently and ZATCA staff say to resubmit the same XML unchanged (forum 922, 1102, 8549, 10011). A client with a wrong `baseUrl` sees the same answer, so check the URL if it never goes away |
 * | other 4xx | `InvoiceRejected` with one synthetic `HTTP-<status>` issue |
 * | 408, 429, 5xx, timeout, network failure | `FatooraUnavailable` (retryable) |
 * | body does not match the schema | `UnexpectedResponse` |
 * | `clear`: a 2xx (not 208) with neither `clearanceStatus` nor `validationResults`; or an answer reached through a redirect the client followed (FATOORA's 303 was hidden) when the method changed, or when the answer has no FATOORA verdict and no outage status | `UnexpectedResponse` (not retryable). A fetch that follows redirects itself can still surface a hidden 303's landing page as `FatooraUnavailable` / `InvoiceRejected`; it never reports the invoice. Use `Zatca.defaultHttp` (`redirect: "manual"`) |
 */
import { Duration, Effect, Layer, Option, Schedule, Schema } from "effect"
import { Base64 } from "effect/encoding"
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import {
  FatooraUnavailable,
  type FatooraError,
  type Issue,
  InvoiceRejected,
  Unauthorized,
  UnexpectedResponse
} from "../Errors.js"
import {
  type Auth,
  type CsidResponse,
  Fatoora,
  type InvoiceRequest,
  type InvoiceResponse,
  type ValidationResults
} from "../Fatoora.js"
import { ZatcaEnv } from "../ZatcaEnv.js"
import { WireAnyBody, type WireAnyBody as WireAny, WireCsidBody, WireInvoiceBody, type WireMessage } from "./Wire.js"

/** Options for {@link layerWith}. */
export interface Options {
  /** Per-attempt time limit. Default 30 seconds. */
  readonly timeout?: Duration.Input
  /**
   * Retry `FatooraUnavailable` for the invoice endpoints (compliance check,
   * report, clear): safe because ZATCA answers a repeated hash with 208/409.
   * Never applied to the CSID endpoints (an OTP is single-use). Off by default.
   */
  readonly retry?: {
    /** Number of retries after the first attempt. */
    readonly times: number
    /** Delay between attempts. Default: exponential from 500 ms. */
    readonly schedule?: Schedule.Schedule<unknown, FatooraError>
  }
}

const DEFAULT_TIMEOUT: Duration.Input = "30 seconds"
const BODY_EXCERPT = 1000

interface Raw {
  readonly status: number
  readonly text: string
  /** Clearance call only: the client followed a redirect, so a possible 303 was hidden from us. */
  readonly redirected?: boolean
}

/** What an endpoint is, for error messages and fix hints. */
interface Op {
  readonly name: string
  readonly kind: "csid" | "invoice"
  /** The call carries an OTP header. */
  readonly otp: boolean
}

const OPS = {
  complianceCsid: { name: "POST /compliance", kind: "csid", otp: true },
  complianceInvoice: { name: "POST /compliance/invoices", kind: "invoice", otp: false },
  productionCsid: { name: "POST /production/csids", kind: "csid", otp: false },
  renewProductionCsid: { name: "PATCH /production/csids", kind: "csid", otp: true },
  report: { name: "POST /invoices/reporting/single", kind: "invoice", otp: false },
  clear: { name: "POST /invoices/clearance/single", kind: "invoice", otp: false }
} as const satisfies Record<string, Op>

/** Fix hints for error codes ZATCA is known to return. */
const FIXES: Record<string, string> = {
  "Invalid-OTP": "Generate a new OTP in the Fatoora portal for this environment (single use, valid about 1 hour) and retry",
  "Missing-ComplianceRequestId": "Call renewProductionCsid with the production CSID credentials, not the compliance CSID",
  "certificate-permissions": "The seller VAT number must equal the VAT number in the CSID certificate (sandbox: 399999999900003)"
}

/** Fix hints for statuses that come without a useful body. */
const STATUS_FIXES: Record<number, string> = {
  406: "FATOORA rejected the Accept / Accept-Version headers; this is a bug in the client, please report it",
  413: "The invoice payload is too large",
  428: "The CSID was renewed but is not compliant yet: run the compliance invoice checks with the returned compliance CSID, then request a new production CSID"
}

const excerpt = (text: string) => text.length > BODY_EXCERPT ? `${text.slice(0, BODY_EXCERPT)}…` : text

const unavailable = (message: string, status?: number) =>
  new FatooraUnavailable({ message, retryable: true, ...(status === undefined ? {} : { status }) })

const unexpected = (op: Op, raw: Raw, why: string) =>
  new UnexpectedResponse({ message: `${op.name}: ${why}`, status: raw.status, body: excerpt(raw.text) })

const toIssue = (m: WireMessage, severity: Issue["severity"]): Issue => {
  const code = m.code ?? "UNKNOWN"
  const message = m.message ?? ""
  // `Issue.category` is a closed enum, so ZATCA's own category rides in the message.
  const text = m.category ? (message === "" ? `(${m.category})` : `${message} (${m.category})`) : message
  const fix = FIXES[code]
  return { code, category: "SERVER", severity, message: text, ...(fix === undefined ? {} : { fix }) }
}

const issues = (messages: ReadonlyArray<WireMessage> | null | undefined, severity: Issue["severity"]) =>
  (messages ?? []).map((m) => toIssue(m, severity))

const decodeBase64 = (value: string): Option.Option<string> => Option.getSuccess(Base64.decodeString(value))

const encodeBase64 = (value: string) => Base64.encode(value)

const clearanceOff = (raw: Raw, body: WireAny | undefined) =>
  raw.status === 303 ||
  (raw.status === 400 &&
    /clearance is (de)?activi?ated|clearance is (switched )?off|clearance is disabled/i.test(
      [body?.message, ...(body?.validationResults?.errorMessages ?? []).map((m) => m.message)].join(" ")
    ))

/**
 * Build the layer with options. `Fatoora.layer` is `layerWith()`.
 *
 * `ZatcaEnv` is read once when the layer is built, so provide the environment
 * layer next to this one.
 *
 * Clearance switched off (HTTP 303, or the 400 "Clearance is deactivated"
 * variant seen in the forum, topic 1819): ZATCA's guidance (Detailed Technical
 * Guideline FAQ; forum topic 991) is to submit the standard invoice through the
 * reporting API. `clear` does exactly that, once, with the same body, and
 * returns the reporting response: `reportingStatus` is set and `clearedXml` is
 * absent, which tells the caller no ZATCA stamp or QR exists for this invoice.
 */
export const layerWith = (options: Options = {}): Layer.Layer<Fatoora, never, ZatcaEnv | HttpClient.HttpClient> =>
  Layer.effect(
    Fatoora,
    Effect.gen(function*() {
      const env = yield* ZatcaEnv
      const http = yield* HttpClient.HttpClient
      const timeout = options.timeout ?? DEFAULT_TIMEOUT

      const send = (input: {
        readonly method: "POST" | "PATCH"
        readonly path: string
        readonly body: unknown
        readonly auth?: Auth
        readonly otp?: string
        readonly clearance?: boolean
      }): Effect.Effect<Raw, FatooraUnavailable> => {
        let request = (input.method === "POST" ? HttpClientRequest.post : HttpClientRequest.patch)(
          `${env.baseUrl}${input.path}`
        ).pipe(
          HttpClientRequest.setHeaders({
            "Accept": "application/json",
            "Accept-Version": "V2",
            "Accept-Language": "en"
          }),
          HttpClientRequest.bodyJsonUnsafe(input.body),
          HttpClientRequest.setHeader("Content-Type", "application/json")
        )
        if (input.auth !== undefined) {
          request = HttpClientRequest.basicAuth(request, input.auth.binarySecurityToken, input.auth.secret)
        }
        if (input.otp !== undefined) request = HttpClientRequest.setHeader(request, "OTP", input.otp)
        if (input.clearance === true) request = HttpClientRequest.setHeader(request, "Clearance-Status", "1")

        // FATOORA only redirects (303) when clearance is switched off, and `clear` needs to see that 303 to fall
        // back to reporting: `Zatca.defaultHttp` uses `redirect: "manual"`. A client that follows redirects hides
        // it, so on the clearance call a response from another URL than the request as sent (after client
        // middleware), with no FATOORA answer in the body and no outage status, is flagged and `clear` fails
        // loudly instead of guessing. A 307/308 path move answered by FATOORA itself still works.
        const followedRedirect = (response: HttpClientResponse.HttpClientResponse, text: string): boolean => {
          if (input.clearance !== true) return false
          // A 3xx means nothing was followed: the 303 reached us and `clearanceOff` handles it.
          if (response.status >= 300 && response.status < 400) return false
          // A followed 303 re-issues the POST as a GET (`HttpClient.followRedirects` keeps that request).
          if (response.request.method !== input.method) return true
          if (response.url === "") return false
          if (response.status === 408 || response.status === 429 || response.status >= 500) return false
          const sent = Option.map(HttpClientRequest.toUrl(response.request), (url) => {
            url.hash = ""
            return url.href
          })
          if (Option.isNone(sent) || response.url === sent.value) return false
          const body = parseAny({ status: 0, text })
          return body?.validationResults == null && body?.clearanceStatus == null && body?.reportingStatus == null
        }
        return http.execute(request).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (text): Raw =>
              followedRedirect(response, text)
                ? { status: response.status, text, redirected: true }
                : { status: response.status, text })
          ),
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () => Effect.fail(unavailable(`${input.method} ${input.path} timed out after ${Duration.format(Duration.fromInputUnsafe(timeout))}`))
          }),
          Effect.catchTag("HttpClientError", (error) =>
            error.reason._tag === "EncodeError" || error.reason._tag === "InvalidUrlError"
              ? Effect.die(error)
              : Effect.fail(unavailable(`${input.method} ${input.path}: ${error.reason._tag}`)))
        )
      }

      const parse = <A, I>(op: Op, raw: Raw, schema: Schema.Codec<A, I>): Effect.Effect<A, UnexpectedResponse> =>
        Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(raw.text).pipe(
          Effect.mapError(() => unexpected(op, raw, "response body does not match the documented shape"))
        )

      const parseAny = (raw: Raw): WireAny | undefined => {
        const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(WireAnyBody))(raw.text)
        return Option.getOrUndefined(decoded)
      }

      /** Every non-success status becomes a typed error. */
      const failure = (op: Op, raw: Raw): Effect.Effect<never, FatooraError> => {
        const { status } = raw
        if (status === 408 || status === 429 || status >= 500) {
          return Effect.fail(unavailable(`${op.name} answered ${status}`, status))
        }
        const body = parseAny(raw)
        const wireErrors = [...(body?.validationResults?.errorMessages ?? []), ...(body?.errors ?? [])]
        const first = wireErrors[0] ?? (body?.code != null ? body : undefined)
        const serverMessage = first?.message ?? ""

        // ZATCA answers a refused OTP with 400 Invalid-OTP; it is a credential failure like a 401.
        if (status === 401 || status === 403 || (op.otp && first?.code === "Invalid-OTP")) {
          const hint = op.otp
            ? "The OTP is wrong or expired (single use, about 1 hour), or this environment does not match the OTP. Generate a new OTP in the Fatoora portal for this environment"
            : op.kind === "csid"
            ? "The CSID token or secret was refused. Use the credentials issued for this environment and request type (compliance CSID for the production CSID call, production CSID for renewal)"
            : "The CSID token or secret was refused, or the certificate expired or was revoked. Check the credentials belong to this environment; renew the production CSID if it expired"
          return Effect.fail(
            new Unauthorized({
              message: `${op.name} answered ${status}${first?.code ? ` ${first.code}` : ""}${serverMessage === "" ? "" : `: ${serverMessage}`}`,
              fix: hint,
              retryable: false
            })
          )
        }

        // The gateway's own envelope is not a verdict on the invoice: resubmit unchanged.
        const gatewayEnvelope = body?.httpCode != null && body.httpMessage != null && body.validationResults == null &&
          wireErrors.length === 0
        if (status === 404 || gatewayEnvelope) {
          const detail = body?.moreInformation ?? body?.httpMessage ?? ""
          return Effect.fail(unavailable(`${op.name} answered ${status} from the gateway${detail === "" ? "" : `: ${detail}`}`, status))
        }

        if (status >= 400 && status < 500) {
          if (status === 400 && body === undefined) {
            return Effect.fail(unexpected(op, raw, "HTTP 400 without a readable error body"))
          }
          const reported = [
            ...issues(body?.validationResults?.errorMessages, "error"),
            ...issues(body?.errors, "error"),
            ...(body?.code != null ? [toIssue(body, "error")] : [])
          ]
          const errors: ReadonlyArray<Issue> = reported.length > 0
            ? reported
            : [{
              code: `HTTP-${status}`,
              category: "SERVER",
              severity: "error",
              message: serverMessage !== "" ? serverMessage : excerpt(raw.text),
              ...(STATUS_FIXES[status] === undefined ? {} : { fix: STATUS_FIXES[status] })
            }]
          const head = errors[0]
          return Effect.fail(
            new InvoiceRejected({
              message: `${op.name} rejected (${status})${head === undefined ? "" : `: ${head.code} ${head.message}`.trimEnd()}`,
              status,
              errors,
              warnings: issues(body?.validationResults?.warningMessages, "warning"),
              retryable: false
            })
          )
        }

        return Effect.fail(unexpected(op, raw, `unexpected HTTP ${status}`))
      }

      const retryUnavailable = <A>(effect: Effect.Effect<A, FatooraError>): Effect.Effect<A, FatooraError> =>
        options.retry === undefined
          ? effect
          : Effect.retry(effect, {
            schedule: options.retry.schedule ?? Schedule.exponential("500 millis"),
            times: options.retry.times,
            while: (error: FatooraError) => error._tag === "FatooraUnavailable"
          })

      const csid = (op: Op, raw: Raw): Effect.Effect<CsidResponse, FatooraError> =>
        raw.status >= 200 && raw.status < 300
          ? parse(op, raw, WireCsidBody).pipe(
            Effect.map((body): CsidResponse => ({
              requestId: String(body.requestID),
              binarySecurityToken: body.binarySecurityToken,
              secret: body.secret,
              dispositionMessage: body.dispositionMessage ?? ""
            }))
          )
          : failure(op, raw)

      const invoice = (op: Op, raw: Raw): Effect.Effect<InvoiceResponse, FatooraError> => {
        const ok = (raw.status >= 200 && raw.status < 300) || raw.status === 409
        if (!ok) return failure(op, raw)
        const duplicate = raw.status === 208 || raw.status === 409
        // A duplicate is success whatever the body looks like.
        const body = duplicate
          ? Effect.orElseSucceed(parse(op, raw, WireInvoiceBody), (): typeof WireInvoiceBody.Type => ({}))
          : parse(op, raw, WireInvoiceBody)
        return Effect.flatMap(body, (b): Effect.Effect<InvoiceResponse, UnexpectedResponse> => {
          if (op === OPS.clear && !duplicate && b.clearanceStatus == null && b.validationResults == null) {
            return Effect.fail(unexpected(op, raw, "the answer has neither clearanceStatus nor validationResults, so the invoice may not be cleared"))
          }
          const results = b.validationResults
          const errors = issues(results?.errorMessages, "error")
          const warnings = issues(results?.warningMessages, "warning")
          const validation: ValidationResults = {
            status: results?.status ?? (errors.length > 0 ? "ERROR" : warnings.length > 0 ? "WARNING" : "PASS"),
            infos: issues(results?.infoMessages, "warning"),
            warnings,
            errors
          }
          const clearedXml = b.clearedInvoice == null ? Option.none() : decodeBase64(b.clearedInvoice)
          return Effect.succeed({
            httpStatus: raw.status,
            validation,
            ...(b.reportingStatus == null ? {} : { reportingStatus: b.reportingStatus }),
            ...(b.clearanceStatus == null ? {} : { clearanceStatus: b.clearanceStatus }),
            ...(Option.isSome(clearedXml) ? { clearedXml: clearedXml.value } : {})
          })
        })
      }

      const invoiceBody = (input: InvoiceRequest) => ({
        invoiceHash: input.invoiceHash,
        uuid: input.uuid,
        invoice: encodeBase64(input.xml)
      })

      const complianceCsid: Fatoora["Service"]["complianceCsid"] = ({ csr, otp }) =>
        send({ method: "POST", path: "/compliance", body: { csr }, otp }).pipe(
          Effect.flatMap((raw) => csid(OPS.complianceCsid, raw)),
          Effect.withSpan("Fatoora.complianceCsid")
        )

      const complianceInvoice: Fatoora["Service"]["complianceInvoice"] = ({ auth, invoice: input }) =>
        retryUnavailable(
          send({ method: "POST", path: "/compliance/invoices", body: invoiceBody(input), auth }).pipe(
            Effect.flatMap((raw) => invoice(OPS.complianceInvoice, raw))
          )
        ).pipe(Effect.withSpan("Fatoora.complianceInvoice"))

      const productionCsid: Fatoora["Service"]["productionCsid"] = ({ auth, complianceRequestId }) =>
        send({
          method: "POST",
          path: "/production/csids",
          body: { compliance_request_id: complianceRequestId },
          auth
        }).pipe(Effect.flatMap((raw) => csid(OPS.productionCsid, raw)), Effect.withSpan("Fatoora.productionCsid"))

      const renewProductionCsid: Fatoora["Service"]["renewProductionCsid"] = ({ auth, csr, otp }) =>
        send({ method: "PATCH", path: "/production/csids", body: { csr }, auth, otp }).pipe(
          Effect.flatMap((raw) => csid(OPS.renewProductionCsid, raw)),
          Effect.withSpan("Fatoora.renewProductionCsid")
        )

      const reportOnce = (auth: Auth, input: InvoiceRequest) =>
        send({ method: "POST", path: "/invoices/reporting/single", body: invoiceBody(input), auth }).pipe(
          Effect.flatMap((raw) => invoice(OPS.report, raw))
        )

      const report: Fatoora["Service"]["report"] = ({ auth, invoice: input }) =>
        retryUnavailable(reportOnce(auth, input)).pipe(Effect.withSpan("Fatoora.report"))

      const clearOnce = (auth: Auth, input: InvoiceRequest) =>
        send({
          method: "POST",
          path: "/invoices/clearance/single",
          body: invoiceBody(input),
          auth,
          clearance: true
        }).pipe(
          Effect.flatMap((raw) =>
            raw.redirected === true
              ? Effect.fail(unexpected(
                OPS.clear,
                raw,
                "the HttpClient followed a redirect, which hides FATOORA's 303 (clearance switched off). Use Zatca.defaultHttp or a fetch client with RequestInit { redirect: \"manual\" }"
              ))
              : clearanceOff(raw, parseAny(raw))
              ? Effect.logWarning("FATOORA clearance is switched off: submitting the standard invoice through the reporting API").pipe(
                Effect.andThen(reportOnce(auth, input))
              )
              : invoice(OPS.clear, raw)
          )
        )

      const clear: Fatoora["Service"]["clear"] = ({ auth, invoice: input }) =>
        retryUnavailable(clearOnce(auth, input)).pipe(Effect.withSpan("Fatoora.clear"))

      return Fatoora.of({
        complianceCsid,
        complianceInvoice,
        productionCsid,
        renewProductionCsid,
        report,
        clear
      })
    })
  )

/**
 * The FATOORA API over `HttpClient` with a 30 s timeout and no retry.
 * Needs `ZatcaEnv` and an `HttpClient`: `Zatca.defaultHttp`, or your own client with its own options
 * (proxy, headers) and `redirect: "manual"` (a fetch `RequestInit`). The 303 clearance fallback needs to see
 * the 303: with a client that follows redirects, a clearance answer from a followed redirect fails with
 * `UnexpectedResponse` instead (never a guess), and `HttpClient.followRedirects` must not wrap the client.
 */
export const layer: Layer.Layer<Fatoora, never, ZatcaEnv | HttpClient.HttpClient> = layerWith()
