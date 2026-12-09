/**
 * Opt-in test against the real FATOORA gateway:
 *
 *   ZATCA_LIVE=1 ZATCA_OTP=<OTP> bunx vitest run test/live
 *   ZATCA_LIVE=1 ZATCA_ENV=simulation ZATCA_SELLER='<seller JSON>' ZATCA_OTP=<OTP> bunx vitest run test/live
 *
 * Sandbox (default): ZATCA_OTP from the Integration Sandbox page of https://sandbox.zatca.gov.sa/, dummy seller.
 * Simulation: ZATCA_OTP from the FATOORA portal (main account), ZATCA_SELLER = the taxpayer's real
 * `Invoice.Seller` as JSON. Production is refused: it would make legally binding invoices.
 * Onboards a fresh EGS, reports a simplified invoice and clears a standard one. Needs network access to
 * gw-fatoora.zatca.gov.sa (not reachable from every network, e.g. through Cloudflare WARP).
 */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schedule, Schema } from "effect"
import { Egs, Invoice, Signer, Zatca, ZatcaEnv } from "../../src/index.js"
import * as Keys from "../../src/Crypto/Keys.js"
import { layerLocal } from "../../src/Crypto/LocalSigner.js"
import { SDK_KEY } from "../crypto/samples.js"
import { branch, buyer, device, seller as sandboxSeller } from "../e2e/helpers.js"

const envName = process.env.ZATCA_ENV ?? "sandbox"
if (envName !== "sandbox" && envName !== "simulation") throw new Error(`ZATCA_ENV must be sandbox or simulation, got ${envName}`)
const env = envName === "simulation" ? ZatcaEnv.Simulation : ZatcaEnv.Sandbox
/**
 * The sandbox answers the production CSID call with the SDK's sample certificate whatever CSR it gets, so only
 * the SDK's sample key can sign invoices that verify there. This signer hands that key to the sandbox EGS.
 */
const sandboxSigner = Layer.effect(
  Signer,
  Effect.gen(function*() {
    const local = yield* Signer
    const scalar = yield* Keys.parsePem(SDK_KEY())
    return Signer.of({
      ...local,
      generate: () => Effect.succeed({ key: Keys.localRef(scalar), publicKey: Keys.publicKey(scalar) })
    })
  })
).pipe(Layer.provide(layerLocal))
const zatca = envName === "simulation" ? Zatca.layer : Zatca.make({ signer: sandboxSigner })

const seller = envName === "simulation"
  ? Schema.decodeUnknownSync(Schema.fromJsonString(Invoice.Seller))(process.env.ZATCA_SELLER ?? "")
  : sandboxSeller

describe.skipIf(process.env.ZATCA_LIVE === undefined || process.env.ZATCA_OTP === undefined)(`live ${envName}`, () => {
  it.live("onboard, report a simplified invoice, clear a standard one", () =>
    Effect.gen(function*() {
      const egs = yield* Egs.make({ id: `live-${Date.now()}`, seller, device, branch, issues: ["standard", "simplified"] })
      // The gateway rate-limits (429) the burst of compliance checks; onboard resumes where it stopped.
      const status = yield* egs.onboard({ otp: process.env.ZATCA_OTP! }).pipe(
        Effect.tapError((e) => Effect.logWarning(`onboard: ${e._tag} ${e.message}`)),
        Effect.retry({ schedule: Schedule.exponential("2 seconds"), times: 6, while: (e) => e._tag === "FatooraUnavailable" })
      )
      assert.strictEqual(status.stage, "production")
      const simplified = yield* egs.sign(yield* Invoice.simplified({
        number: "LIVE-S-1",
        lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
        payment: { means: "cash" }
      }))
      const reported = yield* egs.submit(simplified)
      console.log("reported", JSON.stringify(reported))
      assert.include(["REPORTED", "ACCEPTED_WITH_WARNINGS", "ALREADY_SUBMITTED"], reported.status)
      const standard = yield* egs.sign(yield* Invoice.standard({
        number: "LIVE-T-1",
        buyer,
        supplyDate: "2026-12-09",
        lines: [{ name: "Consulting", quantity: 10, unitPrice: "500.00" }],
        payment: { means: "bank-transfer" }
      }))
      const cleared = yield* egs.submit(standard)
      console.log("cleared", JSON.stringify({ ...cleared, clearedXml: undefined }))
      assert.include(["CLEARED", "ACCEPTED_WITH_WARNINGS", "ALREADY_SUBMITTED", "REPORTED"], cleared.status)
    }).pipe(Effect.provide(zatca), Effect.provide(env)), { timeout: 180_000 })
})
