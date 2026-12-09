# Getting started

## 📦 Install

```sh
npm install fatoora-kit effect
```

Pure JavaScript: no Java and no OpenSSL at runtime. It needs a runtime with `fetch` and Web Crypto (Node, Bun, Deno or Cloudflare Workers). `effect` is a peer dependency: install it next to fatoora-kit. React Native apps use `fatoora-kit/invoice`: see [Runtimes and POS apps](15-runtimes-and-pos.md). The bundled PDF fonts are read with `node:fs` unless you pass your own.

Install `@effect/platform-node` too if you want the file store or a file Outbox (`npm install @effect/platform-node`). It is an optional peer dependency.

> 🤖 Using a coding agent? The README has a [copy-paste prompt](../README.md#-or-let-your-coding-agent-do-it) that installs fatoora-kit, loads its skills and integrates your app.

## 🧪 Your first invoice with Effect

The sandbox issues test certificates, so nothing here is legally binding. Get its OTP from the Integration Sandbox page of ZATCA's [developer portal](https://sandbox.zatca.gov.sa/) (free developer account).

```ts
import { Effect } from "effect"
import { Egs, Invoice, Zatca, ZatcaEnv } from "fatoora-kit"

const seller: Invoice.Seller = {
  name: "Maximum Speed Tech Supply LTD",
  vatNumber: "399999999900003", // the sandbox VAT number
  crn: "1010010000",
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
}

const program = Effect.gen(function* () {
  // 1. Create the device. This generates its key and saves it in the store.
  const egs = yield* Egs.make({
    id: "riyadh-pos-1",
    seller,
    device: { solution: "Acme POS", model: "X1", serial: "0001" },
    branch: { name: "Riyadh Main", industry: "Retail" },
    issues: ["simplified"]
  })

  // 2. Onboard: CSR, compliance CSID, compliance checks, production CSID.
  yield* egs.onboard({ otp: "<OTP>" })

  // 3. Build and sign. ICV and PIH are filled in for you.
  const invoice = yield* Invoice.simplified({
    number: "INV-1001",
    lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
    payment: { means: "cash" }
  })
  const signed = yield* egs.sign(invoice)

  // 4. Check locally, then report to ZATCA.
  const result = yield* egs.submit(signed)
  return { qr: signed.qr, status: result.status }
})

Effect.runPromise(
  program.pipe(Effect.provide(Zatca.layer), Effect.provide(ZatcaEnv.Sandbox))
).then(console.log)
```

`ZatcaEnv` is required. Forget it and the program does not compile, so nothing reaches production by accident.

`Zatca.layer` keeps everything in memory. Restart the process and the device is gone. For real use pick a [store](08-storage.md).

## 🤝 Your first invoice with Promises

```ts
import { Zatca, type Seller } from "fatoora-kit/promise"

const seller: Seller = {
  name: "Maximum Speed Tech Supply LTD",
  vatNumber: "399999999900003",
  crn: "1010010000",
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
}

await using zatca = await Zatca.create({ env: "sandbox", store: "memory" })

const egs = await zatca.egs.make({
  id: "riyadh-pos-1",
  seller,
  device: { solution: "Acme POS", model: "X1", serial: "0001" },
  branch: { name: "Riyadh Main", industry: "Retail" },
  issues: ["simplified"]
})
await egs.onboard({ otp: "<OTP>" })

const invoice = await zatca.invoice.simplified({
  number: "INV-1001",
  lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }],
  payment: { means: "cash" }
})
const signed = await egs.sign(invoice)
const result = await egs.submit(signed)
console.log(result.status, signed.qr)
```

`await using` disposes the runtime when the scope ends. Without it, call `await zatca.dispose()`. More in the [Promise API](09-promise-api.md).

## ✅ What just happened

| Step | Call | Effect |
|---|---|---|
| Create | `Egs.make` | Generated a secp256k1 key, saved a record with ICV 0 |
| Onboard | `egs.onboard` | Sent a CSR with the OTP, ran ZATCA's compliance samples, got the production CSID |
| Build | `Invoice.simplified` | Validated the input, computed every amount, made a UUID and the Riyadh timestamp |
| Sign | `egs.sign` | Took the next ICV and the previous hash from the store, wrote UBL XML, signed it (XAdES) and built the QR |
| Submit | `egs.submit` | Ran the local checks, then called the reporting endpoint |

## 🔁 Run it again

With a persistent store, load the device instead of making it:

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"

export const issue = Effect.gen(function* () {
  const egs = yield* Egs.load("riyadh-pos-1")
  const invoice = yield* Invoice.simplified({ number: "INV-1002", lines: [{ name: "Tea", quantity: 1, unitPrice: "9.00" }] })
  return yield* egs.submit(yield* egs.sign(invoice))
})
```

Next: [Concepts](02-concepts.md), [Onboarding](03-onboarding.md), [Invoices](04-invoices.md)
