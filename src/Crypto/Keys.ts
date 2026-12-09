/**
 * secp256k1 key handling: generate, read PEM (SEC1 `EC PRIVATE KEY` or PKCS#8
 * `PRIVATE KEY`), write SEC1 PEM, derive public key bytes.
 */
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
const OID_EC_PUBLIC_KEY = "1.2.840.10045.2.1"

/** A secp256k1 key pair: 32-byte scalar and the 65-byte uncompressed point `04 || X || Y`. */
export interface KeyPair {
  readonly privateKey: Uint8Array
  readonly publicKey: Uint8Array
}

/** Uncompressed SEC1 public key (65 bytes) of a 32-byte private scalar. */
export const publicKey = (privateKey: Uint8Array): Uint8Array => secp256k1.getPublicKey(privateKey, false)

/** Generate a fresh secp256k1 key pair from the platform CSPRNG. */
export const generate = (): KeyPair => {
  const privateKey = secp256k1.utils.randomSecretKey()
  return { privateKey, publicKey: publicKey(privateKey) }
}

/**
 * `SubjectPublicKeyInfo` DER of an uncompressed secp256k1 point. This is what
 * QR tag 8 carries (88 bytes).
 */
export const spki = (uncompressedPoint: Uint8Array): Uint8Array =>
  sequence(sequence(oid(OID_EC_PUBLIC_KEY), oid(OID_SECP256K1)), bitString(uncompressedPoint))

/** SEC1 `EC PRIVATE KEY` PEM (what `openssl ecparam -genkey -noout` writes). */
export const toSec1Pem = (privateKey: Uint8Array): string =>
  toPem(
    "EC PRIVATE KEY",
    sequence(
      integer(1n),
      octetString(privateKey),
      explicit(0, oid(OID_SECP256K1)),
      explicit(1, bitString(publicKey(privateKey)))
    )
  )

const fail = (message: string, cause?: unknown) =>
  new CryptoError({ message, ...(cause === undefined ? {} : { cause }) })

/** Scalar inside a SEC1 ECPrivateKey SEQUENCE body. Throws `Error` when it is not secp256k1. */
const scalarFromSec1 = (sec1: Uint8Array): Uint8Array => {
  const seq = readTlv(sec1).tlv
  if (seq.tag !== 0x30) throw new Error("not a SEQUENCE")
  const [version, priv, params] = readChildren(seq.value)
  if (version === undefined || bytesToBigInt(version.value) !== 1n || priv === undefined || priv.tag !== 0x04) {
    throw new Error("not an ECPrivateKey")
  }
  if (params !== undefined && params.tag === 0xa0) {
    const curve = readTlv(params.value).tlv
    if (oidToString(curve.value) !== OID_SECP256K1) {
      throw new Error(`curve ${oidToString(curve.value)} is not secp256k1`)
    }
  }
  if (priv.value.length !== 32) throw new Error("private scalar is not 32 bytes")
  return priv.value
}

/**
 * Read the 32-byte private scalar from a PEM string. Accepts SEC1
 * (`BEGIN EC PRIVATE KEY`) and PKCS#8 (`BEGIN PRIVATE KEY`); rejects any curve
 * other than secp256k1.
 */
export const parsePem = (pem: string): Effect.Effect<Uint8Array, CryptoError> =>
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
        if (curveOid === undefined || oidToString(curveOid.value) !== OID_SECP256K1) {
          throw new Error("PKCS#8 key is not on secp256k1")
        }
        return scalarFromSec1(inner.value)
      }
      return scalarFromSec1(der)
    },
    catch: (cause) => fail(`Cannot read secp256k1 private key: ${cause instanceof Error ? cause.message : String(cause)}`, cause)
  })

/** Scalar of a `KeyRef`. `Ref` keys live in a KMS; they need a custom `Signer`. */
export const scalarOf = (key: KeyRef): Effect.Effect<Uint8Array, CryptoError> =>
  key._tag === "Local"
    ? parsePem(Redacted.value(key.privateKeyPem))
    : Effect.fail(
      fail(
        `Key "${key.ref}" is held outside this process. Provide a custom Signer (KMS/HSM) instead of Signer.layerLocal.`
      )
    )

/** A `KeyRef` of the local kind for a scalar (SEC1 PEM, redacted). */
export const localRef = (privateKey: Uint8Array): KeyRef => ({
  _tag: "Local",
  privateKeyPem: Redacted.make(toSec1Pem(privateKey))
})
