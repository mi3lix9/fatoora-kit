/**
 * Type-level tests: they are checked by `bun run typecheck`. Each `@ts-expect-error`
 * fails the build if the line below it ever compiles.
 */
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { Egs, EgsStore, Fatoora, Invoice, Signer, Zatca, ZatcaEnv } from "../../src/index.js"
import type { Info, Signed, Submitted } from "../../src/index.js"
import { layer as testLayer } from "../../src/Testing/index.js"
import type { Handle } from "../../src/Egs/index.js"
import { egsInput } from "./helpers.js"
import type * as P from "../../src/promise.js"

const program = Effect.gen(function*() {
  const egs = yield* Egs.make(egsInput("egs-1"))
  yield* egs.onboard({ otp: "123345" })
  const signed = yield* egs.sign(yield* Invoice.simplified({ number: "1", lines: [{ name: "x", quantity: 1, unitPrice: 1 }] }))
  return yield* egs.submit(signed)
})

/** Compiles only when `R` is exactly `Expected`. */
const requires = <A, E, R>(_effect: Effect.Effect<A, E, R>) => <Expected>(..._same: [R] extends [Expected] ? ([Expected] extends [R] ? [] : [never]) : [never]) => undefined

it("the R of the public API names exactly what is missing", () => {
  // Nothing provided: every service is named.
  requires(program)<EgsStore | Signer | Fatoora | ZatcaEnv>()
  // Zatca.layer provides everything except the environment: the program still needs ZatcaEnv.
  const withZatca = program.pipe(Effect.provide(Zatca.layer))
  requires(withZatca)<ZatcaEnv>()
  // @ts-expect-error forgetting ZatcaEnv: the effect cannot be run, its R is not never
  const forgotten: Effect.Effect<unknown, unknown, never> = withZatca
  void forgotten
  // Providing the environment completes it.
  const complete: Effect.Effect<unknown, unknown, never> = withZatca.pipe(Effect.provide(ZatcaEnv.Sandbox))
  void complete
  // The test layer needs nothing.
  const tested: Effect.Effect<unknown, unknown, never> = program.pipe(Effect.provide(testLayer()))
  void tested
})

it("each handle method names only the services it uses", () => {
  const egs = {} as Handle
  const types = () => {
    requires(egs.status)<EgsStore>()
    requires(egs.sign({} as never))<EgsStore | Signer | ZatcaEnv>()
    requires(egs.report({} as never))<EgsStore | Fatoora | ZatcaEnv>()
    requires(egs.check({} as never))<EgsStore>()
  }
  void types
})

it("Zatca.make requires what the adapters require, plus ZatcaEnv", () => {
  const store = Layer.succeed(EgsStore, {} as never) as Layer.Layer<EgsStore, never, never>
  const layer = Zatca.make({ store })
  requires(Effect.provide(program, layer))<ZatcaEnv>()
})

it("Signed, Submitted and Info are exported from the root and are the Invoice.* types", () => {
  const same = <A, B>(..._ok: [A] extends [B] ? ([B] extends [A] ? [] : [never]) : [never]) => undefined
  same<Signed, Invoice.Signed>()
  same<Submitted, Invoice.Submitted>()
  same<Info, Invoice.Info>()
})

describe("input types", () => {
  it("exports Seller, Device and Branch for typed samples", () => {
    const seller = {
      name: "Acme",
      vatNumber: "399999999900003",
      crn: "1010010000",
      address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
    } satisfies Invoice.Seller
    const device: P.Device = { solution: "Acme POS", model: "X1", serial: "0001" }
    const branch: P.Branch = { name: "Riyadh Main", industry: "Retail" }
    const s: P.Seller = seller
    expect(Schema.decodeUnknownSync(Egs.Branch)(branch)).toEqual(branch)
    expect(Schema.decodeUnknownSync(Egs.Device)(device)).toEqual(device)
    expect(Schema.decodeUnknownSync(Invoice.Seller)(s)).toEqual(s)
    expect(() => Schema.decodeUnknownSync(Egs.Branch)({ name: "x" })).toThrow()
  })
})
