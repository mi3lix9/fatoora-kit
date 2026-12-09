/** A gateway 404 mid-submit: the simplified invoice is queued, and the drain retries it instead of parking it as rejected. */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { readFileSync } from "node:fs"
import { Fatoora } from "../../src/Fatoora.js"
import * as FatooraLive from "../../src/Fatoora/index.js"
import { Outbox } from "../../src/Egs/Services.js"
import * as ZatcaEnv from "../../src/ZatcaEnv.js"
import { layer as testLayer } from "../../src/Testing/index.js"
import { onboarded, simplified } from "../e2e/helpers.js"
import { fakeHttp } from "./fakeHttp.js"

const reported = JSON.parse(readFileSync(new URL("../fixtures/io/invoice-200-reported.json", import.meta.url), "utf8")) as unknown
const gateway = { httpCode: "404", httpMessage: "Not Found", moreInformation: "The requested URL was not found on this server" }

describe("gateway 404 on submit", () => {
  it.effect("egs.submit queues the invoice; drain retries it (never `rejected`) and reports it once the gateway answers", () =>
    Effect.gen(function*() {
      // Onboard and sign on the test fake, then send through the real Fatoora layer over a fake gateway.
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* simplified("INV-1"))
      const gatewayAnswers = fakeHttp((_, attempt) => (attempt <= 2 ? { status: 404, body: gateway } : { status: 200, body: reported }))
      const live = yield* Effect.service(Fatoora).pipe(
        Effect.provide(FatooraLive.layer.pipe(Layer.provide(gatewayAnswers.layer), Layer.provide(ZatcaEnv.Sandbox)))
      )
      const viaGateway = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, Fatoora, live)

      const queued = yield* viaGateway(egs.submit(signed))
      assert.strictEqual(queued.status, "QUEUED")
      const outbox = yield* Outbox
      assert.lengthOf(yield* outbox.pending(), 1)

      // Frozen test clock: no retry delay inside the drain.
      const first = yield* viaGateway(outbox.drain({ submit: (item) => egs.report(item), retry: { times: 0 } }))
      assert.deepStrictEqual(first, { submitted: 0, failed: 1, rejected: 0, remaining: 1, stoppedEarly: true })
      assert.strictEqual((yield* outbox.pending())[0]!.status, "pending")

      const second = yield* viaGateway(outbox.drain({ submit: (item) => egs.report(item), retry: { times: 0 } }))
      assert.deepStrictEqual(second, { submitted: 1, failed: 0, rejected: 0, remaining: 0, stoppedEarly: false })
    }).pipe(Effect.provide(testLayer({ outbox: true }))))
})
