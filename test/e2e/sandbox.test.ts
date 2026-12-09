import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import * as Keys from "../../src/Crypto/Keys.js"
import { Signer, ZatcaEnv } from "../../src/Egs/Services.js"
import { SDK_KEY } from "../crypto/samples.js"
import { onboarded, simplified, withZatca } from "./helpers.js"

const breakSignature = (xml: string) =>
  xml.replace(/(<ds:SignatureValue>.{10})(.)/, (_m, head: string, c: string) => `${head}${c === "A" ? "B" : "A"}`)

const signatureFix = (env?: "sandbox" | "simulation") =>
  withZatca(
    Effect.gen(function*() {
      const egs = yield* onboarded()
      const signed = yield* egs.sign(yield* simplified("INV-1"))
      const report = yield* egs.check({ ...signed, xml: breakSignature(signed.xml) })
      return report.errors.find((i) => i.code === "signatureValue")?.fix ?? ""
    }),
    env === undefined ? {} : { env }
  )

describe("sandbox", () => {
  it.effect("a signatureValue error in the sandbox points at Signer.layerSandbox", () =>
    Effect.gen(function*() {
      assert.include(yield* signatureFix(), "Signer.layerSandbox")
      assert.notInclude(yield* signatureFix("simulation"), "layerSandbox")
    }))

  it.effect("Signer.layerSandbox gives every EGS the SDK sample key", () =>
    Effect.gen(function*() {
      const signer = yield* Signer
      const a = yield* signer.generate("a")
      const b = yield* signer.generate("b")
      const sdk = Keys.publicKey(yield* Keys.parsePem(SDK_KEY()))
      assert.deepStrictEqual(a.publicKey, sdk)
      assert.deepStrictEqual(b.publicKey, sdk)
      assert.strictEqual((yield* signer.sign(a.key, new Uint8Array([1, 2, 3]))).length > 0, true)
    }).pipe(Effect.provide(Signer.layerSandbox(SDK_KEY()).pipe(Layer.provide(ZatcaEnv.Sandbox)))))

  it.effect("Signer.layerSandbox refuses simulation and production", () =>
    Effect.gen(function*() {
      for (const env of [ZatcaEnv.Simulation, ZatcaEnv.Production]) {
        const error = yield* Layer.build(Signer.layerSandbox(SDK_KEY()).pipe(Layer.provide(env))).pipe(Effect.scoped, Effect.flip)
        assert.strictEqual(error._tag, "CryptoError")
        assert.include(error.message, "sandbox only")
      }
    }))
})
