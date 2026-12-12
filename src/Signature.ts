/**
 * ZATCA XAdES signing and verification, byte-compatible with the official SDK
 * (R3.4.8):
 *
 * - The invoice hash is `Hash.invoice`.
 * - `ds:SignatureValue` is ECDSA (secp256k1, or P-256 for a P-256 key) over `SHA-256(raw hash bytes)` (not
 *   over the canonical `SignedInfo`), DER encoded, base64.
 * - The `SignedProperties` digest is `base64(hex(sha256(text)))`, where `text`
 *   is the dom4j-style serialization the SDK hashes: `xmlns:xades` on the
 *   element, `xmlns:ds` on every `ds:` element, empty elements self-closed,
 *   whitespace exactly as in the document.
 * - `ext:UBLExtensions` goes first in the invoice; the QR reference and
 *   `cac:Signature` go right before `cac:AccountingSupplierParty`. No
 *   whitespace is added, so the stripped document equals the input.
 */
import { sha256 } from "@noble/hashes/sha2.js"
import { DOMParser } from "@xmldom/xmldom"
import { Clock, DateTime, Effect } from "effect"
import type { Certificate } from "./Crypto/Certificate.js"
import * as CertificateModule from "./Crypto/Certificate.js"
import { fromBase64, toBase64, toHex } from "./Crypto/Der.js"
import { ecdsa } from "./Crypto/Keys.js"
import type { KeyRef } from "./Egs/Record.js"
import type { CryptoError, Issue } from "./Errors.js"
import { XmlError } from "./Errors.js"
import { NS, sha256Base64, stripSignatureParts } from "./Hash.js"
import * as Qr from "./Qr/index.js"
import { Signer } from "./Signer.js"
import { canonicalize, parse, serialize } from "./Xml/index.js"
import type { XmlDocument, XmlElement, XmlNode } from "./Xml/index.js"

const DS = "http://www.w3.org/2000/09/xmldsig#"
const XADES = "http://uri.etsi.org/01903/v1.3.2#"

/** Result of signing: the signed XML, the invoice hash (next invoice's PIH) and the QR (base64 TLV). */
export interface Signed {
  readonly xml: string
  readonly hash: string
  readonly qr: string
}

const escapeText = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** `ext:UBLExtensions` block, as the SDK writes it (whitespace included: it is part of the signed text). */
const ublExtensions = (v: {
  readonly hash: string
  readonly propertiesDigest: string
  readonly signature: string
  readonly certificate: string
  readonly signingTime: string
  readonly certificateDigest: string
  readonly issuer: string
  readonly serial: string
}): string =>
  `<ext:UBLExtensions>
    <ext:UBLExtension>
        <ext:ExtensionURI>urn:oasis:names:specification:ubl:dsig:enveloped:xades</ext:ExtensionURI>
        <ext:ExtensionContent>
            <sig:UBLDocumentSignatures xmlns:sig="urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2" xmlns:sac="urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2" xmlns:sbc="urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2">
                <sac:SignatureInformation>
                    <cbc:ID>urn:oasis:names:specification:ubl:signature:1</cbc:ID>
                    <sbc:ReferencedSignatureID>urn:oasis:names:specification:ubl:signature:Invoice</sbc:ReferencedSignatureID>
                    <ds:Signature xmlns:ds="${DS}" Id="signature">
                        <ds:SignedInfo>
                            <ds:CanonicalizationMethod Algorithm="http://www.w3.org/2006/12/xml-c14n11"/>
                            <ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256"/>
                            <ds:Reference Id="invoiceSignedData" URI="">
                                <ds:Transforms>
                                    <ds:Transform Algorithm="http://www.w3.org/TR/1999/REC-xpath-19991116">
                                        <ds:XPath>not(//ancestor-or-self::ext:UBLExtensions)</ds:XPath>
                                    </ds:Transform>
                                    <ds:Transform Algorithm="http://www.w3.org/TR/1999/REC-xpath-19991116">
                                        <ds:XPath>not(//ancestor-or-self::cac:Signature)</ds:XPath>
                                    </ds:Transform>
                                    <ds:Transform Algorithm="http://www.w3.org/TR/1999/REC-xpath-19991116">
                                        <ds:XPath>not(//ancestor-or-self::cac:AdditionalDocumentReference[cbc:ID='QR'])</ds:XPath>
                                    </ds:Transform>
                                    <ds:Transform Algorithm="http://www.w3.org/2006/12/xml-c14n11"/>
                                </ds:Transforms>
                                <ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>
                                <ds:DigestValue>${v.hash}</ds:DigestValue>
                            </ds:Reference>
                            <ds:Reference Type="http://www.w3.org/2000/09/xmldsig#SignatureProperties" URI="#xadesSignedProperties">
                                <ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>
                                <ds:DigestValue>${v.propertiesDigest}</ds:DigestValue>
                            </ds:Reference>
                        </ds:SignedInfo>
                        <ds:SignatureValue>${v.signature}</ds:SignatureValue>
                        <ds:KeyInfo>
                            <ds:X509Data>
                                <ds:X509Certificate>${v.certificate}</ds:X509Certificate>
                            </ds:X509Data>
                        </ds:KeyInfo>
                        <ds:Object>
                            <xades:QualifyingProperties xmlns:xades="${XADES}" Target="signature">
                                <xades:SignedProperties Id="xadesSignedProperties">
                                    <xades:SignedSignatureProperties>
                                        <xades:SigningTime>${v.signingTime}</xades:SigningTime>
                                        <xades:SigningCertificate>
                                            <xades:Cert>
                                                <xades:CertDigest>
                                                    <ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>
                                                    <ds:DigestValue>${v.certificateDigest}</ds:DigestValue>
                                                </xades:CertDigest>
                                                <xades:IssuerSerial>
                                                    <ds:X509IssuerName>${escapeText(v.issuer)}</ds:X509IssuerName>
                                                    <ds:X509SerialNumber>${v.serial}</ds:X509SerialNumber>
                                                </xades:IssuerSerial>
                                            </xades:Cert>
                                        </xades:SigningCertificate>
                                    </xades:SignedSignatureProperties>
                                </xades:SignedProperties>
                            </xades:QualifyingProperties>
                        </ds:Object>
                    </ds:Signature>
                </sac:SignatureInformation>
            </sig:UBLDocumentSignatures>
        </ext:ExtensionContent>
    </ext:UBLExtension>
</ext:UBLExtensions>`

const qrReference = (qr: string): string =>
  `<cac:AdditionalDocumentReference>
        <cbc:ID>QR</cbc:ID>
        <cac:Attachment>
            <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${qr}</cbc:EmbeddedDocumentBinaryObject>
        </cac:Attachment>
</cac:AdditionalDocumentReference>`

const signatureReference = `<cac:Signature>
      <cbc:ID>urn:oasis:names:specification:ubl:signature:Invoice</cbc:ID>
      <cbc:SignatureMethod>urn:oasis:names:specification:ubl:dsig:enveloped:xades</cbc:SignatureMethod>
</cac:Signature>`

const escapeAttr = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/**
 * Serialize an element the way dom4j's `asXML()` does, which is what the SDK
 * hashes for the `SignedProperties` digest: each element declares its own
 * namespace unless an ancestor *within this subtree* already did.
 */
export const signedPropertiesText = (apex: XmlElement): string => {
  const out: Array<string> = []
  const walk = (node: XmlNode, scope: ReadonlyMap<string, string>): void => {
    if (node.nodeType === 3 || node.nodeType === 4) {
      out.push(escapeText(node.nodeValue ?? ""))
      return
    }
    if (node.nodeType !== 1) return
    const el = node as XmlElement
    const prefix = el.prefix ?? ""
    const next = new Map(scope)
    const decls: Array<string> = []
    const declare = (p: string, uri: string): void => {
      if (next.get(p) === uri) return
      next.set(p, uri)
      decls.push(` xmlns${p === "" ? "" : `:${p}`}="${escapeAttr(uri)}"`)
    }
    if (el.namespaceURI !== null && el.namespaceURI !== "") declare(prefix, el.namespaceURI)
    const attrs: Array<string> = []
    for (let i = 0; i < el.attributes.length; i++) {
      const a = el.attributes.item(i)!
      if (a.name === "xmlns") declare("", a.value)
      else if (a.name.startsWith("xmlns:")) declare(a.name.slice(6), a.value)
      else attrs.push(` ${a.name}="${escapeAttr(a.value)}"`)
    }
    out.push("<", el.tagName, ...decls, ...attrs)
    if (el.firstChild === null) {
      out.push("/>")
      return
    }
    out.push(">")
    for (let c: XmlNode | null = el.firstChild; c !== null; c = c.nextSibling) walk(c, next)
    out.push("</", el.tagName, ">")
  }
  walk(apex, new Map())
  return out.join("")
}

/** `base64(hex(sha256(text)))`, the digest form ZATCA uses for SignedProperties and the certificate. */
const hexDigestBase64 = (text: string): string =>
  toBase64(new TextEncoder().encode(toHex(sha256(new TextEncoder().encode(text)))))

const firstByNs = (doc: XmlDocument | XmlElement, ns: string, local: string): XmlElement | undefined =>
  doc.getElementsByTagNameNS(ns, local).item(0) ?? undefined

const textOf = (el: XmlElement | undefined): string | undefined => el?.textContent?.trim()

const formatSigningTime = (millis: number): string => DateTime.formatIso(DateTime.makeUnsafe(millis)).slice(0, 19)

/** Parse an XML fragment (with the invoice namespaces in scope) and import its top-level nodes into `doc`. */
const importFragment = (doc: XmlDocument, xml: string): Array<XmlNode> => {
  const wrapper = `<w xmlns:ext="${NS.ext}" xmlns:cac="${NS.cac}" xmlns:cbc="${NS.cbc}">${xml}</w>`
  const problems: Array<string> = []
  const parsed = new DOMParser({ onError: (level, message) => problems.push(`${level}: ${message}`) }).parseFromString(
    wrapper,
    "application/xml"
  )
  if (problems.length > 0) throw new Error(`internal signature template is not well-formed XML: ${problems.join("; ")}`)
  const nodes: Array<XmlNode> = []
  for (let c = parsed.documentElement!.firstChild; c !== null; c = c.nextSibling) nodes.push(doc.importNode(c, true))
  return nodes
}

const childElement = (parent: XmlElement, ns: string, local: string): XmlElement | undefined => {
  for (let c = parent.firstChild; c !== null; c = c.nextSibling) {
    if (c.nodeType === 1 && (c as XmlElement).namespaceURI === ns && (c as XmlElement).localName === local) return c as XmlElement
  }
  return undefined
}

/**
 * Sign an invoice: insert the XAdES `ext:UBLExtensions`, `cac:Signature` and
 * the QR reference, exactly as the SDK's `fatoora -sign` does. Existing
 * signature parts in `xml` are replaced. The ICV and PIH references must already
 * be in the XML. `signingTime` (`YYYY-MM-DDThh:mm:ss`) defaults to the current UTC time.
 *
 * Standard invoices get QR tags 1-8, simplified invoices tags 1-9.
 */
export const sign = (input: {
  readonly xml: string
  readonly certificate: Certificate
  readonly key: KeyRef
  readonly signingTime?: string
}): Effect.Effect<Signed, XmlError | CryptoError, Signer> =>
  Effect.gen(function*() {
    const signer = yield* Signer
    const doc = yield* parse(input.xml)
    stripSignatureParts(doc)
    const root = doc.documentElement as XmlElement
    const hash = sha256Base64(canonicalize(doc))
    const signatureBytes = yield* signer.sign(input.key, fromBase64(hash))
    const signature = toBase64(signatureBytes)
    const signingTime = input.signingTime ?? formatSigningTime(yield* Clock.currentTimeMillis)
    const cert = input.certificate

    // The SDK declares xmlns:ext on the root when the input lacks it.
    if (root.lookupNamespaceURI("ext") === null) root.setAttribute("xmlns:ext", NS.ext)

    const supplier = childElement(root, NS.cac, "AccountingSupplierParty")
    if (supplier === undefined) {
      return yield* new XmlError({ message: "The invoice has no cac:AccountingSupplierParty to place the QR and signature before" })
    }

    const fields = Qr.invoiceFields(doc)
    const simplified = Qr.isSimplified(doc)
    const qr = Qr.encode({
      ...fields,
      hash,
      signature,
      publicKey: cert.publicKeyDer,
      ...(simplified ? { certificateSignature: cert.signature } : {})
    })

    const values = {
      hash,
      propertiesDigest: "",
      signature,
      certificate: cert.base64,
      signingTime,
      certificateDigest: cert.digest,
      issuer: cert.issuer,
      serial: cert.serialNumber
    }
    const extNodes = importFragment(doc, ublExtensions(values))
    const propertiesApex = (() => {
      const holder = extNodes.find((n) => n.nodeType === 1) as XmlElement
      return firstByNs(holder, XADES, "SignedProperties")!
    })()
    const propertiesDigest = hexDigestBase64(signedPropertiesText(propertiesApex))
    const refs = (extNodes.find((n) => n.nodeType === 1) as XmlElement).getElementsByTagNameNS(DS, "Reference")
    firstByNs(refs.item(1)!, DS, "DigestValue")!.textContent = propertiesDigest

    root.insertBefore(extNodes[0]!, root.firstChild)
    for (const n of importFragment(doc, qrReference(qr) + signatureReference)) root.insertBefore(n, supplier)

    return { xml: serialize(doc), hash, qr } satisfies Signed
  }).pipe(
    Effect.withSpan("Signature.sign")
  )

const issue = (code: string, message: string, fix?: string): Issue => ({
  code,
  category: "SIGNATURE",
  severity: "error",
  message,
  ...(fix === undefined ? {} : { fix })
})

/**
 * Verify the signature block of a signed invoice and return every problem, with the
 * SDK's issue codes (`SignatureValidator`): `invoiceSignedDataDigestValue` (digest vs
 * recomputed hash), `xadesSignedPropertiesDigestValue`, `signatureValue` (the ECDSA
 * signature over the recomputed hash with the embedded certificate), `certificate`
 * (unreadable), `signingCertificateDigestValue`, `X509IssuerName` and `X509SerialNumber`.
 * Structural problems (`SIGNATURE-MISSING`, `SIGNATURE-INCOMPLETE`,
 * `SIGNATURE-PROPERTIES-MISSING`) have no SDK code: the SDK fails with an exception there.
 * An empty list means the signature is valid.
 */
export const verify = (xml: string): Effect.Effect<ReadonlyArray<Issue>, XmlError> =>
  Effect.gen(function*() {
    const doc = yield* parse(xml)
    const issues: Array<Issue> = []
    const signatureEl = firstByNs(doc, DS, "Signature")
    if (signatureEl === undefined) {
      return [issue("SIGNATURE-MISSING", "The invoice has no ds:Signature", "Sign the invoice with Signature.sign")]
    }

    const references = signatureEl.getElementsByTagNameNS(DS, "Reference")
    const claimedHash = textOf(firstByNs(references.item(0)!, DS, "DigestValue"))
    const claimedProps = textOf(firstByNs(references.item(1)!, DS, "DigestValue"))
    const signatureValue = textOf(firstByNs(signatureEl, DS, "SignatureValue"))
    const certText = textOf(firstByNs(signatureEl, DS, "X509Certificate"))
    if (claimedHash === undefined || claimedProps === undefined || signatureValue === undefined || certText === undefined) {
      return [issue("SIGNATURE-INCOMPLETE", "The ds:Signature block is missing a digest, the signature value or the certificate")]
    }

    // 1. Invoice digest.
    const copy = yield* parse(xml)
    const actualHash = sha256Base64(canonicalize(stripSignatureParts(copy)))
    if (actualHash !== claimedHash) {
      issues.push(issue("invoiceSignedDataDigestValue", `The invoice digest is ${claimedHash} but the invoice hashes to ${actualHash}`, "The invoice changed after signing; sign it again"))
    }

    // 2. SignedProperties digest.
    const properties = firstByNs(signatureEl, XADES, "SignedProperties")
    if (properties === undefined) {
      issues.push(issue("SIGNATURE-PROPERTIES-MISSING", "The signature has no xades:SignedProperties"))
    } else if (hexDigestBase64(signedPropertiesText(properties)) !== claimedProps) {
      issues.push(issue("xadesSignedPropertiesDigestValue", "The SignedProperties digest does not match the signed properties"))
    }

    // 3. ECDSA signature over SHA-256(invoice hash bytes), with the embedded certificate. Like the
    // SDK it is checked against the recomputed hash, so a tampered digest is reported once, as a digest error.
    const parsed = yield* Effect.result(CertificateModule.parse(certText))
    if (parsed._tag === "Failure") {
      issues.push(issue("certificate", parsed.failure.message))
      return issues
    }
    const cert = parsed.success
    const valid = (() => {
      try {
        return ecdsa(cert.curve).verify(fromBase64(signatureValue), fromBase64(actualHash), cert.publicKey, {
          format: "der",
          prehash: true,
          lowS: false
        })
      } catch {
        return false
      }
    })()
    if (!valid) {
      issues.push(issue("signatureValue", "The ECDSA signature does not verify with the embedded certificate's public key"))
    }

    // 4. Certificate digest, issuer and serial claimed in SignedProperties.
    if (properties !== undefined) {
      const certDigest = firstByNs(properties, XADES, "CertDigest")
      const claimedCertDigest = certDigest === undefined ? undefined : textOf(firstByNs(certDigest, DS, "DigestValue"))
      if (claimedCertDigest !== cert.digest) {
        issues.push(issue("signingCertificateDigestValue", "xades:CertDigest does not match the embedded certificate"))
      }
      const claimedIssuer = textOf(firstByNs(properties, DS, "X509IssuerName"))
      if (claimedIssuer !== cert.issuer) {
        issues.push(issue("X509IssuerName", `X509IssuerName is "${claimedIssuer ?? ""}" but the certificate issuer is "${cert.issuer}"`))
      }
      const claimedSerial = textOf(firstByNs(properties, DS, "X509SerialNumber"))
      if (claimedSerial !== cert.serialNumber) {
        issues.push(issue("X509SerialNumber", `X509SerialNumber is "${claimedSerial ?? ""}" but the certificate serial is "${cert.serialNumber}"`))
      }
    }
    return issues
  }).pipe(Effect.withSpan("Signature.verify"))
