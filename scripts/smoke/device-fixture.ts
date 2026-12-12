/** A throwaway EGS key and production certificate (from the fake ZATCA), for the device-entry smoke tests. */
import { Effect, Redacted } from "effect"
import * as Egs from "../../src/Egs/index.js"
import * as Testing from "../../src/Testing/index.js"

export const deviceFixture = () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const egs = yield* Egs.make({
        id: "device-smoke",
        seller: {
          name: "Acme",
          vatNumber: "399999999900003",
          crn: "1010010000",
          address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
        },
        device: { solution: "A", model: "B", serial: "1" },
        branch: { name: "R", industry: "Retail" },
        issues: ["simplified"]
      })
      yield* egs.onboard({ otp: "123345" })
      const record = yield* egs.record
      if (record.key._tag !== "Local") throw new Error("expected a local key")
      return { privateKey: Redacted.value(record.key.privateKeyPem), certificate: record.production!.binarySecurityToken }
    }).pipe(Effect.provide(Testing.layer()))
  )
