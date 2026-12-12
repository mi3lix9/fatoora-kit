/**
 * X.509 certificate parsing for the fields ZATCA signing needs: serial, issuer
 * string as the SDK renders it, subject, public key (point and SPKI), the CA's
 * signature bytes (QR tag 9), validity and the XAdES certificate digest.
 */
import { sha256 } from "@noble/hashes/sha2.js"
import { Effect } from "effect"
import { CryptoError } from "../Errors.js"
import {
  bytesToBigInt,
  fromBase64,
  fromPem,
  oidToString,
  readChildren,
  readTlv,
  toBase64,
  toHex
} from "./Der.js"
import type { Tlv } from "./Der.js"
import { curveOfOid } from "./Keys.js"
import type { Curve } from "./Keys.js"

/** Parsed certificate. All byte fields are plain `Uint8Array`s. */
export interface Certificate {
  /** DER bytes of the certificate. */
  readonly der: Uint8Array
  /** Base64 of the DER: the `ds:X509Certificate` body. */
  readonly base64: string
  /** Serial number in decimal, as `ds:X509SerialNumber` shows it. */
  readonly serialNumber: string
  /** Issuer as the SDK writes `ds:X509IssuerName`: RDNs reversed, joined by ", ". */
  readonly issuer: string
  /** Subject in the same format. */
  readonly subject: string
  /** Curve of the public key: secp256k1 or P-256. */
  readonly curve: Curve
  /** Uncompressed public key point (65 bytes). */
  readonly publicKey: Uint8Array
  /** `SubjectPublicKeyInfo` DER of the public key (QR tag 8). */
  readonly publicKeyDer: Uint8Array
  /** The CA's ECDSA signature over the TBS certificate, DER (QR tag 9). */
  readonly signature: Uint8Array
  /** Validity start, ISO 8601 UTC. */
  readonly notBefore: string
  /** Validity end, ISO 8601 UTC. */
  readonly notAfter: string
  /** XAdES `CertDigest`: `base64(hex(sha256(base64 of DER)))`. */
  readonly digest: string
}

/** Attribute short names used by the JDK when printing an X.500 name. */
const ATTRIBUTE_NAMES: Readonly<Record<string, string>> = {
  "2.5.4.3": "CN",
  "2.5.4.4": "SURNAME",
  "2.5.4.5": "SERIALNUMBER",
  "2.5.4.6": "C",
  "2.5.4.7": "L",
  "2.5.4.8": "ST",
  "2.5.4.9": "STREET",
  "2.5.4.10": "O",
  "2.5.4.11": "OU",
  "2.5.4.12": "T",
  "2.5.4.42": "GIVENNAME",
  "0.9.2342.19200300.100.1.25": "DC",
  "0.9.2342.19200300.100.1.1": "UID",
  "1.2.840.113549.1.9.1": "EMAILADDRESS"
}

const escapeValue = (value: string): string => value.replace(/([,+"\\<>;])/g, "\\$1")

/** Decode a directory string value (UTF8String, PrintableString, IA5String, BMPString…). */
const decodeString = (t: Tlv): string => {
  if (t.tag === 0x1e) {
    // BMPString: UTF-16BE
    let s = ""
    for (let i = 0; i + 1 < t.value.length; i += 2) s += String.fromCharCode((t.value[i]! << 8) | t.value[i + 1]!)
    return s
  }
  return new TextDecoder().decode(t.value)
}

/** Render an X.500 Name the way the JDK (and so the SDK) does: last RDN first, `, ` separated. */
const formatName = (name: Tlv): string => {
  const rdns: Array<string> = []
  for (const rdn of readChildren(name.value)) {
    const parts: Array<string> = []
    for (const atv of readChildren(rdn.value)) {
      const [typeTlv, valueTlv] = readChildren(atv.value)
      const dotted = oidToString(typeTlv!.value)
      parts.push(`${ATTRIBUTE_NAMES[dotted] ?? `OID.${dotted}`}=${escapeValue(decodeString(valueTlv!))}`)
    }
    rdns.push(parts.join("+"))
  }
  return rdns.reverse().join(", ")
}

/** ISO 8601 UTC from an ASN.1 UTCTime or GeneralizedTime. */
const formatTime = (t: Tlv): string => {
  const s = new TextDecoder().decode(t.value)
  const m = t.tag === 0x17 ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(s) : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(s)
  if (m === null) throw new Error(`unsupported time "${s}"`)
  const year = t.tag === 0x17 ? (Number(m[1]) >= 50 ? 1900 + Number(m[1]) : 2000 + Number(m[1])) : Number(m[1])
  return `${String(year).padStart(4, "0")}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}Z`
}

const parseDer = (der: Uint8Array): Certificate => {
  const cert = readTlv(der).tlv
  const [tbs, , signatureBits] = readChildren(cert.value)
  if (tbs === undefined || signatureBits === undefined) throw new Error("malformed certificate")
  const fields = readChildren(tbs.value)
  // [0] version is optional-explicit; serial follows it.
  let i = fields[0]?.tag === 0xa0 ? 1 : 0
  const serial = fields[i++]
  i++ // signature algorithm
  const issuer = fields[i++]
  const validity = fields[i++]
  const subject = fields[i++]
  const spkiTlv = fields[i++]
  if (serial === undefined || issuer === undefined || validity === undefined || subject === undefined || spkiTlv === undefined) {
    throw new Error("malformed TBSCertificate")
  }
  const [alg, keyBits] = readChildren(spkiTlv.value)
  const [algOid, curveOid] = readChildren(alg!.value)
  const curve = curveOid === undefined ? undefined : curveOfOid(oidToString(curveOid.value))
  if (oidToString(algOid!.value) !== "1.2.840.10045.2.1" || curve === undefined) {
    throw new Error("certificate key is neither secp256k1 nor P-256")
  }
  const [notBefore, notAfter] = readChildren(validity.value)
  const base64 = toBase64(der)
  return {
    der,
    base64,
    serialNumber: bytesToBigInt(serial.value).toString(10),
    issuer: formatName(issuer),
    subject: formatName(subject),
    curve,
    publicKey: keyBits!.value.subarray(1),
    publicKeyDer: spkiTlv.raw,
    // BIT STRING content minus the leading "unused bits" octet.
    signature: signatureBits.value.subarray(1),
    notBefore: formatTime(notBefore!),
    notAfter: formatTime(notAfter!),
    digest: toBase64(new TextEncoder().encode(toHex(sha256(new TextEncoder().encode(base64)))))
  }
}

/**
 * Parse a certificate given as PEM, a bare base64 DER body, or a FATOORA
 * `binarySecurityToken` (base64 of the base64 DER body).
 */
export const parse = (input: string): Effect.Effect<Certificate, CryptoError> =>
  Effect.try({
    try: () => {
      const { der: first } = fromPem(input)
      // A binarySecurityToken decodes to ASCII base64 instead of DER (which starts with 0x30).
      if (first[0] !== 0x30) {
        const inner = fromBase64(new TextDecoder().decode(first))
        return parseDer(inner)
      }
      return parseDer(first)
    },
    catch: (cause) =>
      new CryptoError({
        message: `Cannot parse certificate: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause
      })
  })
