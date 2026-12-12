/**
 * An in-memory test certificate authority for `ZatcaTest`: reads a CSR and
 * issues an X.509 certificate for its public key, signed with a fixed secp256k1
 * CA key and a ZATCA-like issuer name. For tests only: the CA key is public.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { DateTime } from "effect"
import {
  bitString,
  bytesToBigInt,
  concat,
  explicit,
  fromBase64,
  fromPem,
  integer,
  oid,
  printableString,
  readChildren,
  readTlv,
  sequence,
  set,
  tlv,
  toBase64
} from "../Crypto/Der.js"
import { spki } from "../Crypto/Keys.js"
import type { Curve } from "../Crypto/Keys.js"

const utf8 = (s: string) => new TextEncoder().encode(s)

/** The test CA's private key. Public on purpose: nothing it signs is trusted anywhere. */
const CA_PRIVATE_KEY = sha256(utf8("zatca-effect/Testing/Ca"))

/** The test CA's public key (uncompressed point), to verify issued certificates in tests. */
export const caPublicKey: Uint8Array = secp256k1.getPublicKey(CA_PRIVATE_KEY, false)

const OID_ECDSA_SHA256 = "1.2.840.10045.4.3.2"
const OID_DC = "0.9.2342.19200300.100.1.25"
const OID_CN = "2.5.4.3"
const OID_TITLE = "2.5.4.12"

/** `DC=local, DC=gov, DC=extgazt, CN=TSTZATCA-TestCA` in the order ZATCA's own CAs write it. */
const ISSUER = sequence(
  ...["local", "gov", "extgazt"].map((dc) => set(sequence(oid(OID_DC), tlv(0x16, utf8(dc))))),
  set(sequence(oid(OID_CN), printableString("TSTZATCA-TestCA")))
)

/** What a CSR tells the CA. */
export interface ParsedCsr {
  /** Uncompressed public key point. */
  readonly publicKey: Uint8Array
  /** The subject `Name`, DER, copied into the certificate. */
  readonly subject: Uint8Array
  /** The `title` flags of the SAN (`1100`), if present. */
  readonly title?: string
  /** Whether the CSR's own signature verifies. */
  readonly signatureValid: boolean
}

/** Read what the CA needs from `csr` (the base64 of the PEM text, as FATOORA receives it). */
export const readCsr = (csr: string): ParsedCsr => {
  const pem = new TextDecoder().decode(fromBase64(csr))
  const der = fromPem(pem).der
  const request = readTlv(der).tlv
  const [info, , signature] = readChildren(request.value)
  if (info === undefined || signature === undefined) throw new Error("malformed CSR")
  const [, subject, key] = readChildren(info.value)
  if (subject === undefined || key === undefined) throw new Error("malformed CSR info")
  const point = readChildren(key.value)[1]!.value.subarray(1)
  const needle = oid(OID_TITLE)
  let title: string | undefined
  for (let i = 0; i + needle.length + 2 < der.length; i++) {
    if (needle.every((b, k) => der[i + k] === b) && der[i + needle.length] === 0x0c) {
      const length = der[i + needle.length + 1]!
      title = new TextDecoder().decode(der.subarray(i + needle.length + 2, i + needle.length + 2 + length))
      break
    }
  }
  let signatureValid = false
  try {
    signatureValid = secp256k1.verify(signature.value.subarray(1), info.raw, point, { prehash: true, format: "der" })
  } catch {
    signatureValid = false
  }
  return { publicKey: point, subject: subject.raw, ...(title === undefined ? {} : { title }), signatureValid }
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0")

/** UTCTime up to 2049, GeneralizedTime after. */
const time = (millis: number): Uint8Array => {
  const d = DateTime.toPartsUtc(DateTime.makeUnsafe(millis))
  const tail = `${pad(d.month)}${pad(d.day)}${pad(d.hour)}${pad(d.minute)}${pad(d.second)}Z`
  const year = d.year
  return year < 2050 ? tlv(0x17, utf8(`${pad(year % 100)}${tail}`)) : tlv(0x18, utf8(`${pad(year, 4)}${tail}`))
}

/**
 * Issue a certificate for `publicKey` with the CSR's subject, valid from
 * `notBefore` to `notAfter` (epoch millis), signed by the test CA. Returns DER.
 */
export const issueCertificate = (input: {
  readonly publicKey: Uint8Array
  readonly subject: Uint8Array
  readonly serial: bigint
  readonly notBefore: number
  readonly notAfter: number
  /** Curve of `publicKey`; secp256k1 when left out. */
  readonly curve?: Curve
}): Uint8Array => {
  const algorithm = sequence(oid(OID_ECDSA_SHA256))
  const tbs = sequence(
    explicit(0, integer(2n)),
    integer(input.serial),
    algorithm,
    ISSUER,
    sequence(time(input.notBefore), time(input.notAfter)),
    input.subject,
    spki(input.publicKey, input.curve)
  )
  const signature = secp256k1.sign(tbs, CA_PRIVATE_KEY, { format: "der", prehash: true })
  return sequence(tbs, algorithm, bitString(signature))
}

/** A deterministic 128-bit positive serial from a seed string. */
export const serialFrom = (seed: string): bigint => bytesToBigInt(concat(Uint8Array.of(0x11), sha256(utf8(seed)).subarray(0, 15)))

/** FATOORA's `binarySecurityToken`: base64 of the base64 DER certificate. */
export const tokenOf = (der: Uint8Array): string => toBase64(new TextEncoder().encode(toBase64(der)))

