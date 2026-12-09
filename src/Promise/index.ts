/**
 * `fatoora-kit/promise`: the same API for code that does not use Effect.
 *
 * ```ts
 * import { Zatca } from "fatoora-kit/promise"
 *
 * await using zatca = await Zatca.create({ env: "sandbox", store: { path: "./.zatca" } })
 * const egs = await zatca.egs.make({ id: "riyadh-pos-1", seller, device, branch, issues: ["simplified"] })
 * await egs.onboard({ otp: "<OTP>" })
 * const signed = await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines }))
 * await egs.submit(signed)
 * ```
 *
 * Built on `ManagedRuntime`: one runtime per `Zatca.create`, released by
 * `dispose()` (or `await using`). Failures throw `ZatcaError`.
 */
import { Effect, Layer, ManagedRuntime, Predicate, Redacted } from "effect"
import { FetchHttpClient } from "effect/http"
import { type CallbackSigner, type CallbackStore, signerLayer, storeLayer } from "./Callbacks.js"
import { ZatcaError, toZatcaError } from "./Error.js"
import * as Egs from "../Egs/index.js"
import type { Lifecycle, Queued, Status } from "../Egs/Handle.js"
import { defaultStages, validate } from "../Egs/Validate.js"
import { Outbox, Signer } from "../Egs/Services.js"
import type { Issue, ValidationReport } from "../Errors.js"
import * as Invoice from "../Invoice/index.js"
import type { Info, Signed, Submitted } from "../Invoice/Model.js"
import * as Pdf from "../Pdf/index.js"
import * as Qr from "../Qr/index.js"
import * as Stores from "../EgsStore/index.js"
import type { EgsStore as EgsStoreTag } from "../EgsStore.js"
import type { Fatoora as FatooraTag } from "../Fatoora.js"
import * as ZatcaLayers from "../Zatca.js"
import type { Services } from "../Zatca.js"
import { make as makeEnv } from "../ZatcaEnv.js"
import type { Environment } from "../Egs/Record.js"

export { ZatcaError } from "./Error.js"
export { conformance } from "./Callbacks.js"
export type { CallbackSigner, CallbackStore, RecordJson, StoreFilter } from "./Callbacks.js"
export type { Lifecycle, Queued, Status }
export type { Seller } from "../Invoice/Model.js"
export type { Branch, Device } from "../Egs/Record.js"

/** One EGS device. The same methods as the Effect `Egs.Handle`, returning Promises. */
export interface EgsHandle {
  /** The id you gave `egs.make`. */
  readonly id: string
  /** Where the device is in its life cycle, its certificate expiry and the chain head. */
  status(): Promise<Status>
  /**
   * CSR, compliance CSID, the compliance sample invoices ZATCA requires, production CSID.
   * Resumable: call again after a failure; the compliance CSID is kept. `restart: true` starts over with `otp`.
   */
  onboard(input: { readonly otp: string; readonly restart?: boolean }): Promise<Status>
  /** New production CSID before expiry; `rotateKey: true` also generates a new key. */
  renew(input: { readonly otp: string; readonly rotateKey?: boolean }): Promise<Status>
  /** Sign an invoice from `zatca.invoice.simplified/standard`: fills the seller, sets ICV and PIH atomically, signs, builds the QR. */
  sign(invoice: Info): Promise<Signed>
  /** Run every local check without calling ZATCA (XSD, EN 16931 and KSA rules, QR, signature, PIH). Resolves to the report; does not throw on errors. */
  check(signed: Signed, options?: { readonly previousHash?: string }): Promise<ValidationReport>
  /** Report a simplified invoice. Does not check or queue. */
  report(signed: Signed): Promise<Submitted>
  /** Clear a standard invoice. `clearedXml` of the result is the legal invoice. */
  clear(signed: Signed): Promise<Submitted>
  /**
   * `check`, then report or clear by kind. Throws `ZatcaError` with `_tag` `ValidationFailed` (nothing sent)
   * when the check finds errors. With an `outbox` a simplified invoice is queued on a FATOORA outage and
   * the result is `{ status: "QUEUED", ... }`.
   */
  submit(signed: Signed): Promise<Submitted | Queued>
}

/** Options of `Zatca.create`. */
export interface CreateOptions {
  /** The FATOORA environment; an EGS created in one refuses to run in another. */
  readonly env: Environment
  /** Override the API base URL (a proxy). */
  readonly baseUrl?: string
  /**
   * Where EGS records live: `"memory"` (default), `{ path, encryptionKey? }` (one JSON file per EGS in a
   * directory, secrets encrypted with `encryptionKey` (64 hex or base64, 32 bytes) when given; needs
   * `@effect/platform-node`) or your own tables as five async callbacks.
   */
  readonly store?: "memory" | { readonly path: string; readonly encryptionKey?: string } | CallbackStore
  /**
   * Where signing happens. Default: in-process with keys in the EGS record. Pass async callbacks for a KMS/HSM.
   * Sandbox only: `{ sandboxKey: pem }` gives every new EGS the ZATCA SDK's sample key
   * (`Data/Certificates/ec-secp256k1-priv-key.pem`), the only key that matches the certificate the sandbox issues.
   */
  readonly signer?: CallbackSigner | { readonly sandboxKey: string }
  /**
   * Keep simplified invoices that could not be reported (FATOORA unavailable) and report them later; see
   * `zatca.outbox`. They are already signed and handed to the customer, so they must survive a restart:
   * - `{ path }`: one JSON file per invoice in that directory (durable; needs `@effect/platform-node`);
   * - `true`: in memory, lost on restart. Only allowed with the default in-memory `store`: combined with a
   *   persistent store (`{ path }` or callbacks) `Zatca.create` throws, because the chain would remember
   *   invoices the outbox forgot.
   */
  readonly outbox?: boolean | { readonly path: string }
  /** The `fetch` to use instead of the global one (a proxy, instrumentation, a test double). */
  readonly fetch?: typeof globalThis.fetch
  /** Advanced: replace the FATOORA client (`ZatcaTest.fatoora()` from `fatoora-kit/testing`, a recorder, a proxy). */
  readonly fatoora?: Layer.Layer<FatooraTag>
  /**
   * Advanced: a ready-made Effect layer providing `EgsStore`, `Signer`, `Fatoora` and `ZatcaEnv`
   * (for tests: `ZatcaTest.layer()` from `fatoora-kit/testing`). Replaces `env`-based wiring,
   * `baseUrl`, `store`, `signer` and `fetch`; `env` is then only informational.
   */
  readonly layer?: Layer.Layer<Services, any, never>
}

/** What `zatca.outbox.drain` did. */
export interface DrainResult {
  readonly submitted: number
  readonly failed: number
  readonly rejected: number
  readonly remaining: number
  readonly stoppedEarly: boolean
}

/** A running `fatoora-kit` instance. Dispose it when done (`await using` does it). */
export interface Zatca extends AsyncDisposable {
  readonly env: Environment
  /** EGS devices. */
  readonly egs: {
    /** Create an EGS: generates its key and saves it. Throws `InvalidInput` on bad input or a duplicate id. */
    make(input: Egs.MakeInput): Promise<EgsHandle>
    /** Get an existing EGS. Throws `EgsNotFound`. */
    load(id: string): Promise<EgsHandle>
    /** All EGS devices, optionally of one VAT number or environment. */
    list(filter?: Egs.ListFilter): Promise<ReadonlyArray<EgsHandle>>
    /** Delete an EGS with its key, credentials and chain. */
    remove(id: string): Promise<void>
  }
  /** Build and validate invoices; each rejects with `InvalidInput` listing every problem. */
  readonly invoice: {
    simplified(input: Invoice.SimplifiedInput): Promise<Info>
    standard(input: Invoice.StandardInput): Promise<Info>
    make(input: Invoice.MakeInput): Promise<Info>
  }
  /**
   * Validate invoice XML without an EGS: XSD, EN 16931 and KSA rules, plus QR and signature on signed
   * documents. With `previousHash` (the `hash` of the preceding invoice) the PIH is checked too
   * (`KSA-13` when it differs); without it the chain is unknown and PIH is skipped. Resolves to the
   * report; does not throw on errors.
   */
  validate(xml: string, options?: { readonly previousHash?: string }): Promise<ValidationReport>
  /** PDF/A-3 with the invoice XML embedded. Standard invoices need `{ signed, submitted }` from clearance. */
  pdf(input: Pdf.PdfInput, options?: Pdf.MakeOptions): Promise<Uint8Array>
  /** Thermal receipt (80 mm or 58 mm) PDF/A-3 for a simplified invoice. */
  receipt(input: Pdf.PdfInput, options: Pdf.ReceiptOptions): Promise<Uint8Array>
  /** QR helpers (pure, synchronous). */
  readonly qr: {
    /** PNG bytes of the QR payload. */
    png(qr: string, options?: { readonly size?: number }): Uint8Array
    /** SVG markup of the QR payload. */
    svg(qr: string): string
  }
  /** Queued simplified invoices; only with an `outbox` option. */
  readonly outbox: {
    /** What waits to be reported. */
    pending(): Promise<ReadonlyArray<{ readonly id: string; readonly egsId: string; readonly attempts: number; readonly status: "pending" | "rejected"; readonly lastError?: string }>>
    /** Try to report everything queued (oldest first), through each invoice's EGS. */
    drain(): Promise<DrainResult>
  }
  /** Release the runtime. Idempotent. */
  dispose(): Promise<void>
}

/** The Node `FileSystem` layer of the optional dependency `@effect/platform-node`. */
const nodeFileSystem = async (option: string): Promise<Layer.Layer<import("effect/FileSystem").FileSystem>> => {
  try {
    return (await import("@effect/platform-node")).NodeFileSystem.layer
  } catch (cause) {
    throw new ZatcaError({
      _tag: "Defect",
      message: `${option} needs the optional dependency @effect/platform-node`,
      fix: "Install it: npm i @effect/platform-node",
      cause
    })
  }
}

const fileStore = async (options: { readonly path: string; readonly encryptionKey?: string }): Promise<Layer.Layer<EgsStoreTag, any, never>> =>
  Stores.layerFile({
    dir: options.path,
    ...(options.encryptionKey === undefined ? {} : { encryptionKey: Redacted.make(options.encryptionKey) })
  }).pipe(Layer.provide(await nodeFileSystem("store: { path }")))

const fileOutbox = async (options: { readonly path: string }): Promise<Layer.Layer<Outbox, any, never>> =>
  Outbox.layerFile({ dir: options.path }).pipe(Layer.provide(await nodeFileSystem("outbox: { path }")))

const isCallbackStore = (store: unknown): store is CallbackStore => Predicate.hasProperty(store, "advance")

/**
 * Start a `fatoora-kit` instance. Fails (`ZatcaError`) when the wiring cannot be built,
 * e.g. an unreadable store directory.
 */
const create = async (options: CreateOptions): Promise<Zatca> => {
  const store = options.store ?? "memory"
  if (options.outbox === true && store !== "memory") {
    throw new ZatcaError({
      _tag: "InvalidInput",
      message: "outbox: true keeps queued invoices in memory, but the store is persistent: after a restart the EGS chain would remember invoices the outbox forgot",
      fix: 'Pass outbox: { path: "./.zatca-outbox" } for a durable outbox (or use the in-memory store too)'
    })
  }
  const storeLayerValue =
    store === "memory" ? Stores.layerMemory : isCallbackStore(store) ? storeLayer(store) : await fileStore(store)
  const http = options.fetch === undefined
    ? ZatcaLayers.defaultHttp
    : Layer.provide(ZatcaLayers.defaultHttp, Layer.succeed(FetchHttpClient.Fetch, options.fetch))
  const built = options.layer ?? Layer.provide(
    ZatcaLayers.make({
      store: storeLayerValue,
      http,
      ...(options.signer === undefined
        ? {}
        : { signer: "sandboxKey" in options.signer ? Signer.layerSandbox(options.signer.sandboxKey) : signerLayer(options.signer) }),
      ...(options.fatoora === undefined ? {} : { fatoora: options.fatoora }),
      ...(options.outbox === true
        ? { outbox: Outbox.layerMemory }
        : typeof options.outbox === "object"
        ? { outbox: await fileOutbox(options.outbox) }
        : {})
    }),
    makeEnv({ name: options.env, ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }) })
  )
  const runtime = ManagedRuntime.make(built as Layer.Layer<Services | Outbox, any, never>)

  const run = async <A, E>(effect: Effect.Effect<A, E, Services | Outbox>): Promise<A> => {
    const exit = await runtime.runPromiseExit(effect)
    if (exit._tag === "Success") return exit.value
    throw toZatcaError(exit.cause)
  }

  // Build the layer now so wiring errors surface here, not on the first call.
  await run(Effect.void)

  const handle = (inner: Egs.Handle): EgsHandle => ({
    id: inner.id,
    status: () => run(inner.status),
    onboard: (input) => run(inner.onboard(input)),
    renew: (input) => run(inner.renew(input)),
    sign: (invoice) => run(inner.sign(invoice)),
    check: (signed, o) => run(inner.check(signed, o)),
    report: (signed) => run(inner.report(signed)),
    clear: (signed) => run(inner.clear(signed)),
    submit: (signed) => run(inner.submit(signed))
  })

  let disposed: Promise<void> | undefined
  const dispose = () => (disposed ??= runtime.dispose())

  return {
    env: options.env,
    egs: {
      make: async (input) => handle(await run(Egs.make(input))),
      load: async (id) => handle(await run(Egs.load(id))),
      list: async (filter) => (await run(Egs.list(filter))).map(handle),
      remove: (id) => run(Egs.remove(id))
    },
    invoice: {
      simplified: (input) => run(Invoice.simplified(input)),
      standard: (input) => run(Invoice.standard(input)),
      make: (input) => run(Invoice.make(input))
    },
    validate: (xml, o) =>
      run(validate(xml, { extraStages: defaultStages, ...(o?.previousHash === undefined ? {} : { previousHash: o.previousHash }) })),
    pdf: (input, o) => run(Pdf.make(input, o)),
    receipt: (input, o) => run(Pdf.receipt(input, o)),
    qr: {
      png: (qr, o) => Qr.png(qr, o),
      svg: (qr) => Qr.svg(qr)
    },
    outbox: {
      pending: () =>
        run(Effect.gen(function*() {
          const outbox = yield* Outbox
          return (yield* outbox.pending()).map((item) => ({
            id: item.id,
            egsId: item.egsId,
            attempts: item.attempts,
            status: item.status,
            ...(item.lastError === undefined ? {} : { lastError: item.lastError })
          }))
        })),
      drain: () =>
        run(Effect.gen(function*() {
          const outbox = yield* Outbox
          return yield* outbox.drain({
            submit: (signed) => Effect.flatMap(Egs.load(signed.egsId), (egs) => egs.report(signed))
          })
        }))
    },
    dispose,
    [Symbol.asyncDispose]: dispose
  }
}

/** Entry point of the Promise API. */
export const Zatca = { create }

export type { Issue }
