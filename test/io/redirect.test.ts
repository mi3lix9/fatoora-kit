/**
 * Clearance switched off: FATOORA answers 303 and `clear` must fall back to reporting. The default
 * `HttpClient` of `Zatca` uses `redirect: "manual"`, so the 303 arrives as is; a client that follows
 * redirects is detected by the response URL. Proved against a real HTTP server.
 */
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { readFileSync } from "node:fs"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { Fatoora } from "../../src/Fatoora.js"
import * as FatooraLive from "../../src/Fatoora/index.js"
import { defaultHttp } from "../../src/Zatca.js"
import * as ZatcaEnv from "../../src/ZatcaEnv.js"

const reported = readFileSync(new URL("../fixtures/io/invoice-200-reported.json", import.meta.url), "utf8")
const cleared = readFileSync(new URL("../fixtures/io/invoice-200-cleared.json", import.meta.url), "utf8")
const auth = { binarySecurityToken: "TOKEN", secret: Redacted.make("SECRET") }
const invoice = { invoiceHash: "aGFzaA==", uuid: "3cf5ee18-ee25-44ea-a444-2c37ba7f28be", xml: "<Invoice/>" }

/** A local FATOORA with clearance off: 303 on clearance (Location points at /moved), 200 on reporting. */
const withServer = <A, E, R>(
  use: (input: { readonly baseUrl: string; readonly hits: Array<string> }) => Effect.Effect<A, E, R>,
  mode: "clearance-off" | "clearance-on" | "moved-308" | "moved-308-gateway" | "outage-503" | "moved-json" | "moved-405" = "clearance-off"
) =>
  Effect.acquireUseRelease(
    Effect.promise(
      () =>
        new Promise<{ readonly server: ReturnType<typeof createServer>; readonly baseUrl: string; readonly hits: Array<string> }>((resolve) => {
          const hits: Array<string> = []
          const server = createServer((req, res) => {
            hits.push(`${req.method} ${req.url}`)
            req.resume()
            if (mode === "moved-405" && req.url === "/moved") {
              res.writeHead(405, { "Content-Type": "text/html" }).end("<html>Method Not Allowed</html>")
            } else if (mode === "moved-json" && req.url === "/moved") {
              res.writeHead(200, { "Content-Type": "application/json" }).end("{}")
            } else if (mode === "moved-308-gateway" && req.url?.startsWith("/old/")) {
              res.writeHead(308, { Location: req.url.replace("/old/", "/api/") }).end()
            } else if (mode === "moved-308-gateway") {
              res.writeHead(404, { "Content-Type": "application/json" }).end('{"httpCode":"404","httpMessage":"Not Found","moreInformation":"The requested URL was not found on this server"}')
            } else if (mode === "moved-308" && req.url?.startsWith("/old/")) {
              res.writeHead(308, { Location: req.url.replace("/old/", "/api/") }).end()
            } else if (mode === "outage-503" && req.url?.includes("/invoices/clearance/single")) {
              res.writeHead(503, { "Content-Type": "text/html" }).end("<html>Service Unavailable</html>")
            } else if (req.url?.includes("/invoices/reporting/single") && mode === "outage-503") {
              res.writeHead(400, { "Content-Type": "application/json" }).end('{"errors":[{"code":"invalid-invoice-type","message":"not a simplified document"}]}')
            } else if (req.url?.split("?")[0]?.endsWith("/invoices/clearance/single")) {
              if (mode === "clearance-off" || mode === "moved-json" || mode === "moved-405") res.writeHead(303, { Location: "/moved" }).end()
              else res.writeHead(200, { "Content-Type": "application/json" }).end(cleared)
            } else if (req.url?.split("?")[0]?.endsWith("/invoices/reporting/single")) {
              res.writeHead(200, { "Content-Type": "application/json" }).end(reported)
            } else {
              res.writeHead(404).end()
            }
          })
          server.listen(0, "127.0.0.1", () => resolve({ server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`, hits }))
        })
    ),
    ({ baseUrl, hits }) => use({ baseUrl, hits }),
    ({ server }) => Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve())))
  )

const clearWith = (http: Layer.Layer<import("effect/http").HttpClient.HttpClient>, baseUrl: string) =>
  Effect.flatMap(Fatoora, (f) => f.clear({ auth, invoice })).pipe(
    Effect.provide(FatooraLive.layer.pipe(Layer.provide(http), Layer.provide(ZatcaEnv.make({ name: "sandbox", baseUrl }))))
  )

describe("clearance switched off (303) over real HTTP", () => {
  it.effect("the default Zatca HttpClient hands the 303 to the Fatoora layer, which reports instead", () =>
    withServer(({ baseUrl, hits }) =>
      Effect.gen(function*() {
        const response = yield* clearWith(defaultHttp, baseUrl)
        assert.deepStrictEqual(hits, ["POST /api/invoices/clearance/single", "POST /api/invoices/reporting/single"])
        assert.strictEqual(response.reportingStatus, "REPORTED")
        assert.isUndefined(response.clearedXml)
      })
    ))

  it.effect("a client that follows redirects hides the 303: clear fails loudly and never reports", () =>
    withServer(({ baseUrl, hits }) =>
      Effect.gen(function*() {
        const failure = yield* clearWith(FetchHttpClient.layer, baseUrl).pipe(Effect.flip)
        assert.strictEqual(failure._tag, "UnexpectedResponse")
        assert.include(failure.message, "redirect")
        assert.deepStrictEqual(hits, ["POST /api/invoices/clearance/single", "GET /moved"])
      })
    ))

  it.effect("HttpClient.followRedirects: a verdict-less 2xx after the followed 303 is UnexpectedResponse, not a silent success", () =>
    withServer(({ baseUrl, hits }) =>
      Effect.gen(function*() {
        const http = Layer.effect(
          HttpClient.HttpClient,
          Effect.gen(function*() {
            return HttpClient.followRedirects(yield* HttpClient.HttpClient)
          })
        ).pipe(Layer.provide(defaultHttp))
        const failure = yield* clearWith(http, baseUrl).pipe(Effect.flip)
        assert.strictEqual(failure._tag, "UnexpectedResponse")
        assert.notInclude(hits, "POST /api/invoices/reporting/single")
      }), "moved-json"))

  it.effect("RequestInit given to the client's own layer (proxy, headers) still reaches fetch", () =>
    withServer(({ baseUrl, hits }) =>
      Effect.gen(function*() {
        const seen: Array<RequestInit> = []
        const spy = Layer.succeed(FetchHttpClient.Fetch, ((url: string, init: RequestInit) => {
          seen.push(init)
          return globalThis.fetch(url, init)
        }) as typeof globalThis.fetch)
        const options = Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual", headers: { "x-proxy-auth": "layer-level" } })
        const http = Layer.provide(FetchHttpClient.layer, Layer.mergeAll(spy, options))
        const response = yield* clearWith(http, baseUrl)
        assert.deepStrictEqual(hits, ["POST /api/invoices/clearance/single", "POST /api/invoices/reporting/single"])
        assert.strictEqual(response.reportingStatus, "REPORTED")
        assert.lengthOf(seen, 2)
        assert.isTrue(seen.every((init) => new Headers(init.headers).get("x-proxy-auth") === "layer-level"))
      })
    ))

  describe("no false 303", () => {
    const fatoora = (http: Layer.Layer<import("effect/http").HttpClient.HttpClient>, baseUrl: string) =>
      <A, E>(f: (client: Fatoora["Service"]) => Effect.Effect<A, E>) =>
        Effect.flatMap(Fatoora, f).pipe(
          Effect.provide(FatooraLive.layer.pipe(Layer.provide(http), Layer.provide(ZatcaEnv.make({ name: "sandbox", baseUrl }))))
        )
    const shout = (baseUrl: string) => baseUrl.replace("http://", "HTTP://")

    it.effect("a non-canonical baseUrl (uppercase scheme) reports and clears with one request each", () =>
      withServer(({ baseUrl, hits }) =>
        Effect.gen(function*() {
          for (const http of [defaultHttp, FetchHttpClient.layer]) {
            hits.length = 0
            const r = yield* fatoora(http, shout(baseUrl))((f) => f.report({ auth, invoice }))
            assert.strictEqual(r.reportingStatus, "REPORTED")
            const c = yield* fatoora(http, shout(baseUrl))((f) => f.clear({ auth, invoice }))
            assert.strictEqual(c.clearanceStatus, "CLEARED")
            assert.deepStrictEqual(hits, ["POST /api/invoices/reporting/single", "POST /api/invoices/clearance/single"])
          }
        }), "clearance-on"))

    it.effect("a 308 path move answered by FATOORA is a clearance, not clearance-off", () =>
      withServer(({ baseUrl, hits }) =>
        Effect.gen(function*() {
          const c = yield* fatoora(FetchHttpClient.layer, baseUrl.replace("/api", "/old"))((f) => f.clear({ auth, invoice }))
          assert.strictEqual(c.clearanceStatus, "CLEARED")
          assert.deepStrictEqual(hits, ["POST /old/invoices/clearance/single", "POST /api/invoices/clearance/single"])
        }), "moved-308"))

    it.effect("a client that rewrites the URL (added query) keeps a clearance 503 a retryable outage, one request", () =>
      withServer(({ baseUrl, hits }) =>
        Effect.gen(function*() {
          for (const base of [defaultHttp, FetchHttpClient.layer]) {
            hits.length = 0
            const http = Layer.effect(
              HttpClient.HttpClient,
              Effect.gen(function*() {
                const client = yield* HttpClient.HttpClient
                return HttpClient.mapRequest(client, HttpClientRequest.setUrlParam("tenant", "acme"))
              })
            ).pipe(Layer.provide(base))
            const failure = yield* fatoora(http, baseUrl)((f) => f.clear({ auth, invoice })).pipe(Effect.flip)
            assert.strictEqual(failure._tag, "FatooraUnavailable")
            assert.deepStrictEqual(hits, ["POST /api/invoices/clearance/single?tenant=acme"])
          }
        }), "outage-503"))

    it.effect("a following client behind a 308 never reports a standard invoice on a gateway 404", () =>
      withServer(({ baseUrl, hits }) =>
        Effect.gen(function*() {
          const failure = yield* fatoora(FetchHttpClient.layer, baseUrl.replace("/api", "/old"))((f) => f.clear({ auth, invoice })).pipe(Effect.flip)
          assert.notStrictEqual(failure._tag, "InvoiceRejected")
          assert.isFalse(hits.some((h) => h.includes("/reporting/")))
        }), "moved-308-gateway"))

    it.effect("HttpClient.followRedirects: a 4xx after the hidden 303 is UnexpectedResponse naming the fix, not InvoiceRejected", () =>
      withServer(({ baseUrl, hits }) =>
        Effect.gen(function*() {
          const http = Layer.effect(
            HttpClient.HttpClient,
            Effect.gen(function*() {
              return HttpClient.followRedirects(yield* HttpClient.HttpClient)
            })
          ).pipe(Layer.provide(defaultHttp))
          const failure = yield* fatoora(http, baseUrl)((f) => f.clear({ auth, invoice })).pipe(Effect.flip)
          assert.strictEqual(failure._tag, "UnexpectedResponse")
          assert.include(failure.message, "redirect")
          assert.deepStrictEqual(hits, ["POST /api/invoices/clearance/single", "GET /moved"])
        }), "moved-405"))

    it.effect("a 303 seen directly falls back to reporting even when the transport sends to another URL", () =>
      withServer(({ baseUrl, hits }) =>
        Effect.gen(function*() {
          // A forwarding Fetch: it sends to another URL than the request (an added query), with manual redirects.
          const forwarding = Layer.succeed(FetchHttpClient.Fetch, ((url: string, init: RequestInit) =>
            globalThis.fetch(`${url}?via=egress`, init)) as typeof globalThis.fetch)
          const http = Layer.provide(
            FetchHttpClient.layer,
            Layer.mergeAll(forwarding, Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }))
          )
          const response = yield* fatoora(http, baseUrl)((f) => f.clear({ auth, invoice }))
          assert.strictEqual(response.reportingStatus, "REPORTED")
          assert.deepStrictEqual(hits, ["POST /api/invoices/clearance/single?via=egress", "POST /api/invoices/reporting/single?via=egress"])
        })))
  })
})
