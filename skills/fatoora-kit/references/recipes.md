# fatoora-kit recipes

Snippets run inside `Effect.gen(function*() { ... })` with an onboarded `egs` unless noted. Types in `api.md`.

## Credit note, debit note

```ts
const note = yield* Invoice.simplified({
  number: "CN-42",
  type: "credit-note", // or "debit-note"
  original: signedOriginal.invoice, // or { number: "INV-100", issueDate: "2026-12-09" }
  reason: "Goods returned by customer", // required (BR-KSA-17)
  lines: [{ name: "Latte", quantity: 1, unitPrice: "14.00" }],
  payment: { means: "cash" }
})
yield* egs.submit(yield* egs.sign(note))
```

Same for `Invoice.standard` (add `buyer`, `supplyDate`). Notes join the same ICV/PIH chain as invoices.

## Prepayment, then the final invoice

```ts
const advance = yield* egs.sign(yield* Invoice.simplified({
  number: "PP-7", type: "prepayment", payment: { means: "bank-transfer" },
  lines: [{ name: "Advance, order 77", quantity: 1, unitPrice: "1000.00" }]
}))
yield* egs.submit(advance)
const final = yield* Invoice.simplified({
  number: "INV-77", payment: { means: "bank-transfer" },
  lines: [{ name: "Order 77", quantity: 1, unitPrice: "4000.00" }],
  prepayments: [{ invoice: advance.invoice, amount: "1000.00" }]
})
```

## Discounts, charges, exemptions

```ts
Invoice.simplified({
  number: "INV-9",
  payment: { means: "card" },
  lines: [
    { name: "Latte", quantity: 2, unitPrice: "14.00", discount: { amount: "2.00", reason: "Loyalty" } },
    { name: "Paracetamol", quantity: 1, unitPrice: "9.50", vat: Vat.zero("VATEX-SA-35") }
  ],
  charges: [{ amount: "5.00", reason: "Delivery", reasonCode: "CG" }] // reasonCode is mandatory on charges
})
```

`VATEX-SA-EDU` / `VATEX-SA-HEA` (private education / healthcare to citizens) need the buyer national ID (`buyer: { otherId: { scheme: "NAT", value } }`, BR-KSA-49), and on simplified invoices also `buyer.name` (BR-KSA-25).

## Foreign currency

`currency: { code: "USD", rate: "3.75" }` (SAR per 1 USD). Without a rate: `INPUT-EXCHANGE-RATE`.

## Offline queue (simplified only)

Provide an `Outbox` layer (`Zatca.make({ outbox: Outbox.layerFile(...) })`). On `FatooraUnavailable`, `egs.submit` returns `{ status: "QUEUED" }`: the invoice is signed and can be handed to the customer. Drain on a schedule (details: skill `fatoora-kit-adapters`). Reporting deadline is 24 h from issue (BR-KSA-98).

## Certificate renewal

```ts
const status = yield* egs.status
if (status.warnings.length > 0) yield* egs.renew({ otp }) // fresh OTP from the Fatoora portal; rotateKey: true for a new key pair
```

## Several devices or tenants

`Egs.make` once per device (`id` unique per store). `Egs.list({ vatNumber })` finds a tenant's devices. Each device has its own chain; two devices never share ICV/PIH.

## Check XML you did not sign here

```ts
import { PreSubmit } from "fatoora-kit/advanced"
const report = yield* PreSubmit.validate(xml, { previousHash }) // omit previousHash to skip the PIH stage
```

Promise: `await zatca.validate(xml, { previousHash })`.

## QR and receipt printing

```ts
import { Qr } from "fatoora-kit/advanced"
const png = Qr.png(signed.qr, { size: 256 }) // Uint8Array; Qr.svg(signed.qr) for markup
const receipt = yield* Pdf.receipt(signed, { width: "80mm" }) // simplified only
```

For a standard invoice the QR to show is `submitted.clearedQr` (from the ZATCA-stamped XML).

## Read a PDF back

```ts
const xml = yield* Pdf.extract(pdfBytes) // the embedded invoice XML
const verdict = yield* Pdf.verify(pdfBytes) // verdict.ok, verdict.checks
```

## Sandbox: sign with the SDK sample key

The sandbox answers the production CSID call with the ZATCA SDK's sample certificate whatever CSR you send (live 2026-12-09), so invoices only verify when signed with the SDK's sample key (`Data/Certificates/ec-secp256k1-priv-key.pem` in the SDK download). Sandbox only.

```ts
import { readFileSync } from "node:fs"
import { Signer, Zatca } from "fatoora-kit"

// Sandbox only: it fails with CryptoError unless ZatcaEnv is the sandbox.
export const sandboxLayer = Zatca.make({ signer: Signer.layerSandbox(readFileSync("./ec-secp256k1-priv-key.pem", "utf8")) })
```

With Promises: `Zatca.create({ env: "sandbox", signer: { sandboxKey: readFileSync("./ec-secp256k1-priv-key.pem", "utf8") } })`.

## POS: build on the device, sign on the server

The device (React Native, browser) imports only `fatoora-kit/invoice`; the key and the hash chain stay on the server. The device sends its input with the `uuid`, `issueDate` and `issueTime` it used; the server rebuilds the invoice (its own totals and rule checks) and signs. Print the receipt with the server's `signed.qr`: `previewQr` has tags 1-5 only (no signature), for the screen.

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
