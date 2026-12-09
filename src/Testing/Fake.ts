/**
 * The fake FATOORA behind `ZatcaTest`: behaves like the developer-portal
 * sandbox. It issues real X.509 certificates for the CSR's key (signed by an
 * in-memory test CA), checks the compliance samples ZATCA requires before it
 * hands out a production CSID, verifies each invoice's hash, signature and
 * certificate, detects duplicates (208/409), and follows a script of outcomes.
 */
import { sha256 } from "@noble/hashes/sha2.js"
import { Effect, Redacted } from "effect"
import { issueCertificate, readCsr, serialFrom, tokenOf } from "./Ca.js"
import { toBase64 } from "../Crypto/Der.js"
import {
  FatooraUnavailable,
  InvoiceRejected,
  Unauthorized,
  type FatooraError,
  type Issue
} from "../Errors.js"
import type { Auth, CsidResponse, InvoiceRequest, InvoiceResponse } from "../Fatoora.js"
import { Fatoora } from "../Fatoora.js"
import * as Hash from "../Hash.js"
import { NS } from "../Hash.js"
import * as Qr from "../Qr/index.js"
import * as Signature from "../Signature.js"
import { parse } from "../Xml/index.js"
import type { XmlDocument } from "../Xml/index.js"

/**
 * What a scripted call does:
 * - `"reported"` / `"cleared"`: succeed (the default when the script is empty)
 * - `"already-submitted"`: 409 on reporting, 208 on clearance, a success
 * - `` `warning:${code}` ``: succeed with HTTP 202 and that warning
 * - `` `rejected:${code}` ``: HTTP 400 `InvoiceRejected` with that rule id
 * - `"unavailable"`: `FatooraUnavailable` (retryable)
 * - `"unauthorized"`: `Unauthorized`
 */
export type Outcome =
  | "reported"
  | "cleared"
  | "already-submitted"
  | "unavailable"
  | "unauthorized"
  | `warning:${string}`
  | `rejected:${string}`

/** One call the fake received, for assertions ("nothing was sent"). */
export interface Call {
  readonly endpoint: "complianceCsid" | "complianceInvoice" | "productionCsid" | "renewProductionCsid" | "report" | "clear"
  /** Invoice UUID, for the invoice endpoints. */
  readonly uuid?: string
  /** Invoice hash, for the invoice endpoints. */
  readonly invoiceHash?: string
  /** What the fake answered: `ok`, `duplicate` or the error tag. */
  readonly result: string
}

export interface FakeOptions {
  readonly script: Array<Outcome>
  readonly compliance: Array<Outcome>
  readonly otp?: string
  readonly validityDays: number
  readonly now: () => number
}

interface Issued {
  readonly secret: string
  readonly requestId: string
  readonly kind: "compliance" | "production"
  readonly certificate: string
  readonly publicKey: Uint8Array
  readonly subject: Uint8Array
  readonly title: string
  /** Compliance documents ZATCA still wants, by name. */
  readonly pending: Set<string>
}

const DAY = 24 * 60 * 60 * 1000

const serverIssue = (code: string, message: string, fix?: string): Issue => ({
  code,
  category: "SERVER",
  severity: "error",
  message,
  ...(fix === undefined ? {} : { fix })
})

const rejected = (message: string, errors: ReadonlyArray<Issue>, status = 400) =>
  new InvoiceRejected({ message, status, errors, warnings: [], retryable: false })

const required = (title: string): ReadonlyArray<string> => {
  const docs = ["", "_CREDIT_NOTE", "_DEBIT_NOTE"]
  return [
    ...(title.charAt(0) === "1" ? docs.map((d) => `STANDARD${d}`) : []),
    ...(title.charAt(1) === "1" ? docs.map((d) => `SIMPLIFIED${d}`) : [])
  ]
}

/** Build the fake `Fatoora` and the call log. */
export const makeFake = (options: FakeOptions) => {
  const calls: Array<Call> = []
  const byToken = new Map<string, Issued>()
  const submitted = new Map<string, string>()
  let counter = 0

  const record = (call: Call) => {
    calls.push(call)
  }

  const issue = (input: {
    readonly kind: Issued["kind"]
    readonly publicKey: Uint8Array
    readonly subject: Uint8Array
    readonly title: string
  }): CsidResponse => {
    counter += 1
    const now = options.now()
    const der = issueCertificate({
      publicKey: input.publicKey,
      subject: input.subject,
      serial: serialFrom(`${input.kind}-${counter}-${toBase64(input.publicKey)}`),
      notBefore: now,
      notAfter: now + options.validityDays * DAY
    })
    const token = tokenOf(der)
    const secret = toBase64(sha256(new TextEncoder().encode(`secret-${counter}-${token}`)))
    const requestId = String(1000000000000 + counter)
    byToken.set(token, {
      secret,
      requestId,
      kind: input.kind,
      certificate: toBase64(der),
      publicKey: input.publicKey,
      subject: input.subject,
      title: input.title,
      pending: new Set(input.kind === "compliance" ? required(input.title) : [])
    })
    return {
      requestId,
      binarySecurityToken: token,
      secret: Redacted.make(secret),
      dispositionMessage: "ISSUED"
    }
  }

  const authenticate = (auth: Auth, kind: Issued["kind"]): Effect.Effect<Issued, Unauthorized> => {
    const found = byToken.get(auth.binarySecurityToken)
    return found !== undefined && found.kind === kind && found.secret === Redacted.value(auth.secret)
      ? Effect.succeed(found)
      : Effect.fail(new Unauthorized({
        message: "The CSID token or secret was not issued by this FATOORA (or is the wrong kind for this endpoint)",
        fix: kind === "compliance" ? "Use the compliance CSID credentials" : "Use the production CSID credentials",
        retryable: false
      }))
  }

  const checkOtp = (otp: string): Effect.Effect<void, Unauthorized> =>
    options.otp === undefined || options.otp === otp
      ? Effect.void
      : Effect.fail(new Unauthorized({
        message: "Invalid-OTP: the OTP is wrong or expired",
        fix: "Generate a new OTP in the Fatoora portal and retry",
        retryable: false
      }))

  const csr = (text: string): Effect.Effect<ReturnType<typeof readCsr>, InvoiceRejected> =>
    Effect.try({ try: () => readCsr(text), catch: () => rejected("Invalid-CSR: the CSR could not be read", [serverIssue("Invalid-CSR", "The CSR is not a valid PKCS#10 request")]) }).pipe(
      Effect.flatMap((parsed) =>
        !parsed.signatureValid
          ? Effect.fail(rejected("Invalid-CSR: bad CSR signature", [serverIssue("Invalid-CSR", "The CSR signature does not verify")]))
          : parsed.title === undefined
          ? Effect.fail(rejected("Invalid-CSR: no title", [serverIssue("Invalid-CSR", "The CSR has no invoice type (title) in its subject alternative name")]))
          : Effect.succeed(parsed)
      )
    )

  const complianceCsid: Fatoora["Service"]["complianceCsid"] = ({ csr: text, otp }) =>
    Effect.gen(function*() {
      yield* checkOtp(otp)
      const parsed = yield* csr(text)
      return issue({ kind: "compliance", publicKey: parsed.publicKey, subject: parsed.subject, title: parsed.title! })
    }).pipe(Effect.tapError((e) => Effect.sync(() => record({ endpoint: "complianceCsid", result: e._tag }))), Effect.tap(() => Effect.sync(() => record({ endpoint: "complianceCsid", result: "ok" }))))

  const productionCsid: Fatoora["Service"]["productionCsid"] = ({ auth, complianceRequestId }) =>
    Effect.gen(function*() {
      const compliance = yield* authenticate(auth, "compliance")
      if (compliance.requestId !== complianceRequestId) {
        return yield* rejected("Invalid compliance_request_id", [serverIssue("Invalid-Request", "compliance_request_id does not belong to this CSID")])
      }
      if (compliance.pending.size > 0) {
        return yield* rejected(`Compliance checks incomplete: ${[...compliance.pending].join(", ")}`, [
          serverIssue("Missing-ComplianceSteps", `The compliance checks for ${[...compliance.pending].join(", ")} have not passed`, "Send a compliance invoice of every type the CSR title declares")
        ])
      }
      return issue({ kind: "production", publicKey: compliance.publicKey, subject: compliance.subject, title: compliance.title })
    }).pipe(Effect.tapError((e) => Effect.sync(() => record({ endpoint: "productionCsid", result: e._tag }))), Effect.tap(() => Effect.sync(() => record({ endpoint: "productionCsid", result: "ok" }))))

  const renewProductionCsid: Fatoora["Service"]["renewProductionCsid"] = ({ auth, csr: text, otp }) =>
    Effect.gen(function*() {
      yield* authenticate(auth, "production")
      yield* checkOtp(otp)
      const parsed = yield* csr(text)
      return issue({ kind: "production", publicKey: parsed.publicKey, subject: parsed.subject, title: parsed.title! })
    }).pipe(Effect.tapError((e) => Effect.sync(() => record({ endpoint: "renewProductionCsid", result: e._tag }))), Effect.tap(() => Effect.sync(() => record({ endpoint: "renewProductionCsid", result: "ok" }))))

  const text = (doc: XmlDocument, ns: string, local: string): string | undefined =>
    doc.getElementsByTagNameNS(ns, local).item(0)?.textContent?.trim()

  /** The shared invoice pipeline of compliance, reporting and clearance. */
  const invoice = (
    endpoint: "complianceInvoice" | "report" | "clear",
    input: { readonly auth: Auth; readonly invoice: InvoiceRequest }
  ): Effect.Effect<InvoiceResponse, FatooraError> =>
    Effect.gen(function*() {
      const queue = endpoint === "complianceInvoice" ? options.compliance : options.script
      const scripted = queue.shift()
      if (scripted === "unavailable") {
        return yield* new FatooraUnavailable({ message: `${endpoint}: scripted outage`, status: 503, retryable: true })
      }
      if (scripted === "unauthorized") {
        return yield* new Unauthorized({ message: `${endpoint}: scripted 401`, fix: "Renew or replace the CSID", retryable: false })
      }
      if (scripted?.startsWith("rejected:") === true) {
        const code = scripted.slice("rejected:".length)
        return yield* rejected(`${endpoint} rejected (400): ${code}`, [serverIssue(code, `Scripted rejection ${code}`, "This outcome came from ZatcaTest's script")])
      }

      const issued = yield* authenticate(input.auth, endpoint === "complianceInvoice" ? "compliance" : "production")
      const doc = yield* parse(input.invoice.xml).pipe(
        Effect.mapError((e) => rejected("Invalid XML", [serverIssue("INVALID-XML", e.message)]))
      )
      const actualHash = yield* Hash.invoice(input.invoice.xml).pipe(
        Effect.mapError((e) => rejected("Invalid XML", [serverIssue("INVALID-XML", e.message)]))
      )
      if (actualHash !== input.invoice.invoiceHash) {
        return yield* rejected("Invalid invoice hash", [serverIssue("invalid-invoice-hash", `The invoiceHash ${input.invoice.invoiceHash} is not the hash of the invoice (${actualHash})`)])
      }
      const signatureIssues = yield* Signature.verify(input.invoice.xml).pipe(
        Effect.mapError((e) => rejected("Invalid XML", [serverIssue("INVALID-XML", e.message)]))
      )
      if (signatureIssues.length > 0) {
        return yield* rejected("Invalid signature", signatureIssues.map((i) => ({ ...i, category: "SERVER" as const })))
      }
      const embedded = text(doc, "http://www.w3.org/2000/09/xmldsig#", "X509Certificate")
      if (embedded !== issued.certificate) {
        return yield* rejected("Invalid certificate", [serverIssue("Invalid-Certificate", "The invoice was not signed with the certificate of this CSID", "Sign with the CSID certificate of the environment you submit to")])
      }

      const simplified = Qr.isSimplified(doc)
      const typeCode = text(doc, NS.cbc, "InvoiceTypeCode")
      const name = `${simplified ? "SIMPLIFIED" : "STANDARD"}${typeCode === "381" ? "_CREDIT_NOTE" : typeCode === "383" ? "_DEBIT_NOTE" : ""}`

      if (endpoint === "complianceInvoice") {
        issued.pending.delete(name)
        return {
          httpStatus: 200,
          validation: { status: "PASS", infos: [], warnings: [], errors: [] },
          ...(simplified ? { reportingStatus: "REPORTED" } : { clearanceStatus: "CLEARED" })
        } satisfies InvoiceResponse
      }
      if (endpoint === "report" && !simplified) {
        return yield* rejected("Wrong endpoint", [serverIssue("WRONG-ENDPOINT", "Standard invoices must be cleared, not reported")])
      }
      if (endpoint === "clear" && simplified) {
        return yield* rejected("Wrong endpoint", [serverIssue("WRONG-ENDPOINT", "Simplified invoices must be reported, not cleared")])
      }

      const duplicate = scripted === "already-submitted" || submitted.has(actualHash)
      submitted.set(actualHash, input.invoice.xml)
      const warnings: Array<Issue> = scripted?.startsWith("warning:") === true
        ? [{ code: scripted.slice("warning:".length), category: "SERVER", severity: "warning", message: `Scripted warning ${scripted.slice("warning:".length)}` }]
        : []
      return {
        httpStatus: duplicate ? (endpoint === "report" ? 409 : 208) : warnings.length > 0 ? 202 : 200,
        validation: { status: warnings.length > 0 ? "WARNING" : "PASS", infos: [], warnings, errors: [] },
        ...(endpoint === "report" ? { reportingStatus: "REPORTED" } : { clearanceStatus: "CLEARED", clearedXml: input.invoice.xml })
      } satisfies InvoiceResponse
    }).pipe(
      Effect.tap((response) =>
        Effect.sync(() => record({
          endpoint,
          uuid: input.invoice.uuid,
          invoiceHash: input.invoice.invoiceHash,
          result: response.httpStatus === 208 || response.httpStatus === 409 ? "duplicate" : "ok"
        }))),
      Effect.tapError((e) =>
        Effect.sync(() => record({ endpoint, uuid: input.invoice.uuid, invoiceHash: input.invoice.invoiceHash, result: e._tag })))
    )

  const service: Fatoora["Service"] = {
    complianceCsid,
    complianceInvoice: (input) => invoice("complianceInvoice", input),
    productionCsid,
    renewProductionCsid,
    report: (input) => invoice("report", input),
    clear: (input) => invoice("clear", input)
  }
  return { service, calls }
}
