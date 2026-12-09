# 📱 Runtimes and POS apps

fatoora-kit is plain JavaScript. It runs in full on Node, Bun and Deno, and almost in full on Cloudflare Workers. A React Native POS app uses the lightweight `fatoora-kit/invoice` entry to build invoices on the device, and leaves signing to the server.

## 🧭 What runs where

| | Node, Bun, Deno | Cloudflare Workers (workerd) | React Native (Hermes) |
|---|---|---|---|
| Import | `fatoora-kit` and every entry | `fatoora-kit` and every entry | `fatoora-kit/invoice` only |
| Build invoices, unsigned XML, preview QR | ✅ | ✅ | ✅ |
| Onboard, sign, submit | ✅ | ✅ | ❌ do it on your server |
| Pre-submit checks | ✅ all | ✅ all but the XSD schema check | ❌ on your server |
| QR SVG / PNG | ✅ | ✅ | ✅ |
| PDF/A-3 | ✅ | ✅ pass `fonts` | ➖ not tested |
| Stores, outbox | memory, file, SQL, your own | memory or your own (D1, KV, Durable Objects) | ➖ |
| Needs | Node 20+ | no `nodejs_compat` needed | `TextEncoder` / `TextDecoder` (React Native 0.74+ has them) |

Checked by `bun run smoke:workerd` (real workerd, through Miniflare) and `bun run smoke:hermes` (Metro with Expo's Babel preset, then Hermes).

### ☁️ Cloudflare Workers

- **XSD check:** workerd does not allow WebAssembly to be compiled while the code runs, so the XSD schema check can't load there. `egs.check` and `egs.submit` then add one `XSD-UNAVAILABLE` warning and run every other check (EN and KSA rules, QR, signature, hash chain). Invoices from `egs.sign` pass the XSD in fatoora-kit's own tests; check XML from elsewhere on Node.
- **PDF:** the bundled fonts are read from disk, so pass them: `Pdf.make(input, { fonts: { sans, sansBold, arabic, arabicBold } })` (the four TrueType files in `assets/fonts`, for example from R2 or a static asset).
- **Stores:** the file store and file outbox need Node. Write an `EgsStore` over D1 or a Durable Object ([Storage](08-storage.md#-writing-a-custom-store)); one Durable Object per EGS gives the one-writer-per-chain rule for free.

### 📱 React Native

Import `fatoora-kit/invoice`. The full `fatoora-kit` bundles the XSD validator (WebAssembly), which Metro and Hermes can't handle.

## 🧾 The POS flow: build on the device, sign on the server

The private key and the hash chain stay on the server. The device builds the invoice and shows a preview; it sends the input, with the uuid and time it used. The server builds the invoice again from that input, so the totals it signs are its own, then signs and submits.

```mermaid
sequenceDiagram
  participant POS as 📱 POS (fatoora-kit/invoice)
  participant S as 🖥️ Server (fatoora-kit)
  participant Z as 🏛️ ZATCA
  POS->>POS: Invoice.simplified(...), Invoice.previewQr(...)
  POS->>S: input + uuid, issueDate, issueTime
  S->>S: Invoice.simplified(body), egs.sign
  S->>Z: egs.submit (report)
  S-->>POS: signed.qr, signed.xml
  POS->>POS: print the receipt with signed.qr
```

On the device:

```ts
import { Effect } from "effect"
import { Invoice } from "fatoora-kit/invoice"

declare const seller: Invoice.Seller

export const checkout = Effect.gen(function*() {
  const input: Invoice.SimplifiedInput = {
    number: "POS-1001",
    lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
    payment: { means: "cash" }
  }
  const info = yield* Invoice.simplified(input)
  const preview = yield* Invoice.previewQr(info, seller) // tags 1-5, for the screen
  // Send this to your server: the same input, with the uuid and time the device used.
  const body = JSON.stringify({ ...input, uuid: info.uuid, issueDate: info.issueDate, issueTime: info.issueTime })
  return { info, preview, body }
})
```

On the server:

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"

export const signAndSubmit = (egsId: string, body: Invoice.SimplifiedInput) =>
  Effect.gen(function*() {
    const egs = yield* Egs.load(egsId)
    const invoice = yield* Invoice.simplified(body) // rebuilt here: totals and rules checked on the server
    const signed = yield* egs.sign(invoice)
    const submitted = yield* egs.submit(signed)
    return { qr: signed.qr, xml: signed.xml, status: submitted.status }
  })
```

What to know:

- **Print the signed QR.** `previewQr` has tags 1-5 (seller, VAT number, time, total, VAT) because there is no signature yet. A simplified invoice handed to the customer must carry the signed QR (`signed.qr`, tags 1-9), so print after the server answers. The preview is for the screen.
- **No signal?** Keep the JSON on the device and send it when you are back online. The invoice keeps its uuid and time; the server signs it then. Simplified invoices must reach ZATCA within 24 hours.
- **The server rebuilds the invoice,** so totals and ZATCA rules are checked there. It should still check what it accepts from devices (prices, numbering), as with any client input. Parse the JSON body before passing it on (the builders treat `undefined` as absent).
- **Peer dependency:** install `effect` next to `fatoora-kit`; both sides must use one copy of it.

Next: [Invoices](04-invoices.md), [Submitting](05-submitting.md), [Environments](14-environments.md)
