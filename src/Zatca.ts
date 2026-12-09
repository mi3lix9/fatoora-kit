/**
 * `Zatca`: the layers that wire every service an `Egs` needs.
 *
 * ```ts
 * program.pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.Sandbox))
 * ```
 *
 * `Zatca.layer` gives you the defaults (fetch `HttpClient` with manual redirects, `Fatoora.layer`,
 * `Signer.layerLocal`, `EgsStore.layerMemory`). It still needs `ZatcaEnv`: forget
 * it and the program does not compile, so nothing reaches production by accident.
 * `Zatca.make({ store, signer, outbox, fatoora, http })` swaps any of them.
 *
 * `ZatcaEnv` is read when the layer is built, so to talk to another environment
 * provide another `Zatca` layer (built with another `ZatcaEnv` layer), not a
 * per-call override.
 */
import { Effect, Layer } from "effect"
import { FetchHttpClient, type HttpClient } from "effect/http"
import { layerLocal } from "./Crypto/LocalSigner.js"
import type { EgsStore as EgsStoreTag } from "./EgsStore.js"
import * as Stores from "./EgsStore/index.js"
import type { Fatoora as FatooraTag } from "./Fatoora.js"
import * as FatooraLayers from "./Fatoora/index.js"
import type { Outbox as OutboxTag } from "./Outbox/Core.js"
import type { Signer as SignerTag } from "./Signer.js"
import { ZatcaEnv } from "./ZatcaEnv.js"

/** The services the default layers provide: what `Egs` methods ask for in `R`. `Outbox` is optional and not part of it. */
export type Services = EgsStoreTag | SignerTag | FatooraTag | ZatcaEnv

/**
 * The default `HttpClient`: fetch with redirects left to the caller (`redirect: "manual"`).
 * FATOORA answers a standard invoice with a 303 when clearance is switched off, and `fetch`
 * would follow it with a GET and hide the answer; the `Fatoora` layer needs the 303 itself to
 * fall back to the reporting endpoint. A custom `http` must keep `redirect: "manual"` too (and must not be
 * wrapped in `HttpClient.followRedirects`); otherwise a clearance call that met a redirect fails with
 * `UnexpectedResponse` rather than guessing.
 */
export const defaultHttp: Layer.Layer<HttpClient.HttpClient> = Layer.provide(
  FetchHttpClient.layer,
  Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })
)

/** Services of a layer, without the `HttpClient` the default `Fatoora` layer takes from `http`. */
type Needs<L extends Layer.Any> = Layer.Services<L>

/**
 * Build a `Zatca` layer from your adapters. Anything you leave out is the
 * default. The result provides `EgsStore`, `Signer`, `Fatoora` (and `Outbox` when
 * given) and passes `ZatcaEnv` through, and requires `ZatcaEnv` plus whatever
 * your adapters require.
 *
 * - `store`: an `EgsStore` layer (`EgsStore.layerFile`, `layerSql`, your own)
 * - `signer`: a `Signer` layer (`Signer.make(kms)`)
 * - `outbox`: an `Outbox` layer; with it `egs.submit` queues simplified invoices on an outage
 * - `fatoora`: a `Fatoora` layer (a recorder, a proxy, `ZatcaTest`'s fake)
 * - `http`: the `HttpClient` the default `Fatoora` layer uses (a proxy, retries, tracing)
 */
export const make = <
  Store extends Layer.Layer<EgsStoreTag, any, any> = Layer.Layer<EgsStoreTag>,
  Sgn extends Layer.Layer<SignerTag, any, any> = Layer.Layer<SignerTag>,
  Out extends Layer.Layer<OutboxTag, any, any> | Layer.Layer<never, never, never> = Layer.Layer<never>,
  Fat extends Layer.Layer<FatooraTag, any, any> = Layer.Layer<FatooraTag, never, ZatcaEnv | HttpClient.HttpClient>,
  Http extends Layer.Layer<HttpClient.HttpClient, any, any> = Layer.Layer<HttpClient.HttpClient>
>(options?: {
  readonly store?: Store
  readonly signer?: Sgn
  readonly outbox?: Out
  readonly fatoora?: Fat
  readonly http?: Http
}): Layer.Layer<
  Services | Layer.Success<Out>,
  Layer.Error<Store> | Layer.Error<Sgn> | Layer.Error<Out> | Layer.Error<Fat> | Layer.Error<Http>,
  | ZatcaEnv
  | Needs<Store>
  | Needs<Sgn>
  | Needs<Out>
  | Needs<Http>
  | Exclude<Needs<Fat>, HttpClient.HttpClient>
> => {
  const http = options?.http ?? defaultHttp
  const fatoora = Layer.provide(options?.fatoora ?? FatooraLayers.layer, http)
  const env = Layer.effect(ZatcaEnv, Effect.gen(function*() {
    return yield* ZatcaEnv
  }))
  const layers: Array<Layer.Layer<any, any, any>> = [
    options?.store ?? Stores.layerMemory,
    options?.signer ?? layerLocal,
    fatoora,
    env,
    ...(options?.outbox === undefined ? [] : [options.outbox as Layer.Layer<any, any, any>])
  ]
  return Layer.mergeAll(...(layers as unknown as [Layer.Layer<never, any, any>, ...Array<Layer.Layer<never, any, any>>])) as never
}

/** The default services: fetch `HttpClient`, `Fatoora.layer`, `Signer.layerLocal`, `EgsStore.layerMemory`. Needs `ZatcaEnv`. */
export const layer: Layer.Layer<Services, never, ZatcaEnv> = make()
