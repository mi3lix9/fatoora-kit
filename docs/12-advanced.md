# Advanced

```ts
import { Effect } from "effect"
import { Hash, Qr, Signature, Xml } from "fatoora-kit/advanced"

declare const signedXml: string

export const inspect = Effect.gen(function* () {
  const hash = yield* Hash.invoice(signedXml) // base64 SHA-256 of the canonical invoice: the next PIH
  const issues = yield* Signature.verify(signedXml) // [] when digests, signature and certificate agree
  const tags = yield* Qr.fromSignedXml(signedXml)
  const doc = yield* Xml.parse(signedXml)
  return { hash, issues, seller: tags.sellerName, root: doc.documentElement?.localName }
})
```

`fatoora-kit/advanced` holds the pure building blocks under `Egs`. Use them to inspect, verify or build invoices yourself. The high-level API calls them for you, so you rarely need them.

| Module | What |
|---|---|
| [`Xml`](#xml) | Parse, serialize, canonicalize |
| [`Hash`](#hash) | Invoice hash (PIH) |
| [`Signature`](#signature) | XAdES signing and verifying |
| [`Qr`](#qr) | TLV QR encode, decode, verify, SVG, PNG |
| [`Csr`](#csr) | Certificate signing request |
| [`Keys`](#keys) | EC keys (secp256k1 or P-256) and PEM |
| [`Certificate`](#certificate) | Parse a certificate |
| [`Checks`](#checks) | The QR, SIGNATURE and PIH validation stages |
| [`PreSubmit`](#presubmit) | Validate any invoice XML |
| [`Validation`](#validation) | XSD, EN 16931 and KSA validation |

PDF has its own entry: `fatoora-kit/pdf` ([Exports](07-exports.md#-pdfa-3b)).

## Xml

| Function | Returns |
|---|---|
| `Xml.parse(text)` | `Effect<XmlDocument, XmlError>` |
| `Xml.serialize(node)` | `string` |
| `Xml.canonicalize(node)` | `string`: canonical XML as used for hashing |

## Hash

```ts
import { Effect } from "effect"
import { Hash } from "fatoora-kit/advanced"

declare const xml: string

export const hash = Effect.gen(function* () {
  const canonical = yield* Hash.canonicalInvoice(xml) // C14N 1.1 text, with the signature parts removed
  return { canonical, hash: yield* Hash.invoice(xml), sha: Hash.sha256Base64("0") }
})
```

| Function | Does |
|---|---|
| `Hash.invoice(xml)` | The invoice hash: canonicalize without `UBLExtensions`, `cac:Signature` and the QR reference, SHA-256, base64 |
| `Hash.canonicalInvoice(xml)` | The canonical text that gets hashed |
| `Hash.sha256Base64(text)` | Base64 SHA-256 of UTF-8 text |
| `Hash.stripSignatureParts(doc)` | Removes those three nodes from a parsed document |
| `Hash.NS` | Namespace URIs (`cac`, `cbc`, `ext`, ...) |

## Signature

```ts
import { Effect } from "effect"
import { Signature } from "fatoora-kit/advanced"
import type { Certificate } from "fatoora-kit/advanced"
import type { Egs } from "fatoora-kit"

declare const unsignedXmlWithChain: string // from Invoice.toXml(info) with icv and pih set
declare const certificate: Certificate.Certificate
declare const key: Egs.Record["key"]

export const sign = Effect.gen(function* () {
  const result = yield* Signature.sign({ xml: unsignedXmlWithChain, certificate, key })
  return result // { xml, hash, qr }
})
```

| Function | Does |
|---|---|
| `Signature.sign({ xml, certificate, key, signingTime? })` | Signs with the `Signer` service. The XML must already hold the ICV and PIH references. Returns `{ xml, hash, qr }`. Standard invoices get QR tags 1 to 8, simplified tags 1 to 9 |
| `Signature.verify(xml)` | `Effect<Issue[], XmlError>`: digests, ECDSA value, certificate claims |

`Signature.sign` needs `Signer` in the environment. `egs.sign` does this plus the chain bookkeeping.

## Qr

See [Exports](07-exports.md#-qr): `Qr.encode`, `Qr.decode`, `Qr.fromSignedXml`, `Qr.verify`, `Qr.embeddedQr`, `Qr.svg`, `Qr.png`, and the `Qr.Tags` type.

## Csr

```ts
import { Effect } from "effect"
import { Csr, Keys } from "fatoora-kit/advanced"

export const csr = Effect.gen(function* () {
  return yield* Csr.make({
    env: "TSTZATCA-Code-Signing", // the certificate template of the environment
    commonName: "Acme POS-0001-399999999900003",
    seller: { name: "Maximum Speed Tech Supply LTD", vatNumber: "399999999900003" },
    device: { solution: "Acme POS", model: "X1", serial: "0001" },
    branch: { name: "Riyadh Main", industry: "Retail" },
    issues: ["simplified"],
    address: "2322 Prince Sultan, Al-Murabba, Riyadh 23333",
    key: Keys.localRef(Keys.generate().privateKey)
  }) // the base64 of the PEM, as FATOORA expects it. Needs a Signer
})
```

| Function | Does |
|---|---|
| `Csr.make(input)` | `Effect<string, CryptoError, Signer>`: the CSR |
| `Csr.titleFlags(issues)` | `"1000"`, `"0100"` or `"1100"` |

## Keys

| Function | Does |
|---|---|
| `Keys.generate()` | `{ privateKey, publicKey }`: a fresh secp256k1 pair |
| `Keys.publicKey(privateKey, curve?)` | 65-byte uncompressed point; `curve` is `"secp256k1"` (default) or `"p256"` |
| `Keys.spki(point, curve?)` | DER `SubjectPublicKeyInfo` |
| `Keys.toSec1Pem(privateKey, curve?)` | PEM text |
| `Keys.parseKey(pem)` | `Effect<{ privateKey, curve }, CryptoError>`: the 32-byte scalar and its curve (SEC1 or PKCS#8; secp256k1 or P-256) |
| `Keys.parsePem(pem)` | `parseKey`, scalar only |
| `Keys.keyOf(keyRef)` / `Keys.scalarOf(keyRef)` | `{ privateKey, curve }` / the scalar of a `Local` key |
| `Keys.localRef(privateKey, curve?)` | A `Local` `KeyRef` |

Signing (`Device.sign`, `egs.sign`, `Signer.layerLocal`) and signature checks follow the curve of the key and the certificate (`Certificate.curve`). A P-256 key and certificate are what some production EGSs already hold; new keys and CSRs stay secp256k1, ZATCA's default.

## Certificate

```ts
import { Effect } from "effect"
import { Certificate } from "fatoora-kit/advanced"

declare const binarySecurityToken: string // as ZATCA returned it

export const parsed = Effect.gen(function* () {
  const cert = yield* Certificate.parse(binarySecurityToken)
  return [cert.serialNumber, cert.subject, cert.notBefore, cert.notAfter]
})
```

`Certificate.parse(input)` returns `Certificate`: `der`, `base64`, `serialNumber` (decimal), `issuer`, `subject`, `publicKey`, `publicKeyDer`, `signature`, `notBefore`, `notAfter` (ISO), `digest`.

## Checks

The stages `egs.check` adds to the XML rules. Each is a `Stage` with a `name` and `run(doc, xml)`.

| Export | Does |
|---|---|
| `Checks.qrStage`, `Checks.signatureStage` | QR and SIGNATURE |
| `Checks.pihStage(expected?)` | PIH, from `{ previousHash?, head?, hash? }` |
| `Checks.carriedStage(signed)` | `signed.hash` and `signed.qr` against the XML |
| `Checks.qrIssues(doc, xml)`, `Checks.signatureIssues(xml)`, `Checks.pihIssues(doc, expected?)` | The issues without a stage wrapper |

## PreSubmit

`PreSubmit.validate(xml, { extraStages?, previousHash? })`, `PreSubmit.reportOf(issues)` and `PreSubmit.defaultStages`. See [Validation](06-validation.md#-validate-any-xml-without-an-egs).

## Validation

`Validation.validate(xml, { stages?, extraStages? })` and `Validation.validateSync` (after `await Validation.load()`). Stages `XSD`, `EN`, `KSA` are built in. See [Validation](06-validation.md#-custom-stages).

## 🧱 Build a signed invoice by hand

The same steps `egs.sign` runs:

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"
import type { Egs } from "fatoora-kit"
import { Signature } from "fatoora-kit/advanced"
import type { Certificate } from "fatoora-kit/advanced"

declare const info: Invoice.Info
declare const certificate: Certificate.Certificate
declare const key: Egs.Record["key"]
declare const head: Egs.ChainHead

export const byHand = Effect.gen(function* () {
  const chained = new Invoice.Info({ ...info, icv: head.icv + 1, pih: head.hash })
  const result = yield* Signature.sign({ xml: Invoice.toXml(chained), certificate, key })
  return new Invoice.Signed({ invoice: chained, xml: result.xml, hash: result.hash, qr: result.qr, egsId: "my-egs" })
})
```

Doing this yourself skips the store's lock. Two processes can then issue the same ICV. Prefer `egs.sign`.

Next: [Errors](11-errors.md), [Storage](08-storage.md), back to the [index](README.md)
