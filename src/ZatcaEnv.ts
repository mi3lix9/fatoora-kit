/**
 * Which FATOORA environment to talk to. Provide exactly one of the layers;
 * forgetting it is a compile error, so nothing reaches production by accident.
 *
 * ```ts
 * program.pipe(Effect.provide(ZatcaEnv.Sandbox))
 * ```
 */
import { Config, Context, Effect, Layer } from "effect"
import type { Environment } from "./Egs/Record.js"

export interface Interface {
  readonly name: Environment
  /** API base URL, no trailing slash. */
  readonly baseUrl: string
  /** CSR `certificateTemplateName` extension value. */
  readonly certificateTemplate: string
}

export class ZatcaEnv extends Context.Service<ZatcaEnv, Interface>()("fatoora-kit/ZatcaEnv") {}

const HOST = "https://gw-fatoora.zatca.gov.sa/e-invoicing"

export const sandbox: Interface = {
  name: "sandbox",
  baseUrl: `${HOST}/developer-portal`,
  certificateTemplate: "TSTZATCA-Code-Signing"
}
export const simulation: Interface = {
  name: "simulation",
  baseUrl: `${HOST}/simulation`,
  certificateTemplate: "PREZATCA-Code-Signing"
}
export const production: Interface = {
  name: "production",
  baseUrl: `${HOST}/core`,
  certificateTemplate: "ZATCA-Code-Signing"
}

export const byName: Record<Environment, Interface> = { sandbox, simulation, production }

/** Developer portal: sandbox with test certificates; OTPs from sandbox.zatca.gov.sa. */
export const Sandbox = Layer.succeed(ZatcaEnv, sandbox)
/** Pre-production simulation portal: real OTPs, test-signed certificates. */
export const Simulation = Layer.succeed(ZatcaEnv, simulation)
/** Production: legally binding. */
export const Production = Layer.succeed(ZatcaEnv, production)

/** Custom environment, e.g. behind a proxy. */
export const make = (options: { readonly name: Environment; readonly baseUrl?: string }) =>
  Layer.succeed(ZatcaEnv, {
    ...byName[options.name],
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl.replace(/\/+$/, "") })
  })

/** Reads `ZATCA_ENV` ("sandbox" | "simulation" | "production") and optional `ZATCA_BASE_URL`. */
export const layerConfig = Layer.effect(
  ZatcaEnv,
  Effect.gen(function*() {
    const name = yield* Config.Literals(["sandbox", "simulation", "production"], "ZATCA_ENV")
    const baseUrl = yield* Config.option(Config.String("ZATCA_BASE_URL"))
    const env = byName[name]
    return baseUrl._tag === "Some" ? { ...env, baseUrl: baseUrl.value.replace(/\/+$/, "") } : env
  })
)
