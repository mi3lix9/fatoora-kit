# Internals, ZATCA changelog, tooling, unconfirmed facts

Sources: `.agents/skills/zatca-fatoora/references/xml-standard/{signing.md,qr-code.md,invoice-structure.md}`, `.agents/skills/zatca-fatoora/references/operations/{changelog.md,announcements/digest-*.md}`, `internal/zatca/official/pdf/Security-Features-Implementation-Standards-v1.2-2023-05-19.txt`, `internal/zatca/official/sdk/README-java-sdk.md`, `internal/zatca/official/README.md`, `docs/advanced.md`, `docs/exports.md`. Public: Security Features standard https://zatca.gov.sa/ar/E-Invoicing/SystemsDevelopers/Documents/20230519_ZATCA_Electronic_Invoice_Security_Features_Implementation_Standards_vF.pdf , SDK https://sandbox.zatca.gov.sa/downloadSDK , validator https://sandbox.zatca.gov.sa/TestXML , forum announcements https://zatca1.discourse.group/c/announcements .

You normally never touch these details: `egs.sign`, `egs.onboard` and `Invoice.*` do them. Read this to understand failures, review the kit, or work with the low-level `fatoora-kit/advanced` API.

## Contents

- [Pitfalls and who handles them](#pitfalls-and-who-handles-them)
- [Invoice hash and PIH](#invoice-hash-and-pih)
- [XAdES signature](#xades-signature)
- [Curve and keys](#curve-and-keys)
- [CSR](#csr)
- [QR TLV](#qr-tlv)
- [Invoice file naming and structure](#invoice-file-naming-and-structure)
- [Announcements timeline](#announcements-timeline)
- [Official tooling](#official-tooling)
- [Unconfirmed facts](#unconfirmed-facts)

## Pitfalls and who handles them

The mandatory pitfall list of the `zatca-fatoora` skill, adapted for package users:

| # | Pitfall | fatoora-kit | You still must |
|---|---|---|---|
| 1 | Curve is **secp256k1**, not NIST P-256 (the PDF's "P-256" means 256-bit; ZATCA's CA rejects P-256 CSRs) | generates secp256k1 keys and CSRs | create KMS/HSM keys as secp256k1 |
| 2 | **C14N 1.1** and remove exactly three nodes before hashing: `ext:UBLExtensions`, `cac:Signature`, the `AdditionalDocumentReference` with `cbc:ID="QR"`; keep ICV and PIH | `Hash.invoice`, `egs.sign` | never re-serialize signed XML |
| 3 | QR tags 6 and 7 are **copies** of `ds:DigestValue` and `ds:SignatureValue`, not new computations | builds and verifies | never rebuild a QR |
| 4 | Simplified QR tags 1 to 9, standard 1 to 6 (ZATCA's SDK and the kit sign standard with tags 1 to 8; display the cleared QR) | yes | show `clearedQr` for standard |
| 5 | Dates ISO Gregorian `YYYY-MM-DD` (BR-KSA-F-01, 2025-06-22); QR tag 3 UTC `Z` | yes | do not feed Hijri dates |
| 6 | Host is `gw-fatoora.zatca.gov.sa` (old host dead since 2025-09-14); `Accept-Version: V2` | yes | do not hardcode the old host |
| 7 | 208 (clearance) / 409 (reporting) are **success** | `ALREADY_SUBMITTED` | do not retry-loop |
| 8 | CSR template per environment: `TSTZATCA-Code-Signing` (sandbox), `PREZATCA-Code-Signing` (simulation), `ZATCA-Code-Signing` (production) | from `ZatcaEnv` | match env everywhere |
| 9 | Seller and buyer VAT numbers: 15 digits, first and last `3` | input validation | supply the real numbers |

## Invoice hash and PIH

1. Take the unsigned invoice XML (QR and signature not yet populated).
2. Remove `ext:UBLExtensions`, `cac:Signature`, and the `cac:AdditionalDocumentReference` whose `cbc:ID` is `QR`. Keep the ICV and PIH references.
3. Canonicalize with Canonical XML 1.1 (`http://www.w3.org/2006/12/xml-c14n11`, no comments).
4. SHA-256, then base64 (44 characters). This is the `ds:DigestValue` of reference 1 **and** QR tag 6.
5. PIH of a document = this hash of the previous document of the EGS. The first document uses the hash of the string `"0"` (`Hash.sha256Base64("0")`; the SDK samples show it as the 88-character base64 of the hex digest, the raw 44-character form has also been accepted. The kit's `INITIAL_PIH` is the one to use).

`fatoora-kit/advanced`: `Hash.invoice(xml)`, `Hash.canonicalInvoice(xml)`, `Hash.stripSignatureParts(doc)`, `Hash.sha256Base64(text)`.

## XAdES signature

XAdES B-B enveloped (ETSI EN 319 132-1) in `ext:UBLExtensions/.../ds:Signature`.

- `SignedInfo`: canonicalization C14N 1.1; signature method `http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256`.
- Reference 1 (`invoiceSignedData`, `URI=""`): XPath transforms removing the three nodes, then C14N 1.1; digest SHA-256 = invoice hash.
- Reference 2: the `xades:SignedProperties` (`#xadesSignedProperties`); digest of its canonical form. (Type value: the spec example uses the `xmldsig#SignatureProperties` form, some SDKs use ETSI `01903#SignedProperties`.)
- `SignatureValue`: base64 DER ECDSA over canonical `SignedInfo`.
- `KeyInfo/X509Data/X509Certificate`: the production certificate.
- `SignedProperties`: signing time, signing-certificate digest (`base64(hex(sha256(base64 certificate string)))` on the path ZATCA accepts), issuer name and serial number.
- Only simplified invoices and their notes **must** carry it (BR-KSA-60); the kit signs both kinds.

`Signature.sign({ xml, certificate, key })`, `Signature.verify(xml)` in `fatoora-kit/advanced`. Typical failures: `invoiceSignedDataDigestValue`, `signatureValue`, `xadesSignedPropertiesDigestValue`, `signingCertificateDigestValue` (see [07](07-troubleshooting.md#chain-hash-signature-qr)).

## Curve and keys

| Item | Value |
|---|---|
| Algorithm | ECDSA on **secp256k1** (OID `1.3.132.0.10`) |
| Hash | SHA-256 |
| Certificate signature | SHA256 with ECDSA |
| `ds:SignatureValue` | DER, base64 |
| QR tag 8 | DER `SubjectPublicKeyInfo` of the public key |
| Certificate `NotAfter` | up to 60 months after issue (Security Features standard) |
| CSID sizes | the certificate (`binarySecurityToken`) is base64 text; the secret is a string; both go into HTTP Basic auth |

`Keys.generate()`, `Keys.publicKey`, `Keys.spki`, `Keys.toSec1Pem`, `Keys.parsePem`, `Certificate.parse(binarySecurityToken)` in `fatoora-kit/advanced`.

## CSR

PKCS#10, EC secp256k1, SHA-256, proof of possession by the private key. Built by `egs.onboard` from the EGS record; `Csr.make` and `Csr.titleFlags` expose it.

| Part | Value |
|---|---|
| Template (extension OID `1.3.6.1.4.1.311.20.2`) | `TSTZATCA-Code-Signing` / `PREZATCA-Code-Signing` / `ZATCA-Code-Signing` per environment |
| Subject | `C=SA`; `OU` (branch; for a VAT group the 10-digit TIN); `O` taxpayer name; `CN` free text (the simulation portal template sets `CN=PREZATCA-Code-Signing`) |
| subjectAltName `dirName` | `SN` = `1-<solution>\|2-<model>\|3-<serial>`; `UID` = VAT number (15 digits, `3…3`); `title` = `1000` standard only / `0100` simplified only / `1100` both; `registeredAddress`; `businessCategory` |
| Key usage | digitalSignature, nonRepudiation, keyEncipherment; `CA:FALSE` |
| Limits | each CSR text field up to 64 characters since Nov 2025 (forum 9188, 960) |
| Sent as | base64 of the PEM in `{ "csr": "..." }` |

The title flag drives which sample invoices the compliance checks need (3 or 6) and what the resulting certificate may sign.

## QR TLV

Base64 of concatenated TLV triplets: tag (1 byte), length (1 byte; BER long form `0x81 LL` / `0x82 HH LL` when the value is 128 bytes or longer, which applies to tags 7 to 9 of every simplified invoice: this convention is the SDKs', ZATCA's guide says only "one byte": the kit matches ZATCA's validators), value (UTF-8; raw bytes for tags 8 and 9).

| Tag | Value | Simplified | Standard |
|---|---|---|---|
| 1 | seller name | yes | yes |
| 2 | VAT number | yes | yes |
| 3 | timestamp UTC `YYYY-MM-DDThh:mm:ssZ` | yes | yes |
| 4 | total with VAT (2 decimals) | yes | yes |
| 5 | VAT total (2 decimals) | yes | yes |
| 6 | invoice hash | yes | yes |
| 7 | ECDSA signature value | yes | no |
| 8 | public key | yes | no |
| 9 | ZATCA CA signature over the stamp key | yes | no |

`Qr.decode(base64)`, `Qr.fromSignedXml(xml)`, `Qr.verify(qr, xml)`, `Qr.png`, `Qr.svg`, `Qr.encode` (advanced). Phase 1 size cap about 500 characters; Phase 2 about 700 per the Security Features document.

## Invoice file naming and structure

- Archive file name pattern: `{SellerVAT}_{YYYYMMDD}T{HHMMSS}_{InvoiceNumber}.xml` (dashes stripped from the date, colons from the time, other characters in the number replaced by dashes). The Resolution asks for archive exports as files with such names (Annex 1).
- UBL 2.1 root `Invoice`; namespaces `cbc`, `cac`, `ext`; type code `388` / `381` / `383` / `386` and a 7-character name `NNPNESB` (subtype, third party, nominal, export, summary, self-billed).
- `ProfileID` is always `reporting:1.0`.
- Chain references: `AdditionalDocumentReference` with `ICV`, `PIH`, `QR`; `cac:Signature` referencing `urn:oasis:names:specification:ubl:signature:1`.

## Announcements timeline

From the developer forum's Announcements category and the official SDK notes (`.agents/skills/zatca-fatoora/references/operations/`). Dates are as announced.

| Date | Event | Impact |
|---|---|---|
| 2021-12-04 | Phase 1 (generation) enforceable | QR tags 1 to 5, storage |
| 2023-01-01 | Phase 2 (integration) waves begin | notice at least 6 months before each wave |
| 2023-08-02 | SDK 3.2.3 | BR-KSA-75 (VAT breakdown), BR-KSA-06 (7-digit type name) |
| 2023-08-28 | SDK 3.2.4 | BR-KSA-56 (notes need original) |
| 2023-10-15 | SDK 3.2.6 | BR-KSA-F-04, BR-KSA-70 (issue time), QR timestamp aligned |
| 2023-12-29 | SDK 3.2.8, 3.2.9 | BR-KSA-84: VAT rate limited to 5% and 15%; optional buyer contacts |
| 2024-01-15 | SDK 3.3.0 | BR-KSA-29, 27; BR-KSA-F-01 Gregorian dates introduced in the SDK |
| 2024-02-05 | SDK 3.3.1 | PCSID unification as default: invoices signed before must be re-signed; BR-S-08 |
| 2024-04-17 | SDK 3.3.3 | BR-KSA-86 (multiple emails `;`), exchange-rate fields |
| 2024-12-08 | Notice: legacy host `gw-apic-gov.gazt.gov.sa` to be decommissioned | move to `gw-fatoora.zatca.gov.sa` |
| 2024-12-11 | SDK 4.0.0 beta | JDK 11 to 21, no business-logic change |
| 2024-12-16 | Duplicate handling announced (409 for reporting, 208 for clearance) | planned Q1 2025 |
| 2025-01 | Simulation upgraded to latest Java microservices; production about two weeks later | test your solution |
| 2025-06-02 | SSL certificate handling guidance | do not pin certificates |
| 2025-06-22 | **BR-KSA-F-01** enforced | Gregorian ISO dates only |
| 2025-08-06 | 208/409 duplicate responses live in production | treat as success |
| 2025-08-26 | SDK 3.4.4: BT-46/BT-29 format validation | BR-KSA-F-07 to F-11 warnings |
| 2025-09-14 | Old host decommissioned | only `gw-fatoora.zatca.gov.sa` |
| 2025-11 | CSR field length limits (64 characters) observed in onboarding | shorten CSR fields (forum 9188) |
| 2026-01 | Slow simplified reporting responses, resolved by ZATCA (forum 9462) | use timeouts and an outbox |

The archive in `internal/zatca/forum/` was scraped 2026-12-08; check the forum and zatca.gov.sa for anything newer.

## Official tooling

| Tool | Use | Where |
|---|---|---|
| Compliance and Enablement Toolbox SDK (Java; `fatoora` CLI: sign, validate, qr, hash, csr; schematrons, XSDs, samples) | oracle for local validation and sample invoices; ZATCA's page says SDK success is not ZATCA approval | https://sandbox.zatca.gov.sa/downloadSDK (the zatca.gov.sa page links a SharePoint download that required a Microsoft login when we tried; releases R3.4.x need **Java 11**; Java 16+ cannot verify secp256k1 signatures; SDK 4.0.0 beta uses JDK 21) |
| Web XML validator | quick check of an invoice | https://sandbox.zatca.gov.sa/TestXML |
| Developer Portal and Integration Sandbox | test APIs, Swagger | https://sandbox.zatca.gov.sa/ |
| Developer forum | real errors and staff answers | https://zatca1.discourse.group/ |
| Documents | XML Implementation Standard v1.2 (2023-05-19), Data Dictionary v1.2, Security Features v1.2, Detailed Technical Guideline, Fatoora Portal manual, Developer Portal manual | https://zatca.gov.sa/en/E-Invoicing/SystemsDevelopers/Pages/default.aspx |

The kit's own local checks (`egs.check`, `PreSubmit.validate`) are built from the same SDK schematron and match its issue codes, and are stricter (QR, signature and PIH also on standard invoices). Our mirror of SDK R3.4.8 in `internal/zatca/official/sdk/` is from third-party GitHub mirrors, not from ZATCA's download; treat it as unofficial.

## Unconfirmed facts

Everything below is **not confirmed by a ZATCA document in our archive**, or conflicts between sources. **Verify on zatca.gov.sa** before relying on it.

| Topic | State |
|---|---|
| Wave table (which taxpayers, which dates) | image on the roll-out page, not captured |
| Which person or role in the company may generate OTPs | manuals say "the taxpayer with ERAD credentials"; finer roles not documented |
| Whether solution providers can generate OTPs on behalf of customers; whether foreign providers need a Saudi VAT number | forum questions 8558, 8651 unanswered |
| Sandbox OTP `123345` | community-confirmed ("any value works"); not in ZATCA manuals |
| Whether simulation/production accept the sandbox OTP | no (forum 2337, 6974), but ZATCA has changed OTP validation before |
| Whether an OTP can onboard several devices | manuals: one OTP per EGS unit (you request N OTPs); not stated as a rule |
| Renewal response (new production CSID vs compliance CSID needing repeated onboarding steps) | kit assumes the former; ZATCA moderators describe the latter (forum 524, 3905) |
| Legal retention period for e-invoices | not in our sources (VAT Implementing Regulation art. 66) |
| `VATEX-SA-EDU` / `-HEA` on simplified invoices | Resolved: allowed. The SDK schematron makes BR-KSA-25 a warning requiring the buyer name, and BR-KSA-49 an error requiring a buyer `NAT` id. Nothing bans the codes |
| Third-party invoicing and certificates | `certificate-permissions` if the VAT number differs; no definitive staff answer |
| Behavior of a replacement EGS's chain after loss of a store | not documented |
| HTTP 428 and 413 semantics | from kit source/forum, not ZATCA documents |
| Standard-invoice QR before clearance | Resolved: ZATCA's own SDK generates tags 1 to 8 for a signed standard invoice (the kit matches it byte for byte). Older ZATCA text says 1 to 6. Either way, show the ZATCA-returned `clearedQr` to buyers |
| TLV long-form lengths for QR tags over 127 bytes | SDK convention, not in ZATCA's text |
| SignedProperties reference `Type` value | spec example and SDKs differ |
| URLs in [02](02-getting-access.md) | from ZATCA manuals; the research host could not reach the portals/gateway to test them |
