# Promise API

```ts
import { Zatca, ZatcaError, type Seller } from "fatoora-kit/promise"

declare const seller: Seller

await using zatca = await Zatca.create({ env: "sandbox", store: { path: "./.zatca" }, outbox: { path: "./.zatca-outbox" } })

const egs = await zatca.egs.make({
  id: "riyadh-pos-1",
  seller,
  device: { solution: "Acme POS", model: "X1", serial: "0001" },
  branch: { name: "Riyadh Main", industry: "Retail" },
  issues: ["simplified"]
})
await egs.onboard({ otp: "<OTP>" })

try {
  const invoice = await zatca.invoice.simplified({ number: "INV-1", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }] })
  const result = await egs.submit(await egs.sign(invoice))
  console.log(result.status)
} catch (error) {
  if (error instanceof ZatcaError) console.error(error._tag, error.code, error.fix)
  else throw error
}
```

`fatoora-kit/promise` is the whole library with Promises. No Effect knowledge needed. It has the same behavior and the same errors. Under the hood it is one `ManagedRuntime` per `Zatca.create`.

| Import | What |
|---|---|
| `Zatca.create(options)` | Start an instance |
| `ZatcaError` | The one error class thrown |
| `conformance(store)` | Prove your own store |
| Types | `EgsHandle`, `CreateOptions`, `CallbackStore`, `CallbackSigner`, `RecordJson`, `StoreFilter`, `Status`, `Lifecycle`, `Queued`, `DrainResult` |

## ⚙️ `Zatca.create` options

| Option | Type | Notes |
|---|---|---|
| `env` | `"sandbox" \| "simulation" \| "production"` | Required. An EGS refuses to run in another environment |
| `baseUrl` | string | Override the API URL (a proxy) |
| `store` | `"memory"` \| `{ path, encryptionKey? }` \| `CallbackStore` | Default `"memory"`. `{ path }` is a directory of JSON files and needs `@effect/platform-node`. `encryptionKey` is 32 bytes, 64 hex or base64 |
| `signer` | `CallbackSigner` or `{ sandboxKey }` | Default: in-process keys. Pass callbacks for a KMS/HSM. Sandbox only: `{ sandboxKey: pem }` with the SDK sample key ([Environments](14-environments.md#-sandbox-quirks)) |
| `outbox` | `true` \| `{ path }` | Queue simplified invoices on an outage. `true` is memory only and only allowed with the memory store. `{ path }` is durable |
| `fetch` | `typeof fetch` | Use your own `fetch` (proxy, tracing, tests) |
| `fatoora` | `Layer<Fatoora>` | Advanced: replace the client, e.g. `ZatcaTest.fatoora()` |
| `layer` | `Layer` | Advanced: a ready layer of `EgsStore`, `Signer`, `Fatoora`, `ZatcaEnv`, optionally `Outbox` (without one, `zatca.outbox.*` rejects). Replaces the wiring above |

`Zatca.create` builds the layers immediately, so a wiring problem (an unreadable directory) fails there.

## 🧰 The instance

| Member | Returns |
|---|---|
| `zatca.egs.make(input)`, `.load(id)`, `.list(filter?)`, `.remove(id)` | `EgsHandle`, handles, nothing |
| `zatca.invoice.simplified(input)`, `.standard(input)`, `.make(input)` | `Info` |
| `zatca.validate(xml, { previousHash? })` | `ValidationReport` |
| `zatca.pdf(input, options?)`, `zatca.receipt(input, options)` | `Uint8Array` |
| `zatca.qr.png(qr, { size? })`, `zatca.qr.svg(qr)` | Synchronous |
| `zatca.outbox.pending()`, `.drain()` | Queue state, `DrainResult` |
| `zatca.dispose()` | Release the runtime. Idempotent. `await using` calls it |

The `EgsHandle` has `id`, `status()`, `onboard`, `renew`, `sign`, `check`, `report`, `clear`, `submit`. Unlike the Effect handle, `status` is a function. Inputs and results are the same plain objects as in the Effect API. See [Invoices](04-invoices.md), [Onboarding](03-onboarding.md) and [Submitting](05-submitting.md).

`Vat` helpers live in the main entry: `import { Vat } from "fatoora-kit"`. They are plain values, no Effect needed.

## 🚨 Errors: `ZatcaError`

Every failure rejects with a `ZatcaError`.

```ts
import type { Invoice } from "fatoora-kit"
import { Zatca, ZatcaError, type Seller } from "fatoora-kit/promise"

declare const signed: Invoice.Signed

export const send = async (zatca: Awaited<ReturnType<typeof Zatca.create>>) => {
  const egs = await zatca.egs.load(signed.egsId)
  try {
    return await egs.submit(signed)
  } catch (error) {
    if (!(error instanceof ZatcaError)) throw error
    switch (error._tag) {
      case "ValidationFailed": // nothing was sent
      case "InvoiceRejected": // ZATCA refused it: fix the invoice
        for (const issue of error.issues) console.error(issue.code, issue.message, issue.fix)
        break
      case "FatooraUnavailable": // error.retryable === true
        break
      default:
        throw error
    }
  }
}
```

| Property | Meaning |
|---|---|
| `_tag` | The Effect error tag: `InvalidInput`, `ValidationFailed`, `InvoiceRejected`, `Unauthorized`, `FatooraUnavailable`, `EgsNotFound`, `EgsNotReady`, ... or `Defect` for a bug or an unexpected throw |
| `message` | What happened |
| `code` | First rule id (`BR-KSA-17`), when there is one |
| `issues` | Every `Issue` ZATCA or the local checks reported. Empty if none |
| `retryable` | `true` only for `FatooraUnavailable` |
| `fix` | One-line fix, when known |
| `status` | HTTP status when the error came from FATOORA |
| `cause` | The original tagged error |

All tags are in [Errors](11-errors.md).

## 📥 Outbox

```ts
import { Zatca } from "fatoora-kit/promise"

await using zatca = await Zatca.create({ env: "production", store: { path: "./.zatca" }, outbox: { path: "./.zatca-outbox" } })

// On a schedule:
const result = await zatca.outbox.drain() // { submitted, failed, rejected, remaining, stoppedEarly }
const waiting = await zatca.outbox.pending() // [{ id, egsId, attempts, status, lastError? }]
console.log(result, waiting)
```

`drain` reports each item through its own EGS. Semantics are in [Submitting](05-submitting.md#-outbox). `outbox: true` combined with a persistent `store` throws at `Zatca.create`: the chain would remember invoices the outbox forgot.

## 🗄️ Your own store

```ts
import { Zatca } from "fatoora-kit/promise"
import type { CallbackStore } from "fatoora-kit/promise"

declare const myStore: CallbackStore

await using zatca = await Zatca.create({ env: "production", store: myStore })
```

`CallbackStore` is five async functions: `get`, `save`, `list`, `remove`, `advance`. The contract and a full example are in [Storage](08-storage.md#-writing-a-custom-store). Prove it with `await conformance(myStore)`.

## 🔐 KMS/HSM signer

```ts
import { Zatca } from "fatoora-kit/promise"

declare const kms: {
  createKey(label: string): Promise<{ id: string; publicKey: Uint8Array }>
  getPublicKey(id: string): Promise<Uint8Array>
  signDigest(id: string, message: Uint8Array): Promise<Uint8Array>
}

await using zatca = await Zatca.create({
  env: "production",
  signer: {
    generate: async (egsId) => {
      const key = await kms.createKey(egsId)
      return { ref: key.id, publicKey: key.publicKey } // uncompressed, 65 bytes
    },
    publicKey: (ref) => kms.getPublicKey(ref),
    sign: (ref, message) => kms.signDigest(ref, message) // ECDSA over SHA-256(message), DER
  }
})
```

Next: [Testing](10-testing.md), [Storage](08-storage.md), [Errors](11-errors.md)
