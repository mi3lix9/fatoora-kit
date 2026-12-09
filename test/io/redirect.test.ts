/**
 * Clearance switched off: FATOORA answers 303 and `clear` must fall back to reporting. `fetch` follows
 * redirects by default (re-issuing the request as a GET), which would hide the 303, so the default
 * `HttpClient` of `Zatca` is built with `redirect: "manual"`. Proved against a real HTTP server.
 */
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { readFileSync } from "node:fs"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { FetchHttpClient } from "effect/http"
import { Fatoora } from "../../src/Fatoora.js"
import * as FatooraLive from "../../src/Fatoora/index.js"
import { defaultHttp } from "../../src/Zatca.js"
import * as ZatcaEnv from "../../src/ZatcaEnv.js"

const reported = readFileSync(new URL("../fixtures/io/invoice-200-reported.json", import.meta.url), "utf8")
const auth = { binarySecurityToken: "TOKEN", secret: Redacted.make("SECRET") }
const invoice = { invoiceHash: "aGFzaA==", uuid: "3cf5ee18-ee25-44ea-a444-2c37ba7f28be", xml: "<Invoice/>" }

/** A local FATOORA with clearance off: 303 on clearance (Location points at /moved), 200 on reporting. */
const withServer = <A, E, R>(use: (input: { readonly baseUrl: string; readonly hits: Array<string> }) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.promise(
      () =>
        new Promise<{ readonly server: ReturnType<typeof createServer>; readonly baseUrl: string; readonly hits: Array<string> }>((resolve) => {
          const hits: Array<string> = []
          const server = createServer((req, res) => {
            hits.push(`${req.method} ${req.url}`)
            req.resume()
            if (req.url?.endsWith("/invoices/clearance/single")) {
              res.writeHead(303, { Location: "/moved" }).end()
            } else if (req.url?.endsWith("/invoices/reporting/single")) {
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

  it.effect(
    "control: a plain FetchHttpClient.layer also falls back to reporting, because the Fatoora layer forces redirect: manual itself",
    () =>
      // Without that, fetch would follow the 303 with a GET to /moved and the fallback would never run
      // (this test used to assert exactly that failure).
      withServer(({ baseUrl, hits }) =>
        Effect.gen(function*() {
          const response = yield* clearWith(FetchHttpClient.layer, baseUrl)
          assert.deepStrictEqual(hits, ["POST /api/invoices/clearance/single", "POST /api/invoices/reporting/single"])
          assert.notInclude(hits, "GET /moved")
          assert.strictEqual(response.reportingStatus, "REPORTED")
        })
      )
  )

  it.effect("RequestInit fields set in the caller's context survive; only redirect is forced", () =>
    withServer(({ baseUrl, hits }) =>
      Effect.gen(function*() {
        const seen: Array<unknown> = []
        const spy = Layer.succeed(FetchHttpClient.Fetch, ((url: string, init: RequestInit) => {
          seen.push(init)
          return globalThis.fetch(url, init)
        }) as typeof globalThis.fetch)
        const http = Layer.provide(FetchHttpClient.layer, spy)
        yield* clearWith(http, baseUrl).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "follow", cache: "no-store" })
        )
        assert.deepStrictEqual(hits, ["POST /api/invoices/clearance/single", "POST /api/invoices/reporting/single"])
        assert.isTrue(seen.every((init) => (init as RequestInit).redirect === "manual" && (init as RequestInit).cache === "no-store"))
      })
    ))
})
