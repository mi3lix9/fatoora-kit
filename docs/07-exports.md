# Exports

```ts
import { writeFileSync } from "node:fs"
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"
import { Pdf } from "fatoora-kit/pdf"

declare const signed: Invoice.Signed

export const exportAll = Effect.gen(function* () {
  writeFileSync("INV-1001.xml", signed.xml) // signed UBL XML
  console.log(signed.qr) // base64 TLV
  writeFileSync("INV-1001.pdf", yield* Pdf.make(signed)) // PDF/A-3b with the XML embedded
})
```

## 🧾 XML

| What | How |
|---|---|
| Signed XML | `signed.xml` (UTF-8 string, ready to send) |
| Unsigned XML | `Invoice.toXml(info)`. No signature, QR or extensions yet |
| Cleared XML (standard) | `submitted.clearedXml`. The legal invoice. Store it |
| Read XML back | `Invoice.parse(xml)` returns an `Info` |

Do not edit `signed.xml`. The hash, signature and QR depend on it, and `egs.check` fails with `SIGNATURE-HASH-FIELD`.

## 🔳 QR

`signed.qr` is the base64 TLV payload that sits inside the XML.

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"
import { Qr } from "fatoora-kit/advanced"

declare const signed: Invoice.Signed

export const qr = Effect.gen(function* () {
  const svg: string = Qr.svg(signed.qr) // markup, for HTML
  const png: Uint8Array = Qr.png(signed.qr, { size: 320 }) // bytes, for printing
  const tags = yield* Qr.decode(signed.qr) // { sellerName, vatNumber, timestamp, total, vatTotal, hash?, signature?, ... }
  const issues = yield* Qr.verify(signed.qr, signed.xml) // [] when it matches the invoice
  return { svg, png, tags, issues }
})
```

| Function | Returns |
|---|---|
| `Qr.svg(qr)` | SVG markup |
| `Qr.png(qr, { size? })` | PNG bytes |
| `Qr.decode(base64)` | `Effect<Tags, XmlError>`. Reads BER lengths (`0x81`, `0x82`) and Phase 1 QRs that write a 128 to 255 byte value with a one-byte length |
| `Qr.encode(tags)` | Base64 TLV string |
| `Qr.fromSignedXml(xml)` | `Effect<Tags>` from signed XML |
| `Qr.verify(qr, xml)` | `Effect<Issue[]>` (QR issues) |
| `Qr.embeddedQr(doc)` | The QR string inside a parsed document |

Tags: 1 seller name, 2 VAT number, 3 timestamp, 4 total, 5 VAT, 6 hash, 7 signature, 8 public key, 9 certificate signature. Simplified invoices carry tags 1 to 9, standard ones 1 to 8.

With the Promise API, `zatca.qr.svg(qr)` and `zatca.qr.png(qr, { size })` are synchronous.

For a standard invoice, print the QR of the **cleared** document: `submitted.clearedQr`.

## 📄 PDF/A-3b

`fatoora-kit/pdf` renders a bilingual (English and Arabic) A4 invoice or a thermal receipt, with the invoice XML embedded (`AFRelationship /Data`), as ZATCA requires.

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"
import { Pdf } from "fatoora-kit/pdf"

declare const simplified: Invoice.Signed
declare const standard: Invoice.Signed
declare const submitted: Invoice.Submitted // from egs.clear(standard)

export const render = Effect.gen(function* () {
  const a4 = yield* Pdf.make(simplified) // embeds the signed XML
  const tax = yield* Pdf.make({ signed: standard, submitted }) // embeds submitted.clearedXml
  const receipt = yield* Pdf.receipt(simplified, { width: "80mm" }) // or "58mm"
  return [a4, tax, receipt]
})
```

| Function | Input | Notes |
|---|---|---|
| `Pdf.make(input, options?)` | `Signed`, or `{ signed, submitted }` | A4. A standard invoice needs `submitted.clearedXml`, else `PdfError` `NotSigned` |
| `Pdf.receipt(input, { width, ...options })` | Same | `width`: `"80mm"` or `"58mm"`. Simplified invoices only |
| `Pdf.extract(bytes)` | PDF bytes | The embedded XML, byte for byte. `NoEmbeddedInvoice` or `Read` on failure |
| `Pdf.verify(bytes)` | PDF bytes | `VerifyReport`: `ok`, `pdfaPart`, `pdfaConformance`, `embedded`, `checks` |

All return `Effect<..., PdfError>`. The Promise API has `zatca.pdf(input, options)` and `zatca.receipt(input, options)`.

### Options

```ts
import { Invoice } from "fatoora-kit"
import { Pdf } from "fatoora-kit/pdf"

declare const signed: Invoice.Signed
declare const logoPng: Uint8Array

export const branded = Pdf.make(signed, {
  logo: logoPng, // PNG or JPEG, top left
  notes: ["Thank you!", "شكراً لكم"],
  arabic: {
    seller: { name: "شركة توريد التكنولوجيا", address: { street: "الأمير سلطان", city: "الرياض" } },
    buyer: { name: "عميل" },
    lines: { "1": "لاتيه" } // Arabic item names by line id
  },
  labels: { taxInvoice: { en: "VAT Invoice" } } // override any label, per language
})
```

| Option | Type | Notes |
|---|---|---|
| `logo` | `Uint8Array` | PNG or JPEG |
| `notes` | `string \| string[]` | Printed under the totals, English or Arabic |
| `arabic` | `{ seller?, buyer?, lines? }` | Arabic text for the right-hand column. Only what you pass is shown. Parties take `name` and `address` (string, or `{ street?, district?, city?, province? }`) |
| `labels` | `LabelOverrides` | Keys of `Pdf.defaultLabels`, each `{ en?, ar? }` |
| `fonts` | `Partial<FontBytes>` | `sans`, `sansBold`, `arabic`, `arabicBold` as TrueType bytes |

Fonts: Noto Sans and Noto Naskh Arabic ship with the package and are read from disk. On a runtime without a file system, pass all four.

`Pdf.defaultLabels` lists every label key with its English and Arabic text. `receipt` takes the same options, with `fonts` and `width`.

### Round trip

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit"
import { Pdf } from "fatoora-kit/pdf"

declare const signed: Invoice.Signed

export const verify = Effect.gen(function* () {
  const bytes = yield* Pdf.make(signed)
  const xml = yield* Pdf.extract(bytes)
  const report = yield* Pdf.verify(bytes)
  console.log(xml === signed.xml, report.ok, report.pdfaPart, report.pdfaConformance) // true true "3" "B"
})
```

`Pdf.extract` also reads ZATCA's own sample PDFs. Output is deterministic for the same input.

Next: [Storage](08-storage.md), [Validation](06-validation.md), [Errors](11-errors.md)
