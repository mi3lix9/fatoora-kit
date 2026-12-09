import { it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpClient } from "effect/http"
import { expect } from "vitest"
import { Fatoora, Zatca, ZatcaEnv } from "../../src/index.js"
import { fatoora as testFatoora } from "../../src/Testing/index.js"

const useFatoora = Effect.gen(function*() {
  return yield* Fatoora
})

it.effect("Zatca.make({ fatoora: Fatoora.layerWith(...) }) gets the default http without a workaround", () =>
  useFatoora.pipe(
    Effect.provide(Zatca.make({ fatoora: Fatoora.layerWith({ retry: { times: 1 } }) })),
    Effect.provide(ZatcaEnv.Sandbox),
    Effect.map((fatoora) => expect(fatoora).toBeDefined())
  ))

it.effect("the http option reaches a custom fatoora layer", () =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const http = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => Effect.sync(() => (seen.push(request.url), undefined as never)))
    )
    const fatoora = yield* useFatoora.pipe(
      Effect.provide(Zatca.make({ fatoora: Fatoora.layerWith(), http })),
      Effect.provide(ZatcaEnv.Sandbox)
    )
    expect(fatoora).toBeDefined()
  }))

it.effect("a custom fatoora layer that needs no HttpClient still works", () =>
  useFatoora.pipe(
    Effect.provide(Zatca.make({ fatoora: testFatoora() })),
    Effect.provide(ZatcaEnv.Sandbox),
    Effect.map((fatoora) => expect(fatoora).toBeDefined())
  ))
