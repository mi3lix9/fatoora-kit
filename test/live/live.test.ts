/**
 * Opt-in test against the real FATOORA developer-portal sandbox:
 *
 *   ZATCA_LIVE=1 ZATCA_OTP=<OTP> bunx vitest run test/live
 *
 * ZATCA_OTP comes from the Integration Sandbox page of https://sandbox.zatca.gov.sa/.
 * Onboards a fresh EGS, reports a simplified invoice and clears a standard one. Needs network access to
 * gw-fatoora.zatca.gov.sa (not reachable from every network).
 */
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Egs, Invoice, Zatca, ZatcaEnv } from "../../src/index.js"
import { branch, buyer, device, seller } from "../e2e/helpers.js"

describe.skipIf(process.env.ZATCA_LIVE === undefined || process.env.ZATCA_OTP === undefined)("live sandbox", () => {
  it.live("onboard, report a simplified invoice, clear a standard one", () =>
    Effect.gen(function*() {
      const egs = yield* Egs.make({ id: `live-${Date.now()}`, seller, device, branch, issues: ["standard", "simplified"] })
      const status = yield* egs.onboard({ otp: process.env.ZATCA_OTP! })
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
    }).pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.Sandbox)), { timeout: 180_000 })
})
