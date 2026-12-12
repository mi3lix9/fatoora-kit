# 📱 Runtimes and POS apps

fatoora-kit is plain JavaScript. It runs in full on Node, Bun and Deno, and almost in full on Cloudflare Workers. A React Native POS app uses the lightweight `fatoora-kit/invoice` entry to build invoices on the device and leaves signing to the server, or `fatoora-kit/device` to sign offline with its own key.

## 🧭 What runs where

| | Node, Bun, Deno | Cloudflare Workers (workerd) | React Native (Hermes) |
|---|---|---|---|
| Import | `fatoora-kit` and every entry | `fatoora-kit` and every entry | `fatoora-kit/invoice`, `fatoora-kit/device` only |
| Build invoices, unsigned XML, preview QR | ✅ | ✅ | ✅ |
| Onboard, submit | ✅ | ✅ | ❌ do it on your server |
| Sign | ✅ | ✅ | ✅ `fatoora-kit/device`, with the device's own key and certificate |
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

Import `fatoora-kit/invoice` (build) or `fatoora-kit/device` (build and sign). The full `fatoora-kit` and `fatoora-kit/advanced` bundle the XSD validator (WebAssembly), which Metro and Hermes can't handle.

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

## 🔐 Offline signing on the device

`fatoora-kit/device` is `fatoora-kit/invoice` plus `Device.sign`. The device keeps the EGS private key (fetched once at onboarding, kept in the secure store), the production certificate, its own ICV counter and the hash of its last invoice. It signs without a network and prints the signed QR at once; the server only receives the already signed invoice and reports it. The entry loads no validation, XSD, network, file system or `node:*` code.

```ts
import { Effect } from "effect"
import { Device, Invoice, Qr } from "fatoora-kit/device"

declare const seller: Invoice.Seller
declare const privateKey: string // PEM, from SecureStore
declare const certificate: string // production certificate
declare const chain: { icv: number; hash: string } // last signed invoice; { icv: 0, hash: INITIAL_PIH } at first

export const checkout = Effect.gen(function*() {
  const info = yield* Invoice.simplified({ number: "POS-1001", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }], payment: { means: "cash" } })
  const signed = yield* Device.sign(info, { privateKey, certificate, seller, counter: chain.icv + 1, previousHash: chain.hash })
  // Persist { icv: signed.invoice.icv, hash: signed.hash } before anything else, then print signed.qr (tags 1-9).
  const svg = Qr.svg(signed.qr)
  return { signed, svg } // send signed.xml to your server to report
})
```

- **The chain is yours.** `counter` is this invoice's ICV (previous + 1, starting at 1) and `previousHash` the previous invoice's `hash` (the first one uses `NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==`). Store the new head before showing the receipt, and never sign two invoices with one counter on one device.
- **The server reports, it does not sign.** Check the XML there before sending it on (`Validation` / `PreSubmit.validate(xml, { previousHash })` from `fatoora-kit/advanced`; the XSD check needs Node). The EGS record's own chain head on the server is not advanced by device signing.
- **The key is on the device.** Fetch it over a protected channel at onboarding and keep it in the platform secure store; one EGS belongs to one device.
- `Device.signPromise(info, options)` is the same call for plain Promises. Errors: `CryptoError` (unreadable key or certificate), `InvalidInput` (the invoice or `seller` is not a valid `Info`: rule id, path, fix), `XmlError` (no seller). A seller address with only some parts signs; ZATCA reports BR-KSA-09/37/66 as warnings. A sale paid several ways: `payments: [{ means: "cash" }, { means: "card" }]` (see [Invoices](04-invoices.md)).

## 🧱 Consuming the source in a monorepo

Every entry in `exports` also has a `mi3lix9:source` and a `bun` condition that point at `./src/<entry>.ts`, ahead of the built `dist`. A monorepo that vendors fatoora-kit (a git submodule) can add `mi3lix9:source` to its resolver conditions (a unique name, so other packages that ship a plain `source` condition are not switched too) (Metro `unstable_conditionNames`, Vite `resolve.conditions`, TypeScript `customConditions`) and read the TypeScript directly; Bun picks `src` by itself. Other tools use `dist`, so run `bun run build` first.

Next: [Invoices](04-invoices.md), [Submitting](05-submitting.md), [Environments](14-environments.md)
