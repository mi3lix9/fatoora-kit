import { secp256k1 } from "@noble/curves/secp256k1.js"
import { it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { expect } from "vitest"
import * as Csr from "../../src/Crypto/Csr.js"
import { fromBase64, fromPem, readChildren, readTlv } from "../../src/Crypto/Der.js"
import * as Keys from "../../src/Crypto/Keys.js"
import { layerLocal } from "../../src/Crypto/LocalSigner.js"
import * as ZatcaEnv from "../../src/ZatcaEnv.js"
import { SDK_KEY, readGolden } from "./samples.js"

interface CsrGolden {
  readonly config: Record<string, string>
  readonly csr: string
}
const sdk = readGolden<CsrGolden>("csr.json")

const requestParts = (base64OfPem: string) => {
  const pem = Buffer.from(base64OfPem, "base64").toString("utf8")
  const der = fromPem(pem).der
  const [info, algorithm, signature] = readChildren(readTlv(der).tlv.value)
  return { info: info!, algorithm: algorithm!, signature: signature!, pem }
}

const make = (overrides: Partial<Parameters<typeof Csr.make>[0]> = {}) =>
  Csr.make({
    env: ZatcaEnv.production,
    commonName: sdk.config["csr.common.name"]!,
    seller: { name: sdk.config["csr.organization.name"]!, vatNumber: sdk.config["csr.organization.identifier"]! },
    device: { solution: "TST", model: "TST", serial: "ed22f1d8-e6a2-1118-9b58-d9a8f11e445f" },
    branch: { name: sdk.config["csr.organization.unit.name"]!, industry: sdk.config["csr.industry.business.category"]! },
    issues: ["standard", "simplified"],
    address: sdk.config["csr.location.address"]!,
    key: { _tag: "Local", privateKeyPem: Redacted.make(SDK_KEY()) },
    ...overrides
  }).pipe(Effect.provide(layerLocal))

// Proves: same inputs give the SDK's CertificationRequestInfo byte for byte (subject, extension set and
// order, template encoding, SAN directoryName), once the SDK's throwaway public key is swapped for ours.
it.effect("Csr.make builds the same CertificationRequestInfo as `fatoora -csr`", () =>
  Effect.gen(function*() {
    const ours = requestParts(yield* make())
    const theirs = requestParts(sdk.csr)
    const point = (info: Uint8Array) => {
      const spki = readChildren(readChildren(info.subarray(0))[0]!.value)[2]!
      return readChildren(spki.value)[1]!.value.subarray(1)
    }
    const theirInfo = Buffer.from(theirs.info.raw)
    const theirPoint = Buffer.from(point(theirs.info.raw))
    const ourPoint = Buffer.from(point(ours.info.raw))
    expect(theirPoint).toHaveLength(65)
    const swapped = Buffer.from(theirInfo)
    swapped.set(ourPoint, theirInfo.indexOf(theirPoint))
    expect(Buffer.from(ours.info.raw).equals(swapped)).toBe(true)
    expect(Buffer.from(ours.algorithm.raw).equals(Buffer.from(theirs.algorithm.raw))).toBe(true)
  }))

it.effect("the CSR is base64 of a PEM and its ECDSA signature verifies with the key's public point", () =>
  Effect.gen(function*() {
    const csr = yield* make()
    const { info, signature, pem } = requestParts(csr)
    expect(pem.startsWith("-----BEGIN CERTIFICATE REQUEST-----\n")).toBe(true)
    const scalar = yield* Keys.parsePem(SDK_KEY())
    expect(secp256k1.verify(signature.value.subarray(1), info.raw, Keys.publicKey(scalar), { format: "der", prehash: true, lowS: false })).toBe(true)
  }))

it.effect("certificate template and title flags follow the environment and issue kinds", () =>
  Effect.gen(function*() {
    const text = (b64: string) => Buffer.from(fromBase64(Buffer.from(b64, "base64").toString("utf8").replace(/-----[^-]+-----/g, ""))).toString("latin1")
    expect(text(yield* make({ env: ZatcaEnv.sandbox }))).toContain("TSTZATCA-Code-Signing")
    expect(text(yield* make({ env: ZatcaEnv.simulation }))).toContain("PREZATCA-Code-Signing")
    expect(Csr.titleFlags(["standard", "simplified"])).toBe("1100")
    expect(Csr.titleFlags(["standard"])).toBe("1000")
    expect(Csr.titleFlags(["simplified"])).toBe("0100")
  }))
