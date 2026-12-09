# SDK output for the crypto stages (QR, SIGNATURE, PIH)

Each `<case>.xml` is a tampered copy of an official signed sample; `<case>.json` is the raw SDK R3.4.8 result
(`global`, and per stage `result`, `errors[{code,message}]`, `warnings`) plus the edits that produced it
(`test/fixtures/validation/stage-mutations.json`, applied by `scripts/lib/mutate.ts`). Re-record with
`node --experimental-strip-types scripts/oracle-validation.ts --only none`.

The slice that implements QR / SIGNATURE / PIH must produce the same codes (the `code` is the key the SDK reports):

| Stage | Codes the SDK emits | Source (SDK class) |
|---|---|---|
| QR | `QRCODE_INVALID`, `sellerName`, `vatRegistrationNumber`, `timeStamp`, `invoiceTotal`, `hashedXml`, `digital signature`, `publicKey`, `certificate signature` | `QrCodeValidator` |
| SIGNATURE | `certificate`, `signatureValue`, `invoiceSignedDataDigestValue`, `xadesSignedPropertiesDigestValue`, `signingCertificateDigestValue`, `X509IssuerName`, `X509SerialNumber`, or an exception class name (e.g. `NullPointerException`) | `SignatureValidator` |
| PIH | `KSA-13` ("PIH is inValid") | `PihValidator` |

Behaviours visible in these fixtures:

* **Standard invoices skip QR and SIGNATURE** (`standard-*` cases have no such stage): the SDK runs them only when `InvoiceTypeCode/@name` starts with `02`. PIH always runs.
* The SDK compares the invoice PIH with the single value in its config (`Data/PIH/pih.txt`), not with a chain: a correct PIH that is not that value fails `KSA-13`.
* PIH, seller name, VAT number, timestamp and totals are all inside the signed hash, so one tampered field usually yields several codes (the field's own QR code, `hashedXml`, `invoiceSignedDataDigestValue`, `signatureValue`).
* Results are keyed by code in the SDK (a `Map`): a rule raised twice appears once.
