import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted, Schedule } from "effect"
import { TestClock } from "effect/testing"
import { Fiber } from "effect"
import { readFileSync } from "node:fs"
import { Fatoora } from "../../src/Fatoora.js"
import * as FatooraLive from "../../src/Fatoora/index.js"
import * as ZatcaEnv from "../../src/ZatcaEnv.js"
import { fakeHttp, type Handler } from "./fakeHttp.js"

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`../fixtures/io/${name}.json`, import.meta.url), "utf8"))

const auth = { binarySecurityToken: "TOKEN", secret: Redacted.make("SECRET") }
// base64("TOKEN:SECRET")
const BASIC = "Basic VE9LRU46U0VDUkVU"
const invoice = { invoiceHash: "aGFzaA==", uuid: "3cf5ee18-ee25-44ea-a444-2c37ba7f28be", xml: "<Invoice>é</Invoice>" }
const XML_B64 = Buffer.from(invoice.xml).toString("base64")

const run = <A, E>(
  handler: Handler,
  program: (f: Fatoora["Service"]) => Effect.Effect<A, E>,
  options: FatooraLive.Options = {},
  env: Layer.Layer<ZatcaEnv.ZatcaEnv> = ZatcaEnv.Sandbox
) => {
  const fake = fakeHttp(handler)
  const layer = FatooraLive.layerWith(options).pipe(Layer.provide(fake.layer), Layer.provide(env))
  const effect = Effect.flatMap(Fatoora, program).pipe(Effect.provide(layer))
  return { fake, effect }
}

const expectError = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  Effect.flip(effect)

describe("Fatoora requests", () => {
  it.effect.each([
    ["sandbox", ZatcaEnv.Sandbox, "https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal"],
    ["simulation", ZatcaEnv.Simulation, "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation"],
    ["production", ZatcaEnv.Production, "https://gw-fatoora.zatca.gov.sa/e-invoicing/core"]
  ] as const)("every endpoint, method, header and body on %s", ([, env, base]) =>
    Effect.gen(function*() {
      const { fake, effect } = run(
        (req) =>
          req.url.endsWith("/csids") || req.url.endsWith("/compliance")
            ? { status: 200, body: fixture("csid-ok") }
            : { status: 200, body: fixture("invoice-200-reported") },
        (f) =>
          Effect.gen(function*() {
            yield* f.complianceCsid({ csr: "CSR", otp: "123456" })
            yield* f.complianceInvoice({ auth, invoice })
            yield* f.productionCsid({ auth, complianceRequestId: "1234567890" })
            yield* f.renewProductionCsid({ auth, csr: "CSR2", otp: "654321" })
            yield* f.report({ auth, invoice })
            yield* f.clear({ auth, invoice })
          }),
        {},
        env
      )
      yield* effect
      const common = { "accept-version": "V2", "accept-language": "en", "content-type": "application/json" }
      const [csid, compliance, prod, renew, report, clear] = fake.requests
      const invoiceBody = { invoiceHash: "aGFzaA==", uuid: invoice.uuid, invoice: XML_B64 }

      assert.strictEqual(fake.requests.length, 6)
      assert.deepStrictEqual([csid!.method, csid!.url], ["POST", `${base}/compliance`])
      assert.deepStrictEqual(csid!.body, { csr: "CSR" })
      assert.strictEqual(csid!.headers.otp, "123456")
      assert.isUndefined(csid!.headers.authorization)
      assert.isUndefined(csid!.headers["clearance-status"])

      assert.deepStrictEqual([compliance!.method, compliance!.url], ["POST", `${base}/compliance/invoices`])
      assert.deepStrictEqual(compliance!.body, invoiceBody)
      assert.strictEqual(compliance!.headers.authorization, BASIC)
      assert.isUndefined(compliance!.headers.otp)

      assert.deepStrictEqual([prod!.method, prod!.url], ["POST", `${base}/production/csids`])
      assert.deepStrictEqual(prod!.body, { compliance_request_id: "1234567890" })
      assert.strictEqual(prod!.headers.authorization, BASIC)

      assert.deepStrictEqual([renew!.method, renew!.url], ["PATCH", `${base}/production/csids`])
      assert.deepStrictEqual(renew!.body, { csr: "CSR2" })
      assert.strictEqual(renew!.headers.otp, "654321")
      assert.strictEqual(renew!.headers.authorization, BASIC)

      assert.deepStrictEqual([report!.method, report!.url], ["POST", `${base}/invoices/reporting/single`])
      assert.deepStrictEqual(report!.body, invoiceBody)
      assert.isUndefined(report!.headers["clearance-status"])

      assert.deepStrictEqual([clear!.method, clear!.url], ["POST", `${base}/invoices/clearance/single`])
      assert.deepStrictEqual(clear!.body, invoiceBody)
      assert.strictEqual(clear!.headers["clearance-status"], "1")

      for (const request of fake.requests) {
        for (const [name, value] of Object.entries(common)) assert.strictEqual(request.headers[name], value, `${request.url} ${name}`)
      }
    }))

  it.effect("parses a CSID (numeric requestID, Redacted secret)", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 200, body: fixture("csid-ok") }), (f) => f.complianceCsid({ csr: "c", otp: "1" }))
      const csid = yield* effect
      assert.strictEqual(csid.requestId, "1234567890")
      assert.strictEqual(csid.binarySecurityToken, "VEVTVC1UT0tFTg==")
      assert.strictEqual(Redacted.value(csid.secret), "c2VjcmV0LXZhbHVl")
      assert.strictEqual(csid.dispositionMessage, "ISSUED")
      assert.notInclude(JSON.stringify(csid), "c2VjcmV0LXZhbHVl")
    }))
})

describe("Fatoora responses", () => {
  it.effect("200 reporting", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 200, body: fixture("invoice-200-reported") }), (f) => f.report({ auth, invoice }))
      const r = yield* effect
      assert.strictEqual(r.httpStatus, 200)
      assert.strictEqual(r.reportingStatus, "REPORTED")
      assert.strictEqual(r.validation.status, "PASS")
      assert.strictEqual(r.validation.infos[0]?.code, "XSD_ZATCA_VALID")
      assert.isUndefined(r.clearedXml)
    }))

  it.effect("200 clearance returns the decoded cleared XML", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 200, body: fixture("invoice-200-cleared") }), (f) => f.clear({ auth, invoice }))
      const r = yield* effect
      assert.strictEqual(r.clearanceStatus, "CLEARED")
      assert.strictEqual(r.clearedXml, "<Invoice>cleared</Invoice>")
    }))

  it.effect("202 is success with warnings kept as SERVER issues", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 202, body: fixture("invoice-202-warning") }), (f) => f.clear({ auth, invoice }))
      const r = yield* effect
      assert.strictEqual(r.httpStatus, 202)
      assert.strictEqual(r.validation.status, "WARNING")
      assert.deepStrictEqual(r.validation.warnings.map((w) => [w.code, w.category, w.severity]), [["BR-KSA-100", "SERVER", "warning"]])
      assert.include(r.validation.warnings[0]!.message, "Buyer VAT Registration Number")
      assert.include(r.validation.warnings[0]!.message, "Registration-status")
    }))

  it.effect("208 on clearance is success and keeps the cleared invoice", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 208, body: fixture("invoice-200-cleared") }), (f) => f.clear({ auth, invoice }))
      const r = yield* effect
      assert.strictEqual(r.httpStatus, 208)
      assert.strictEqual(r.clearedXml, "<Invoice>cleared</Invoice>")
    }))

  it.effect.each([
    ["JSON body", { status: 409, body: fixture("invoice-200-reported") }],
    ["empty body", { status: 409 }],
    ["non-JSON body", { status: 409, body: "Invoice already reported" }]
  ] as const)("409 on reporting is success (%s)", ([, reply]) =>
    Effect.gen(function*() {
      const { fake, effect } = run(() => reply, (f) => f.report({ auth, invoice }))
      const r = yield* effect
      assert.strictEqual(r.httpStatus, 409)
      assert.strictEqual(r.validation.errors.length, 0)
      assert.strictEqual(fake.requests.length, 1)
    }))

  it.effect("400 becomes InvoiceRejected with every message mapped", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 400, body: fixture("invoice-400-errors") }), (f) => expectError(f.clear({ auth, invoice })))
      const e = yield* effect
      assert.strictEqual(e._tag, "InvoiceRejected")
      if (e._tag !== "InvoiceRejected") return
      assert.strictEqual(e.status, 400)
      assert.strictEqual(e.retryable, false)
      assert.deepStrictEqual(e.errors.map((i) => [i.code, i.category, i.severity]), [["certificate-permissions", "SERVER", "error"]])
      assert.include(e.errors[0]!.message, "authentication certificate")
      assert.include(e.errors[0]!.message, "CERTIFICATE_ERRORS")
      assert.include(e.errors[0]!.fix ?? "", "399999999900003")
      assert.deepStrictEqual(e.warnings.map((i) => i.code), ["BR-KSA-EN16931-11"])
      assert.include(e.message, "certificate-permissions")
    }))

  it.effect("400 with the { errors: [...] } envelope (Invalid-OTP) carries a fix", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 400, body: fixture("errors-invalid-otp") }), (f) => expectError(f.complianceCsid({ csr: "c", otp: "1" })))
      const e = yield* effect
      assert.strictEqual(e._tag, "InvoiceRejected")
      if (e._tag !== "InvoiceRejected") return
      assert.strictEqual(e.errors[0]?.code, "Invalid-OTP")
      assert.include(e.errors[0]?.fix ?? "", "new OTP")
    }))

  it.effect("400 with a flat { code, message } body", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 400, body: fixture("missing-compliance-request-id") }), (f) =>
        expectError(f.renewProductionCsid({ auth, csr: "c", otp: "1" })))
      const e = yield* effect
      assert.strictEqual(e._tag, "InvoiceRejected")
      if (e._tag === "InvoiceRejected") assert.strictEqual(e.errors[0]?.code, "Missing-ComplianceRequestId")
    }))

  it.effect("400 that is not JSON is UnexpectedResponse", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 400, body: "<html>Bad Request</html>" }), (f) => expectError(f.report({ auth, invoice })))
      const e = yield* effect
      assert.strictEqual(e._tag, "UnexpectedResponse")
      if (e._tag === "UnexpectedResponse") {
        assert.strictEqual(e.status, 400)
        assert.include(e.body, "Bad Request")
      }
    }))

  it.effect.each([[401], [403]] as const)("%s becomes Unauthorized with a fix, and never leaks the secret", ([status]) =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status, body: fixture("auth-401") }), (f) => expectError(f.report({ auth, invoice })))
      const e = yield* effect
      assert.strictEqual(e._tag, "Unauthorized")
      if (e._tag !== "Unauthorized") return
      assert.include(e.message, "Authentication-Errors")
      assert.include(e.fix, "environment")
      assert.notInclude(JSON.stringify(e), "SECRET")
    }))

  it.effect("401 on an OTP call blames the OTP", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 401 }), (f) => expectError(f.complianceCsid({ csr: "c", otp: "1" })))
      const e = yield* effect
      assert.strictEqual(e._tag, "Unauthorized")
      if (e._tag === "Unauthorized") assert.include(e.fix, "OTP")
    }))

  it.effect.each([[406], [413], [428]] as const)("other 4xx (%s) is InvoiceRejected with a synthetic issue", ([status]) =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status, body: "nope" }), (f) => expectError(f.report({ auth, invoice })))
      const e = yield* effect
      assert.strictEqual(e._tag, "InvoiceRejected")
      if (e._tag === "InvoiceRejected") assert.strictEqual(e.errors[0]?.code, `HTTP-${status}`)
    }))

  it.effect.each([[408], [429], [500], [502], [503], [504]] as const)("%s is FatooraUnavailable", ([status]) =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status, body: "busy" }), (f) => expectError(f.report({ auth, invoice })))
      const e = yield* effect
      assert.strictEqual(e._tag, "FatooraUnavailable")
      if (e._tag === "FatooraUnavailable") {
        assert.strictEqual(e.status, status)
        assert.strictEqual(e.retryable, true)
      }
    }))

  it.effect("network failure is FatooraUnavailable without a status", () =>
    Effect.gen(function*() {
      const { effect } = run(() => "transport-error", (f) => expectError(f.report({ auth, invoice })))
      const e = yield* effect
      assert.strictEqual(e._tag, "FatooraUnavailable")
      if (e._tag === "FatooraUnavailable") assert.isUndefined(e.status)
    }))

  it.effect("200 with a body that does not match is UnexpectedResponse", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 200, body: "<html>maintenance</html>" }), (f) => expectError(f.report({ auth, invoice })))
      const e = yield* effect
      assert.strictEqual(e._tag, "UnexpectedResponse")
      const { effect: csidFails } = run(() => ({ status: 200, body: { requestID: 1 } }), (f) => expectError(f.productionCsid({ auth, complianceRequestId: "1" })))
      assert.strictEqual((yield* csidFails)._tag, "UnexpectedResponse")
    }))
})

describe("clearance switched off", () => {
  it.effect.each([
    ["303", { status: 303 }],
    ["400 'Clearance is deactiviated'", { status: 400, body: fixture("clearance-deactivated-400") }]
  ] as const)("%s: clear falls back to the reporting endpoint", ([, first]) =>
    Effect.gen(function*() {
      const { fake, effect } = run(
        (req) => req.url.endsWith("/clearance/single") ? first : { status: 200, body: fixture("invoice-200-reported") },
        (f) => f.clear({ auth, invoice })
      )
      const r = yield* effect
      assert.deepStrictEqual(fake.requests.map((q) => q.url.split("/e-invoicing/developer-portal")[1]), [
        "/invoices/clearance/single",
        "/invoices/reporting/single"
      ])
      assert.isUndefined(fake.requests[1]!.headers["clearance-status"])
      assert.deepStrictEqual(fake.requests[1]!.body, fake.requests[0]!.body)
      assert.strictEqual(r.reportingStatus, "REPORTED")
      assert.isUndefined(r.clearedXml)
      assert.isUndefined(r.clearanceStatus)
    }))

  it.effect("303 on any other call is UnexpectedResponse", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 303 }), (f) => expectError(f.report({ auth, invoice })))
      assert.strictEqual((yield* effect)._tag, "UnexpectedResponse")
    }))
})

describe("timeout and retry", () => {
  it.effect("a hanging request times out as FatooraUnavailable", () =>
    Effect.gen(function*() {
      const { effect } = run(() => "hang", (f) => expectError(f.report({ auth, invoice })), { timeout: "5 seconds" })
      const fiber = yield* Effect.forkChild(effect)
      yield* TestClock.adjust("5 seconds")
      const e = yield* Fiber.join(fiber)
      assert.strictEqual(e._tag, "FatooraUnavailable")
      if (e._tag === "FatooraUnavailable") assert.include(e.message, "timed out")
    }))

  it.effect("the default timeout is 30 seconds", () =>
    Effect.gen(function*() {
      const { effect } = run(() => "hang", (f) => expectError(f.report({ auth, invoice })))
      const fiber = yield* Effect.forkChild(effect)
      yield* TestClock.adjust("29 seconds")
      assert.isUndefined(fiber.pollUnsafe())
      yield* TestClock.adjust("1 second")
      assert.strictEqual((yield* Fiber.join(fiber))._tag, "FatooraUnavailable")
    }))

  it.effect("retry is off by default", () =>
    Effect.gen(function*() {
      const { fake, effect } = run(() => ({ status: 503 }), (f) => expectError(f.report({ auth, invoice })))
      yield* effect
      assert.strictEqual(fake.requests.length, 1)
    }))

  it.effect("opt-in retry re-sends invoices on FatooraUnavailable and then succeeds", () =>
    Effect.gen(function*() {
      const { fake, effect } = run(
        (_, attempt) => attempt < 3 ? { status: 503 } : { status: 200, body: fixture("invoice-200-reported") },
        (f) => f.report({ auth, invoice }),
        { retry: { times: 3 } }
      )
      const fiber = yield* Effect.forkChild(effect)
      yield* TestClock.adjust("10 seconds")
      const r = yield* Fiber.join(fiber)
      assert.strictEqual(r.reportingStatus, "REPORTED")
      assert.strictEqual(fake.requests.length, 3)
    }))

  it.effect("retry never repeats a rejection, nor a CSID request", () =>
    Effect.gen(function*() {
      const rejected = run(() => ({ status: 400, body: fixture("invoice-400-errors") }), (f) => expectError(f.report({ auth, invoice })), { retry: { times: 3 } })
      yield* rejected.effect
      assert.strictEqual(rejected.fake.requests.length, 1)
      const csid = run(() => ({ status: 503 }), (f) => expectError(f.complianceCsid({ csr: "c", otp: "1" })), { retry: { times: 3 } })
      yield* csid.effect
      assert.strictEqual(csid.fake.requests.length, 1)
    }))
})

describe("the API gateway's own error envelope is an outage, not a verdict", () => {
  const gateway = { httpCode: "404", httpMessage: "Not Found", moreInformation: "The requested URL was not found on this server" }

  it.effect.each([
    ["report", (f: Fatoora["Service"]) => Effect.asVoid(f.report({ auth, invoice }))],
    ["clear", (f: Fatoora["Service"]) => Effect.asVoid(f.clear({ auth, invoice }))],
    ["complianceInvoice", (f: Fatoora["Service"]) => Effect.asVoid(f.complianceInvoice({ auth, invoice }))],
    ["complianceCsid", (f: Fatoora["Service"]) => Effect.asVoid(f.complianceCsid({ csr: "CSR", otp: "123456" }))]
  ] as const)("404 with the gateway body on %s is FatooraUnavailable (retryable)", ([, call]) =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 404, body: gateway }), (f) => expectError(call(f)))
      const e = yield* effect
      assert.strictEqual(e._tag, "FatooraUnavailable")
      if (e._tag === "FatooraUnavailable") {
        assert.strictEqual(e.status, 404)
        assert.isTrue(e.retryable)
        assert.include(e.message, "The requested URL was not found on this server")
      }
    }))

  it.effect("a bare 404 is FatooraUnavailable too", () =>
    Effect.gen(function*() {
      const { effect } = run(() => ({ status: 404 }), (f) => expectError(f.report({ auth, invoice })))
      assert.strictEqual((yield* effect)._tag, "FatooraUnavailable")
    }))

  it.effect.each([[400], [405], [422]] as const)("%s with the gateway envelope is FatooraUnavailable", ([status]) =>
    Effect.gen(function*() {
      const body = { httpCode: String(status), httpMessage: "Bad", moreInformation: "gateway said so" }
      const { effect } = run(() => ({ status, body }), (f) => expectError(f.report({ auth, invoice })))
      assert.strictEqual((yield* effect)._tag, "FatooraUnavailable")
    }))

  it.effect("a 400 with ZATCA's validationResults is still InvoiceRejected", () =>
    Effect.gen(function*() {
      const body = { validationResults: { status: "ERROR", errorMessages: [{ type: "ERROR", code: "BR-KSA-17", category: "KSA", message: "bad", status: "ERROR" }] } }
      const { effect } = run(() => ({ status: 400, body }), (f) => expectError(f.report({ auth, invoice })))
      assert.strictEqual((yield* effect)._tag, "InvoiceRejected")
    }))

  it.effect("a 401 keeps meaning Unauthorized even with the gateway envelope", () =>
    Effect.gen(function*() {
      const body = { httpCode: "401", httpMessage: "Unauthorized", moreInformation: "Invalid credentials" }
      const { effect } = run(() => ({ status: 401, body }), (f) => expectError(f.report({ auth, invoice })))
      assert.strictEqual((yield* effect)._tag, "Unauthorized")
    }))

  it.live("opt-in retry resubmits the same invoice after a gateway 404 and succeeds", () =>
    Effect.gen(function*() {
      const { fake, effect } = run(
        (_, attempt) => attempt < 2 ? { status: 404, body: gateway } : { status: 200, body: fixture("invoice-200-reported") },
        (f) => f.report({ auth, invoice }),
        { retry: { times: 2, schedule: Schedule.spaced("1 millis") } }
      )
      const response = yield* effect
      assert.strictEqual(response.httpStatus, 200)
      assert.strictEqual(fake.requests.length, 2)
      assert.deepStrictEqual(fake.requests[0]!.body, fake.requests[1]!.body)
    }))
})
