/** Shared fixtures for the end-to-end tests. */
import { Effect, Layer } from "effect"
import * as Egs from "../../src/Egs/index.js"
import type { Services } from "../../src/Egs/Handle.js"
import * as Invoice from "../../src/Invoice/index.js"
import * as Testing from "../../src/Testing/index.js"
import { buyer, seller } from "../invoice/samples.js"

export { buyer, seller }

export const device = { solution: "Acme POS", model: "X1", serial: "0001" }
export const branch = { name: "Riyadh Main", industry: "Retail" }

export const egsInput = (id: string, issues: Egs.MakeInput["issues"] = ["standard", "simplified"]): Egs.MakeInput => ({
  id,
  seller,
  device,
  branch,
  issues
})

/** Create and onboard an EGS against whatever layers are provided. */
export const onboarded = (id = "egs-1", issues?: Egs.MakeInput["issues"]) =>
  Effect.gen(function*() {
    const egs = yield* Egs.make(egsInput(id, issues))
    yield* egs.onboard({ otp: "123345" })
    return egs
  })

export const simplified = (number: string, input: Partial<Invoice.SimplifiedInput> = {}) =>
  Invoice.simplified({
    number,
    lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
    payment: { means: "cash" },
    ...input
  })

export const standard = (number: string, input: Partial<Invoice.StandardInput> = {}) =>
  Invoice.standard({
    number,
    buyer,
    supplyDate: "2026-12-09",
    lines: [{ name: "Consulting", quantity: 10, unitPrice: "500.00", unitCode: "HUR" }],
    payment: { means: "bank-transfer", terms: "Net 30" },
    ...input
  })

export type Env = Services | Testing.Control

/** Run a test body on a fresh fake ZATCA. */
export const withZatca = <A, E>(
  effect: Effect.Effect<A, E, Env>,
  options?: Parameters<typeof Testing.layer>[0]
): Effect.Effect<A, E> => Effect.provide(effect, Testing.layer(options) as Layer.Layer<Env>)
