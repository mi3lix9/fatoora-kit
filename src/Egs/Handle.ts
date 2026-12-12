/**
 * The EGS handle: everything one device does. Implementation behind `Egs.make`,
 * `Egs.load` and `Egs.list`; read `Egs/index.ts` for the public surface.
 */
import { Clock, DateTime, Effect, Option } from "effect"
import { carriedStage, pihStage, qrStage, signatureStage } from "./Checks.js"
import type { Stage } from "./Checks.js"
import { sample, sampleOrder } from "./Samples.js"
import { INITIAL_PIH, Record } from "./Record.js"
import type { ChainHead, Credentials, KeyRef } from "./Record.js"
import { reportOf, validate } from "./Validate.js"
import { type Certificate, parse as parseCertificate } from "../Crypto/Certificate.js"
import * as Csr from "../Crypto/Csr.js"
import {
  CryptoError,
  EgsNotFound,
  EgsNotReady,
  EgsStoreError,
  InvalidInput,
  InvoiceRejected,
  ValidationFailed,
  XmlError,
  type FatooraError,
  type Issue,
  type ValidationReport
} from "../Errors.js"
import { EgsStore } from "../EgsStore.js"
import { Fatoora } from "../Fatoora.js"
import type { Auth, InvoiceResponse } from "../Fatoora.js"
import * as Invoice from "../Invoice/index.js"
import { Info, type Seller, Signed, Submitted } from "../Invoice/Model.js"
import { Outbox, type OutboxError } from "../Outbox/Core.js"
import * as Qr from "../Qr/index.js"
import * as Signature from "../Signature.js"
import { Signer } from "../Signer.js"
import { parse as parseXml } from "../Xml/index.js"
import { ZatcaEnv } from "../ZatcaEnv.js"

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** How far an EGS got: `created` (keys only), `compliance` (compliance CSID, checks pending) or `production` (can sign). */
export type Lifecycle = "created" | "compliance" | "production"

/** What `egs.status` reports. */
export interface Status {
  readonly id: string
  /** The environment the EGS was created (and must be used) in. */
  readonly env: Record["env"]
  readonly stage: Lifecycle
  /** The certificate in use (production, else compliance). Absent while `created`. */
  readonly certificate?: {
    /** Certificate serial number, decimal. */
    readonly serial: string
    /** Validity end, ISO timestamp. */
    readonly expiresAt: string
  }
  /** The last signed invoice: the next one gets `icv + 1` and `pih = hash`. */
  readonly chain: ChainHead
  /** Things to act on, e.g. a certificate that expires within 30 days. Empty when all is well. */
  readonly warnings: ReadonlyArray<string>
}

/**
 * `egs.submit` could not reach FATOORA and queued the simplified invoice in the
 * `Outbox` (provided by the app). It is signed and may be handed to the
 * customer; `outbox.drain` reports it later, inside the 24 hour window.
 */
export interface Queued {
  readonly status: "QUEUED"
  /** Why it was queued. */
  readonly reason: string
  readonly invoiceUuid: string
  readonly egsId: string
}

/** Every service the handle can need. Each method names the subset it uses. */
export type Services = EgsStore | Signer | Fatoora | ZatcaEnv

export type StoreError = EgsNotFound | EgsStoreError
export type SignError = StoreError | EgsNotReady | InvalidInput | CryptoError | XmlError
export type OnboardError = SignError | FatooraError
export type SubmitError = StoreError | EgsNotReady | InvalidInput | ValidationFailed | XmlError | FatooraError | OutboxError

/**
 * One EGS device. Obtain it from `Egs.make`, `Egs.load` or `Egs.list`. It only
 * holds the device id: every method reads fresh state from the `EgsStore`, so
 * handles never go stale and can be shared freely.
 */
export interface Handle {
  /** The id you gave `Egs.make`. */
  readonly id: string
  /** The stored `Record` (identity, key, credentials, chain). Contains secrets: do not log it. */
  readonly record: Effect.Effect<Record, StoreError, EgsStore>
  /** Where the device is in its life cycle, its certificate expiry and the chain head. Fresh on every run. */
  readonly status: Effect.Effect<Status, StoreError | CryptoError, EgsStore>
  /**
   * Onboard: CSR, compliance CSID, the compliance sample invoices ZATCA requires
   * (an invoice, a credit note and a debit note for every kind in `issues`), then
   * the production CSID.
   *
   * Resumable: if it fails midway (an outage, a rejected sample) call it again;
   * the compliance CSID is kept and the OTP is not consumed again. Compliance
   * samples use a throwaway chain and never advance the production chain.
   * `restart: true` discards the saved compliance CSID and starts over with `otp`.
   * Does nothing when the EGS is already onboarded.
   */
  readonly onboard: (input: { readonly otp: string; readonly restart?: boolean }) => Effect.Effect<Status, OnboardError, EgsStore | Signer | Fatoora | ZatcaEnv>
  /**
   * Renew the production CSID before it expires (PATCH with a new CSR and a fresh OTP).
   * `rotateKey: true` generates a new key pair for the new certificate. Nothing is
   * saved unless ZATCA accepts the renewal.
   */
  readonly renew: (input: { readonly otp: string; readonly rotateKey?: boolean }) => Effect.Effect<Status, OnboardError, EgsStore | Signer | Fatoora | ZatcaEnv>
  /**
   * Sign an invoice built with `Invoice.simplified` / `Invoice.standard`.
   *
   * Fills the seller from the EGS (an input seller must equal it or be absent),
   * checks the kind is in the EGS's `issues`, then inside `EgsStore.advance` sets
   * `icv = head.icv + 1` and `pih = head.hash`, writes the UBL XML and signs it
   * with the production certificate (XAdES, QR). Safe to call concurrently: the
   * store hands out each ICV once. Fails with `EgsNotReady` before onboarding,
   * on an environment mismatch, for a kind the EGS may not issue, or when the
   * certificate has expired.
   */
  readonly sign: (info: Info) => Effect.Effect<Signed, SignError, EgsStore | Signer | ZatcaEnv>
  /**
   * Run every local check without calling ZATCA: the XML rules (XSD, EN 16931, KSA),
   * QR, SIGNATURE and PIH. `options.previousHash` is the hash the previous invoice
   * must have; without it PIH is checked for ICV 1 and against the chain head.
   * Returns the report; it does not fail on errors. Issue codes are the official SDK's.
   *
   * Stricter than the SDK on purpose: QR and SIGNATURE are checked on every invoice
   * signed here, standard ones too (the SDK verifies them only for simplified invoices),
   * and the PIH is compared with the chain, not with one configured value.
   */
  readonly check: (signed: Signed, options?: { readonly previousHash?: string }) => Effect.Effect<ValidationReport, StoreError | XmlError, EgsStore>
  /**
   * Report a simplified invoice (`POST /invoices/reporting/single`). Does not run `check`
   * and does not queue; use `submit` for that. 409 (already reported) is a success with
   * status `ALREADY_SUBMITTED`.
   */
  readonly report: (signed: Signed) => Effect.Effect<Submitted, StoreError | EgsNotReady | InvalidInput | FatooraError | XmlError, EgsStore | Fatoora | ZatcaEnv>
  /**
   * Clear a standard invoice (`POST /invoices/clearance/single`). The result has
   * `clearedXml` (ZATCA's stamped XML: the legal invoice) and `clearedQr`. 208
   * (already cleared) is a success with status `ALREADY_SUBMITTED`.
   */
  readonly clear: (signed: Signed) => Effect.Effect<Submitted, StoreError | EgsNotReady | InvalidInput | FatooraError | XmlError, EgsStore | Fatoora | ZatcaEnv>
  /**
   * The one call most apps need: `check` first (fails with `ValidationFailed`, and
   * sends nothing, when there are errors), then `report` for a simplified invoice or
   * `clear` for a standard one. When FATOORA is unavailable and an `Outbox` is
   * provided, a simplified invoice is queued and the result is `Queued`.
   */
  readonly submit: (signed: Signed) => Effect.Effect<Submitted | Queued, SubmitError, EgsStore | Fatoora | ZatcaEnv>
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

const EXPIRY_WARNING_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

/** Epoch millis of an ISO timestamp; none when it does not parse. */
const millisOf = (value: string): Option.Option<number> => Option.map(DateTime.make(value), DateTime.toEpochMillis)

const getRecord = Effect.fnUntraced(function*(id: string) {
  const store = yield* EgsStore
  const found = yield* store.get(id)
  if (Option.isNone(found)) {
    return yield* new EgsNotFound({ id, message: `no EGS with id "${id}". Create it with Egs.make, or check the id and the EgsStore layer` })
  }
  return found.value
})

const UPDATE_ATTEMPTS = 5

/**
 * Read, change and save a record, re-reading when another writer got in between.
 *
 * `change` runs on a fresh read and cannot touch the chain: the chain written is always the store's
 * own. The record is read again right before it is written, so a sign that landed since the first
 * read is picked up even when the store does not bump `version` on `advance` (such a store breaks the
 * `EgsStore` contract and is caught by `EgsStore.conformance`). A rejected save is retried, up to
 * `UPDATE_ATTEMPTS` times, whenever the stored version moved: stores report a stale version in their
 * own words (a callback store cannot use ours), so the version is compared instead of the message.
 */
const update = Effect.fnUntraced(function*(id: string, change: (record: Record) => Record) {
  const store = yield* EgsStore
  for (let attempt = 1;; attempt++) {
    const read = yield* getRecord(id)
    const fresh = yield* getRecord(id)
    const moved = fresh.version !== read.version || fresh.chain.icv !== read.chain.icv || fresh.chain.hash !== read.chain.hash
    if (!moved) {
      const saved = yield* Effect.result(store.save(new Record({ ...change(fresh), chain: fresh.chain })))
      if (saved._tag === "Success") break
      const now = yield* getRecord(id)
      if (now.version === fresh.version || attempt >= UPDATE_ATTEMPTS) return yield* saved.failure
    } else if (attempt >= UPDATE_ATTEMPTS) {
      return yield* new EgsStoreError({ message: `EGS "${id}" kept changing while it was being updated (${UPDATE_ATTEMPTS} attempts)` })
    }
  }
  return yield* getRecord(id)
})

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The record's environment must be the one the app provides. */
const requireEnv = Effect.fnUntraced(function*(record: Record) {
  const env = yield* ZatcaEnv
  if (env.name !== record.env) {
    return yield* new EgsNotReady({
      id: record.id,
      message: `EGS "${record.id}" was created in ${record.env} but this program runs against ${env.name}`,
      fix: `Run it with the ${record.env} Zatca layer (ZatcaEnv.${capitalize(record.env)}), or create and onboard a new EGS for ${env.name}`
    })
  }
  return env
})

const requireProduction = (record: Record): Effect.Effect<Credentials, EgsNotReady> =>
  record.production === undefined
    ? Effect.fail(new EgsNotReady({
      id: record.id,
      message: `EGS "${record.id}" has no production CSID yet (stage: ${record.compliance === undefined ? "created" : "compliance"})`,
      fix: "Run egs.onboard({ otp }) with a fresh OTP from the Fatoora portal"
    }))
    : Effect.succeed(record.production)

const authOf = (credentials: Credentials): Auth => ({
  binarySecurityToken: credentials.binarySecurityToken,
  secret: credentials.secret
})

/** The invoice builder defaults `address.country` to "SA"; do the same before comparing sellers. */
const withCountry = (seller: Seller): Seller => ({ ...seller, address: { ...seller.address, country: seller.address.country ?? "SA" } })

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    typeof v === "object" && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v)

const inputError = (message: string, issue: Omit<Issue, "category" | "severity" | "message">) =>
  new InvalidInput({ message, issues: [{ category: "INPUT", severity: "error", message, ...issue }] })

/** Add ICV and PIH, write the XML and sign it. The shared core of `egs.sign` and the compliance samples. */
const signChained = Effect.fnUntraced(function*(input: {
  readonly info: Info
  readonly certificate: Certificate
  readonly key: KeyRef
  readonly egsId: string
  readonly head: ChainHead
}) {
  const chained = new Info({ ...input.info, icv: input.head.icv + 1, pih: input.head.hash })
  const result = yield* Signature.sign({ xml: Invoice.toXml(chained), certificate: input.certificate, key: input.key })
  return new Signed({ invoice: chained, xml: result.xml, hash: result.hash, qr: result.qr, egsId: input.egsId })
})

const makeCsr = (record: Record, env: ZatcaEnv["Service"], key: KeyRef) => {
  const a = record.seller.address
  return Csr.make({
    env,
    commonName: `${record.device.solution}-${record.device.serial}-${record.seller.vatNumber}`,
    seller: { name: record.seller.name, vatNumber: record.seller.vatNumber },
    device: record.device,
    branch: record.branch,
    issues: record.issues,
    address: [a.building, a.street, a.district, a.city, a.postalCode].filter((part) => part !== undefined && part !== "").join(" "),
    key
  })
}

/**
 * ZATCA answers a compliance sample it already holds with HTTP 406 and the code "Submitted before"
 * (forum topics 8432, 8996, 8219). Only that status counts: any other rejection that merely mentions
 * the words (a 400 validation error, say) is a real failure.
 */
const submittedBefore = (error: InvoiceRejected): boolean =>
  error.status === 406 && error.errors.some((issue) => /submitted before|already completed/i.test(`${issue.code} ${issue.message}`))

const certificateInfo = Effect.fnUntraced(function*(record: Record) {
  const credentials = record.production ?? record.compliance
  if (credentials === undefined) return undefined
  const certificate = yield* parseCertificate(credentials.binarySecurityToken)
  return { serial: certificate.serialNumber, expiresAt: credentials.expiresAt ?? certificate.notAfter }
})

const statusOf = Effect.fnUntraced(function*(record: Record) {
  const certificate = yield* certificateInfo(record)
  const now = yield* Clock.currentTimeMillis
  const warnings: Array<string> = []
  if (certificate !== undefined) {
    const expiry = millisOf(certificate.expiresAt)
    const left = Option.isSome(expiry) ? expiry.value - now : Number.POSITIVE_INFINITY
    if (left < 0) warnings.push(`The certificate expired on ${certificate.expiresAt}: run egs.renew({ otp }) (or egs.onboard if it never reached production)`)
    else if (left < EXPIRY_WARNING_DAYS * DAY_MS) {
      warnings.push(`The certificate expires on ${certificate.expiresAt} (in ${Math.ceil(left / DAY_MS)} days): run egs.renew({ otp }) with a fresh OTP`)
    }
  }
  const stage: Lifecycle = record.production !== undefined ? "production" : record.compliance !== undefined ? "compliance" : "created"
  return {
    id: record.id,
    env: record.env,
    stage,
    ...(certificate === undefined ? {} : { certificate }),
    chain: record.chain,
    warnings
  } satisfies Status
})

/** Send every compliance sample with the compliance certificate. A sample ZATCA says it already has counts as done. */
const complianceChecks = Effect.fnUntraced(function*(record: Record, credentials: Credentials) {
  const fatoora = yield* Fatoora
  const certificate = yield* parseCertificate(credentials.binarySecurityToken)
  let head: ChainHead = { icv: 0, hash: INITIAL_PIH }
  for (const { kind, type } of sampleOrder(record.issues)) {
    const info = yield* sample(record, { kind, type })
    const signed = yield* signChained({ info, certificate, key: record.key, egsId: record.id, head })
    head = { icv: head.icv + 1, hash: signed.hash }
    const response = yield* fatoora.complianceInvoice({
      auth: authOf(credentials),
      invoice: { invoiceHash: signed.hash, uuid: info.uuid, xml: signed.xml }
    }).pipe(
      Effect.catchTag("InvoiceRejected", (error) =>
        submittedBefore(error) ? Effect.succeed(undefined) : Effect.fail(error))
    )
    if (response !== undefined && response.validation.errors.length > 0) {
      return yield* new InvoiceRejected({
        message: `Compliance check of the ${kind} ${type} sample failed: ${response.validation.errors[0]?.code ?? ""}`,
        status: response.httpStatus,
        errors: response.validation.errors,
        warnings: response.validation.warnings,
        retryable: false
      })
    }
    yield* Effect.logDebug(`compliance sample ${kind} ${type}: ${response?.validation.status ?? "already completed"}`)
  }
})

const toSubmitted = Effect.fnUntraced(function*(response: InvoiceResponse, mode: "report" | "clear") {
  const duplicate = response.httpStatus === 208 || response.httpStatus === 409
  const warnings = response.validation.warnings
  const status = duplicate
    ? "ALREADY_SUBMITTED"
    : response.httpStatus === 202 || warnings.length > 0
    ? "ACCEPTED_WITH_WARNINGS"
    : mode === "clear" && response.clearedXml !== undefined
    ? "CLEARED"
    : "REPORTED"
  const clearedQr = response.clearedXml === undefined
    ? undefined
    : yield* parseXml(response.clearedXml).pipe(
      Effect.map((doc) => Qr.embeddedQr(doc)),
      Effect.orElseSucceed(() => undefined)
    )
  return new Submitted({
    status,
    httpStatus: response.httpStatus,
    warnings,
    ...(response.clearedXml === undefined ? {} : { clearedXml: response.clearedXml }),
    ...(clearedQr === undefined ? {} : { clearedQr })
  })
})

// ---------------------------------------------------------------------------
// The handle
// ---------------------------------------------------------------------------

/** Build the handle for an EGS id. It does not read the store. */
export const handle = (id: string): Handle => {
  const record = getRecord(id)

  const status = Effect.flatMap(record, statusOf)

  const onboard: Handle["onboard"] = Effect.fn("Egs.onboard")(function*(input) {
    let current = yield* record
    const env = yield* requireEnv(current)
    if (current.production !== undefined) return yield* statusOf(current)
    const fatoora = yield* Fatoora

    // 1. Compliance CSID (kept across retries: the OTP is single use).
    if (current.compliance === undefined || input.restart === true) {
      const csr = yield* makeCsr(current, env, current.key)
      const csid = yield* fatoora.complianceCsid({ csr, otp: input.otp })
      const certificate = yield* parseCertificate(csid.binarySecurityToken)
      current = yield* update(id, (r) =>
        new Record({
          ...r,
          compliance: {
            binarySecurityToken: csid.binarySecurityToken,
            secret: csid.secret,
            requestId: csid.requestId,
            expiresAt: certificate.notAfter
          }
        }))
    }
    const compliance = current.compliance!

    // 2. Compliance sample invoices, on a throwaway chain.
    yield* complianceChecks(current, compliance)

    // 3. Production CSID.
    const production = yield* fatoora.productionCsid({ auth: authOf(compliance), complianceRequestId: compliance.requestId })
    const certificate = yield* parseCertificate(production.binarySecurityToken)
    const saved = yield* update(id, (r) =>
      new Record({
        ...r,
        production: {
          binarySecurityToken: production.binarySecurityToken,
          secret: production.secret,
          requestId: production.requestId,
          expiresAt: certificate.notAfter
        }
      }))
    return yield* statusOf(saved)
  })

  const renew: Handle["renew"] = Effect.fn("Egs.renew")(function*(input) {
    const current = yield* record
    const env = yield* requireEnv(current)
    const production = yield* requireProduction(current)
    const signer = yield* Signer
    const fatoora = yield* Fatoora
    const key = input.rotateKey === true ? (yield* signer.generate(id)).key : current.key
    const csr = yield* makeCsr(current, env, key)
    const csid = yield* fatoora.renewProductionCsid({ auth: authOf(production), csr, otp: input.otp })
    const certificate = yield* parseCertificate(csid.binarySecurityToken)
    const saved = yield* update(id, (r) =>
      new Record({
        ...r,
        key,
        production: {
          binarySecurityToken: csid.binarySecurityToken,
          secret: csid.secret,
          requestId: csid.requestId,
          expiresAt: certificate.notAfter
        }
      }))
    return yield* statusOf(saved)
  })

  const sign: Handle["sign"] = Effect.fn("Egs.sign")(function*(info) {
    const current = yield* record
    yield* requireEnv(current)
    const production = yield* requireProduction(current)
    if (!current.issues.includes(info.kind)) {
      return yield* new EgsNotReady({
        id,
        message: `EGS "${id}" is onboarded for ${current.issues.join(" + ")} invoices and cannot sign a ${info.kind} invoice`,
        fix: `Create another EGS with issues including "${info.kind}" and onboard it (the CSR title fixes what a certificate may sign)`
      })
    }
    if (info.seller !== undefined && canonical(withCountry(info.seller)) !== canonical(withCountry(current.seller))) {
      return yield* inputError(`The invoice seller does not match EGS "${id}"`, {
        code: "EGS-SELLER-MISMATCH",
        path: ["seller"],
        fix: "Leave seller out: egs.sign fills it from the EGS, or pass exactly the seller the EGS was created with"
      })
    }
    const certificate = yield* parseCertificate(production.binarySecurityToken)
    const now = yield* Clock.currentTimeMillis
    if (Option.exists(millisOf(certificate.notAfter), (end) => end < now)) {
      return yield* new EgsNotReady({
        id,
        message: `The production certificate of EGS "${id}" expired on ${certificate.notAfter}`,
        fix: "Run egs.renew({ otp }) with a fresh OTP from the Fatoora portal"
      })
    }
    const store = yield* EgsStore
    const withSeller = yield* Invoice.decode({ ...info, seller: current.seller })
    return yield* store.advance(id, (head) =>
      Effect.map(
        signChained({ info: withSeller, certificate, key: current.key, egsId: id, head }),
        (signed) => ({ value: signed, head: { icv: head.icv + 1, hash: signed.hash } })
      ))
  })

  /** The sandbox's production CSID is the SDK sample certificate, so only the SDK sample key verifies there. */
  const withSandboxHint = (report: ValidationReport): ValidationReport =>
    report.errors.some((i) => i.code === "signatureValue")
      ? reportOf([
        ...report.errors.map((i) =>
          i.code === "signatureValue"
            ? {
              ...i,
              fix:
                "The sandbox issues the ZATCA SDK's sample certificate as the production CSID, whatever CSR it gets: sign sandbox EGSs with the SDK's sample key (Data/Certificates/ec-secp256k1-priv-key.pem), e.g. Zatca.make({ signer: Signer.layerSandbox(sdkKeyPem) }), then create and onboard a new EGS"
            }
            : i
        ),
        ...report.warnings
      ])
      : report

  const check: Handle["check"] = Effect.fn("Egs.check")(function*(signed, options) {
    const current = yield* record
    const stages: ReadonlyArray<Stage> = [
      qrStage,
      signatureStage,
      carriedStage(signed),
      pihStage({
        head: current.chain,
        hash: signed.hash,
        ...(options?.previousHash === undefined ? {} : { previousHash: options.previousHash })
      })
    ]
    const validated = yield* validate(signed.xml, { extraStages: stages })
    const report = current.env === "sandbox" ? withSandboxHint(validated) : validated
    if (signed.egsId === id) return report
    return reportOf([
      ...report.errors,
      {
        code: "EGS-MISMATCH",
        category: "INPUT",
        severity: "error",
        message: `This invoice was signed by EGS "${signed.egsId}", not "${id}"`,
        fix: `Use the handle of EGS "${signed.egsId}"`
      },
      ...report.warnings
    ])
  })

  const send = (mode: "report" | "clear") =>
    Effect.fn(`Egs.${mode}`)(function*(signed: Signed) {
      const current = yield* record
      yield* requireEnv(current)
      const production = yield* requireProduction(current)
      const expected = mode === "report" ? "simplified" : "standard"
      if (signed.invoice.kind !== expected) {
        return yield* inputError(`egs.${mode} is for ${expected} invoices, this one is ${signed.invoice.kind}`, {
          code: "WRONG-ENDPOINT",
          fix: mode === "report" ? "Standard invoices are cleared: use egs.clear (or egs.submit)" : "Simplified invoices are reported: use egs.report (or egs.submit)"
        })
      }
      if (signed.egsId !== id) {
        return yield* inputError(`This invoice was signed by EGS "${signed.egsId}", not "${id}"`, {
          code: "EGS-MISMATCH",
          fix: `Use the handle of EGS "${signed.egsId}"`
        })
      }
      const fatoora = yield* Fatoora
      const request = { auth: authOf(production), invoice: { invoiceHash: signed.hash, uuid: signed.invoice.uuid, xml: signed.xml } }
      const response = yield* (mode === "report" ? fatoora.report(request) : fatoora.clear(request))
      return yield* toSubmitted(response, mode)
    })

  const report: Handle["report"] = send("report")
  const clear: Handle["clear"] = send("clear")

  const submit: Handle["submit"] = Effect.fn("Egs.submit")(function*(signed) {
    const checked = yield* check(signed)
    if (!checked.valid) {
      return yield* new ValidationFailed({
        message: `${checked.errors.length} error${checked.errors.length === 1 ? "" : "s"} found before sending, nothing was submitted. First: ${checked.errors[0]?.code ?? ""} ${checked.errors[0]?.message ?? ""}`.trimEnd(),
        report: checked
      })
    }
    if (signed.invoice.kind === "standard") return yield* clear(signed)
    return yield* report(signed).pipe(
      Effect.catchTag("FatooraUnavailable", (unavailable) =>
        Effect.gen(function*() {
          const outbox = yield* Effect.serviceOption(Outbox)
          if (Option.isNone(outbox)) return yield* unavailable
          yield* outbox.value.enqueue(signed)
          return { status: "QUEUED", reason: unavailable.message, invoiceUuid: signed.invoice.uuid, egsId: id } satisfies Queued
        }))
    )
  })

  return { id, record, status, onboard, renew, sign, check, report, clear, submit }
}


