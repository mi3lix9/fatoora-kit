/**
 * `ZatcaTest`: everything an app needs to test against ZATCA without a network.
 *
 * ```ts
 * program.pipe(Effect.provide(ZatcaTest.layer({ fatoora: ["reported", "rejected:BR-KSA-17"] })))
 * ```
 *
 * The layer provides `EgsStore` (memory), `Signer` (local), `ZatcaEnv` (sandbox),
 * a fake `Fatoora` that behaves like the sandbox (real X.509 certificates from
 * an in-memory test CA, the six compliance checks, duplicate detection, 208/409),
 * a frozen `Clock` and a seeded `Random` (byte-identical XML on every run), and
 * the `ZatcaTest.Control` service to read the calls it received and move time.
 */
import { Context, DateTime, Duration, Effect, Layer, Random } from "effect"
import { Clock } from "effect"
import { makeFake } from "./Fake.js"
import type { Call, Outcome } from "./Fake.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { layerLocal } from "../Crypto/LocalSigner.js"
import * as Keys from "../Crypto/Keys.js"
import { Signer } from "../Signer.js"
import type { Environment } from "../Egs/Record.js"
import type { EgsStore as EgsStoreTag } from "../EgsStore.js"
import * as Stores from "../EgsStore/index.js"
import { Fatoora } from "../Fatoora.js"
import { layerMemory as outboxMemory } from "../Outbox/Core.js"
import type { Outbox as OutboxTag } from "../Outbox/Core.js"
import { byName, ZatcaEnv } from "../ZatcaEnv.js"

/** Kept from the package's old name: the SDK-verified goldens depend on these exact bytes. */
const DEFAULT_SEED = "zatca-effect"

export type { Call, Outcome }
export { caPublicKey } from "./Ca.js"

/** Options of `ZatcaTest.layer`. */
export interface Options {
  /**
   * Outcomes for `report` and `clear` calls, consumed in order; once used up the
   * fake succeeds. See `Outcome`.
   */
  readonly fatoora?: ReadonlyArray<Outcome>
  /** Outcomes for the compliance invoice checks during `onboard`, consumed in order. */
  readonly compliance?: ReadonlyArray<Outcome>
  /** Only this OTP is accepted (default: any, like the sandbox). A wrong one is `Unauthorized`. */
  readonly otp?: string
  /** The environment `ZatcaEnv` reports. Default `"sandbox"`. */
  readonly env?: Environment
  /** The frozen clock's start (ISO string, epoch millis or Date). Default `2026-12-09T09:00:00Z`. */
  readonly now?: string | number | Date
  /** Seed of the deterministic `Random` (invoice UUIDs, key-independent). Default: a fixed internal seed. */
  readonly seed?: string | number
  /** Another `EgsStore` layer (file, SQL) instead of memory. It must not need anything else: provide its dependencies first. */
  readonly store?: Layer.Layer<EgsStoreTag, any, never>
  /** Provide an in-memory `Outbox`, so `egs.submit` queues on a scripted `"unavailable"`. Default false. */
  readonly outbox?: boolean
  /** Validity of issued certificates in days. Default 1825 (5 years). */
  readonly certificateValidityDays?: number
}

/** Handles into the running fake. */
export class Control extends Context.Service<Control, {
  /** Every call the fake Fatoora received, oldest first. */
  readonly calls: Effect.Effect<ReadonlyArray<Call>>
  /** Move the frozen clock to a time. */
  readonly setTime: (time: string | number | Date) => Effect.Effect<void>
  /** Move the frozen clock forward. */
  readonly advance: (duration: Duration.Input) => Effect.Effect<void>
  /** Append outcomes for `report` and `clear` calls. */
  readonly script: (outcomes: ReadonlyArray<Outcome>) => Effect.Effect<void>
  /** Append outcomes for compliance invoice checks. */
  readonly scriptCompliance: (outcomes: ReadonlyArray<Outcome>) => Effect.Effect<void>
}>()("fatoora-kit/ZatcaTest/Control") {}

const DEFAULT_NOW = "2026-12-09T09:00:00Z"

const millisOf = (time: string | number | Date): number =>
  DateTime.toEpochMillis(DateTime.makeUnsafe(time))

/** A clock that stands still until moved. Sleeps are real, so retries and schedules still run. */
const makeClock = (initial: number) => {
  let now = initial
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => now,
    currentTimeMillis: Effect.sync(() => now),
    currentTimeNanosUnsafe: () => BigInt(now) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(now) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(Math.round(performance.now() * 1_000_000)),
    monotonicTimeNanos: Effect.sync(() => BigInt(Math.round(performance.now() * 1_000_000))),
    sleep: (duration) =>
      Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, Duration.toMillis(duration))))
  }
  return { clock, get: () => now, set: (millis: number) => { now = millis } }
}

/** mulberry32 over a string seed: deterministic, not secure (the invoice UUIDs it makes are test data). */
const makeRandom = (seed: string | number): Random.Random => {
  let state = 0
  for (const ch of String(seed)) state = (Math.imul(state, 31) + ch.charCodeAt(0)) | 0
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    nextDoubleUnsafe: next,
    nextIntUnsafe: () => Math.floor(next() * Number.MAX_SAFE_INTEGER)
  }
}

/** Local signing with keys derived from the seed and the EGS id, so key, CSR, certificate and signatures repeat on every run. */
const seededSigner = (seed: string | number): Layer.Layer<Signer> =>
  Layer.effect(
    Signer,
    Effect.gen(function*() {
      const local = yield* Effect.service(Signer).pipe(Effect.provide(layerLocal))
      const generated = new Map<string, number>()
      return Signer.of({
        ...local,
        generate: (egsId) =>
          Effect.sync(() => {
            const n = (generated.get(egsId) ?? 0) + 1
            generated.set(egsId, n)
            const privateKey = sha256(new TextEncoder().encode(`zatca-effect/Testing/key/${seed}/${egsId}/${n}`))
            return { key: Keys.localRef(privateKey), publicKey: Keys.publicKey(privateKey) }
          })
      })
    })
  )

/**
 * The test layer. Provides `EgsStore`, `Signer`, `Fatoora`, `ZatcaEnv`,
 * `ZatcaTest.Control` (and `Outbox` with `outbox: true`), plus the frozen
 * `Clock` and seeded `Random`. Needs nothing.
 *
 * Everything it provides is created per layer build, so each `Effect.provide`
 * (or `it.layer`) starts from a clean store, an empty call log and the start time.
 */
export const layer = <const Queue extends boolean = false, Store extends Layer.Layer<EgsStoreTag, any, never> = Layer.Layer<EgsStoreTag>>(
  options: Omit<Options, "outbox" | "store"> & { readonly outbox?: Queue; readonly store?: Store } = {}
): Layer.Layer<EgsStoreTag | Signer | Fatoora | ZatcaEnv | Control | (Queue extends true ? OutboxTag : never), Layer.Error<Store>, never> =>
  Layer.unwrap(Effect.sync(() => build(options))) as never

const build = (options: Omit<Options, "outbox"> & { readonly outbox?: boolean }) => {
  const time = makeClock(millisOf(options.now ?? DEFAULT_NOW))
  const script = [...(options.fatoora ?? [])]
  const compliance = [...(options.compliance ?? [])]
  const fake = makeFake({
    script,
    compliance,
    ...(options.otp === undefined ? {} : { otp: options.otp }),
    validityDays: options.certificateValidityDays ?? 1825,
    now: time.get
  })
  const control = Control.of({
    calls: Effect.sync(() => [...fake.calls]),
    setTime: (value) => Effect.sync(() => time.set(millisOf(value))),
    advance: (duration) => Effect.sync(() => time.set(time.get() + Duration.toMillis(duration))),
    script: (outcomes) => Effect.sync(() => void script.push(...outcomes)),
    scriptCompliance: (outcomes) => Effect.sync(() => void compliance.push(...outcomes))
  })
  return Layer.mergeAll(
    (options.store ?? Stores.layerMemory) as Layer.Layer<EgsStoreTag>,
    seededSigner(options.seed ?? DEFAULT_SEED),
    Layer.succeed(Fatoora, Fatoora.of(fake.service)),
    Layer.succeed(ZatcaEnv, byName[options.env ?? "sandbox"]),
    Layer.succeed(Control, control),
    options.outbox === true ? outboxMemory : (Layer.empty as unknown as Layer.Layer<OutboxTag>),
    Layer.succeed(Clock.Clock, time.clock),
    Layer.succeed(Random.Random, makeRandom(options.seed ?? DEFAULT_SEED))
  )
}

/** The fake `Fatoora` alone, as a layer, with the same scripting (for `Zatca.make({ fatoora })`). Uses the program's `Clock`. */
export const fatoora = (options: Pick<Options, "fatoora" | "compliance" | "otp" | "certificateValidityDays"> = {}): Layer.Layer<Fatoora> =>
  Layer.effect(
    Fatoora,
    Effect.clockWith((clock) =>
      Effect.succeed(
        Fatoora.of(
          makeFake({
            script: [...(options.fatoora ?? [])],
            compliance: [...(options.compliance ?? [])],
            ...(options.otp === undefined ? {} : { otp: options.otp }),
            validityDays: options.certificateValidityDays ?? 1825,
            now: () => clock.currentTimeMillisUnsafe()
          }).service
        )
      ))
  )
