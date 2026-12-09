/**
 * PKCS#10 certificate signing request for FATOORA onboarding, built with a
 * hand-written DER encoder. The structure mirrors the official SDK's
 * `fatoora -csr` output: subject `C, OU, O, CN`; extension request with the
 * certificate template name (OID 1.3.6.1.4.1.311.20.2) and a subjectAltName
 * directoryName holding `SN, UID, title, registeredAddress, businessCategory`;
 * ecdsa-with-SHA256 over secp256k1.
 */
import { Effect } from "effect"
import { CryptoError } from "../Errors.js"
import type { KeyRef } from "../Egs/Record.js"
import type { Interface as EnvInterface } from "../ZatcaEnv.js"
import { Signer } from "../Signer.js"
import {
  bitString,
  explicit,
  integer,
  octetString,
  oid,
  printableString,
  sequence,
  set,
  tlv,
  toBase64,
  utf8String
} from "./Der.js"
import { spki } from "./Keys.js"

/** Everything the CSR carries. */
export interface CsrInput {
  /** The target environment (or just its `certificateTemplate` string, e.g. `TSTZATCA-Code-Signing`). */
  readonly env: Pick<EnvInterface, "certificateTemplate"> | string
  /** Subject CN: a free-text solution/unit name (not the VAT number). */
  readonly commonName: string
  /** Taxpayer: `name` becomes the subject O, `vatNumber` the SAN UID. */
  readonly seller: { readonly name: string; readonly vatNumber: string }
  /** EGS identity, written as SAN `SN` = `1-<solution>|2-<model>|3-<serial>`. */
  readonly device: { readonly solution: string; readonly model: string; readonly serial: string }
  /** `name` becomes the subject OU, `industry` the SAN businessCategory. */
  readonly branch: { readonly name: string; readonly industry: string }
  /** Invoice kinds the EGS may issue; drives the SAN `title` flags. */
  readonly issues: ReadonlyArray<"standard" | "simplified">
  /** Short address, written as SAN registeredAddress. */
  readonly address: string
  /** The EGS key. */
  readonly key: KeyRef
}

const OID = {
  country: "2.5.4.6",
  organizationalUnit: "2.5.4.11",
  organization: "2.5.4.10",
  commonName: "2.5.4.3",
  surname: "2.5.4.4",
  title: "2.5.4.12",
  registeredAddress: "2.5.4.26",
  businessCategory: "2.5.4.15",
  uid: "0.9.2342.19200300.100.1.1",
  extensionRequest: "1.2.840.113549.1.9.14",
  certificateTemplate: "1.3.6.1.4.1.311.20.2",
  subjectAltName: "2.5.29.17",
  ecdsaWithSha256: "1.2.840.10045.4.3.2"
} as const

const attribute = (type: string, value: Uint8Array): Uint8Array => set(sequence(oid(type), value))

/** `title` flags: first digit standard, second simplified, then two reserved zeros. */
export const titleFlags = (issues: ReadonlyArray<"standard" | "simplified">): string =>
  `${issues.includes("standard") ? "1" : "0"}${issues.includes("simplified") ? "1" : "0"}00`

/**
 * Build the CSR and return what FATOORA expects in `csr`: the base64 of the
 * PEM text. The signature is made through the `Signer` service, so the key can
 * live in a KMS.
 */
export const make = (input: CsrInput): Effect.Effect<string, CryptoError, Signer> =>
  Effect.gen(function*() {
    const signer = yield* Signer
    const publicKey = yield* signer.publicKey(input.key)
    const template = typeof input.env === "string" ? input.env : input.env.certificateTemplate

    const subject = sequence(
      attribute(OID.country, printableString("SA")),
      attribute(OID.organizationalUnit, utf8String(input.branch.name)),
      attribute(OID.organization, utf8String(input.seller.name)),
      attribute(OID.commonName, utf8String(input.commonName))
    )
    const serial = `1-${input.device.solution}|2-${input.device.model}|3-${input.device.serial}`
    const directoryName = sequence(
      attribute(OID.surname, utf8String(serial)),
      attribute(OID.uid, utf8String(input.seller.vatNumber)),
      attribute(OID.title, utf8String(titleFlags(input.issues))),
      attribute(OID.registeredAddress, utf8String(input.address)),
      attribute(OID.businessCategory, utf8String(input.branch.industry))
    )
    const extensions = sequence(
      sequence(oid(OID.certificateTemplate), octetString(utf8String(template))),
      // GeneralNames { [4] directoryName }
      sequence(oid(OID.subjectAltName), octetString(sequence(explicit(4, directoryName))))
    )
    const requestInfo = sequence(
      integer(0n),
      subject,
      spki(publicKey),
      // [0] attributes: one extensionRequest attribute holding the extensions
      tlv(0xa0, sequence(oid(OID.extensionRequest), set(extensions)))
    )
    const signature = yield* signer.sign(input.key, requestInfo)
    const request = sequence(requestInfo, sequence(oid(OID.ecdsaWithSha256)), bitString(signature))

    const lines = toBase64(request).match(/.{1,64}/g) ?? []
    const pem = `-----BEGIN CERTIFICATE REQUEST-----\n${lines.join("\n")}\n-----END CERTIFICATE REQUEST-----\n`
    return toBase64(new TextEncoder().encode(pem))
  }).pipe(
    Effect.catchDefect((cause) =>
      Effect.fail(new CryptoError({ message: `Cannot build CSR: ${String(cause)}`, cause }))
    ),
    Effect.withSpan("Csr.make")
  )

