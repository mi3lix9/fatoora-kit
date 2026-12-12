/**
 * EC key handling: generate (secp256k1), read PEM (SEC1 `EC PRIVATE KEY` or PKCS#8
 * `PRIVATE KEY`, on secp256k1 or P-256), write SEC1 PEM, derive public key bytes.
 */
import { p256 } from "@noble/curves/nist.js"
import { secp256k1 } from "@noble/curves/secp256k1.js"
import { Effect, Redacted } from "effect"
import { CryptoError } from "../Errors.js"
import type { KeyRef } from "../Egs/Record.js"
import {
  bitString,
  bytesToBigInt,
  explicit,
  fromPem,
  integer,
  octetString,
  oid,
  oidToString,
  readChildren,
  readTlv,
  sequence,
  toPem
} from "./Der.js"

const OID_SECP256K1 = "1.3.132.0.10"
const OID_P256 = "1.2.840.10045.3.1.7"
const OID_EC_PUBLIC_KEY = "1.2.840.10045.2.1"

/** The curves ZATCA accepts for EGS keys: secp256k1 (the default) and P-256 (prime256v1). */
export type Curve = "secp256k1" | "p256"

const CURVE_OIDS: Readonly<Record<Curve, string>> = { secp256k1: OID_SECP256K1, p256: OID_P256 }

/** The `@noble/curves` implementation of a curve. */
export const ecdsa = (curve: Curve) => (curve === "p256" ? p256 : secp256k1)

/** The curve named by an `ECParameters` OID, or `undefined` when it is neither. */
export const curveOfOid = (dotted: string): Curve | undefined =>
  dotted === OID_SECP256K1 ? "secp256k1" : dotted === OID_P256 ? "p256" : undefined

/** A key pair: 32-byte scalar and the 65-byte uncompressed point `04 || X || Y`. */
export interface KeyPair {
  readonly privateKey: Uint8Array
  readonly publicKey: Uint8Array
}

/** Uncompressed SEC1 public key (65 bytes) of a 32-byte private scalar (secp256k1 unless `curve` says otherwise). */
export const publicKey = (privateKey: Uint8Array, curve: Curve = "secp256k1"): Uint8Array =>
  ecdsa(curve).getPublicKey(privateKey, false)

/** Generate a fresh secp256k1 key pair from the platform CSPRNG. */
export const generate = (): KeyPair => {
  const privateKey = secp256k1.utils.randomSecretKey()
  return { privateKey, publicKey: publicKey(privateKey) }
}

/**
 * `SubjectPublicKeyInfo` DER of an uncompressed point (secp256k1 unless `curve` says otherwise).
 * This is what QR tag 8 carries (88 bytes).
 */
export const spki = (uncompressedPoint: Uint8Array, curve: Curve = "secp256k1"): Uint8Array =>
  sequence(sequence(oid(OID_EC_PUBLIC_KEY), oid(CURVE_OIDS[curve])), bitString(uncompressedPoint))

/** SEC1 `EC PRIVATE KEY` PEM (what `openssl ecparam -genkey -noout` writes). */
export const toSec1Pem = (privateKey: Uint8Array, curve: Curve = "secp256k1"): string =>
  toPem(
    "EC PRIVATE KEY",
    sequence(
      integer(1n),
      octetString(privateKey),
      explicit(0, oid(CURVE_OIDS[curve])),
      explicit(1, bitString(publicKey(privateKey, curve)))
    )
  )

const fail = (message: string, cause?: unknown) =>
  new CryptoError({ message, ...(cause === undefined ? {} : { cause }) })

/** A private scalar and the curve it belongs to. */
export interface PrivateKey {
  readonly privateKey: Uint8Array
  readonly curve: Curve
}

/** Key inside a SEC1 ECPrivateKey SEQUENCE body; a missing curve parameter means `fallback`. Throws `Error` on any curve but secp256k1 and P-256. */
const keyFromSec1 = (sec1: Uint8Array, fallback: Curve): PrivateKey => {
  const seq = readTlv(sec1).tlv
  if (seq.tag !== 0x30) throw new Error("not a SEQUENCE")
  const [version, priv, params] = readChildren(seq.value)
  if (version === undefined || bytesToBigInt(version.value) !== 1n || priv === undefined || priv.tag !== 0x04) {
    throw new Error("not an ECPrivateKey")
  }
  let curve = fallback
  if (params !== undefined && params.tag === 0xa0) {
    const named = readTlv(params.value).tlv
    const found = curveOfOid(oidToString(named.value))
    if (found === undefined) throw new Error(`curve ${oidToString(named.value)} is neither secp256k1 nor P-256`)
    curve = found
  }
  if (priv.value.length !== 32) throw new Error("private scalar is not 32 bytes")
  return { privateKey: priv.value, curve }
}

/**
 * Read the 32-byte private scalar and its curve from a PEM string. Accepts SEC1
 * (`BEGIN EC PRIVATE KEY`) and PKCS#8 (`BEGIN PRIVATE KEY`); rejects any curve
 * other than secp256k1 and P-256.
 */
export const parseKey = (pem: string): Effect.Effect<PrivateKey, CryptoError> =>
  Effect.try({
    try: () => {
      const { der, label } = fromPem(pem)
      if (label !== undefined && label !== "EC PRIVATE KEY" && label !== "PRIVATE KEY") {
        throw new Error(`unsupported PEM label "${label}"`)
      }
      const seq = readTlv(der).tlv
      const children = readChildren(seq.value)
      const version = children[0]
      // PKCS#8 is `SEQUENCE { INTEGER 0, SEQUENCE algorithm, OCTET STRING ECPrivateKey }`;
      // SEC1 is `SEQUENCE { INTEGER 1, OCTET STRING scalar, ... }`. The SDK writes PKCS#8 without PEM markers.
      if (version !== undefined && bytesToBigInt(version.value) === 0n) {
        const [, algorithm, inner] = children
        if (algorithm === undefined || inner === undefined) throw new Error("malformed PKCS#8")
        const [algOid, curveOid] = readChildren(algorithm.value)
        if (algOid === undefined || oidToString(algOid.value) !== OID_EC_PUBLIC_KEY) {
          throw new Error("PKCS#8 key is not an EC key")
        }
        const curve = curveOid === undefined ? undefined : curveOfOid(oidToString(curveOid.value))
        if (curve === undefined) throw new Error("PKCS#8 key is neither on secp256k1 nor on P-256")
        return keyFromSec1(inner.value, curve)
      }
      return keyFromSec1(der, "secp256k1")
    },
    catch: (cause) => fail(`Cannot read EC private key: ${cause instanceof Error ? cause.message : String(cause)}`, cause)
  })

/** Like `parseKey`, keeping only the scalar. */
export const parsePem = (pem: string): Effect.Effect<Uint8Array, CryptoError> =>
  Effect.map(parseKey(pem), (key) => key.privateKey)

/** Scalar and curve of a `KeyRef`. `Ref` keys live in a KMS; they need a custom `Signer`. */
export const keyOf = (key: KeyRef): Effect.Effect<PrivateKey, CryptoError> =>
  key._tag === "Local"
    ? parseKey(Redacted.value(key.privateKeyPem))
    : Effect.fail(
      fail(
        `Key "${key.ref}" is held outside this process. Provide a custom Signer (KMS/HSM) instead of Signer.layerLocal.`
      )
    )

/** Scalar of a `KeyRef` (see `keyOf`). */
export const scalarOf = (key: KeyRef): Effect.Effect<Uint8Array, CryptoError> =>
  Effect.map(keyOf(key), (k) => k.privateKey)

/** A `KeyRef` of the local kind for a scalar (SEC1 PEM, redacted). */
export const localRef = (privateKey: Uint8Array, curve: Curve = "secp256k1"): KeyRef => ({
  _tag: "Local",
  privateKeyPem: Redacted.make(toSec1Pem(privateKey, curve))
})
