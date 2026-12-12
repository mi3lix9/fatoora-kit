# fatoora-kit API cheat sheet

Source of truth: `node_modules/fatoora-kit/src/` (types and TSDoc). All Effect functions below return `Effect`; the Promise API mirrors them (see the end).

## Wiring (`fatoora-kit`)

| Name | Use |
|---|---|
| `Zatca.layer` | Defaults: fetch `HttpClient` (`redirect: "manual"`), `Fatoora.layer`, `Signer.layerLocal`, `EgsStore.layerMemory`. Needs `ZatcaEnv` |
| `Zatca.make({ store?, signer?, outbox?, fatoora?, http? })` | Same, swapping any piece (each is a `Layer`). Needs `ZatcaEnv` plus what your layers need |
| `Zatca.defaultHttp` | The default `HttpClient` layer (keep `redirect: "manual"` in your own) |
| `ZatcaEnv.Sandbox / Simulation / Production` | Layers. `ZatcaEnv.make({ name, baseUrl? })`, `ZatcaEnv.layerConfig` (`ZATCA_ENV`, optional `ZATCA_BASE_URL`) |
| `Fatoora.layer` / `Fatoora.layerWith({ timeout?, retry?: { times, schedule? } })` | The HTTP client for the 6 endpoints. Retry applies to invoice endpoints only, never to CSID calls (OTP is single use) |
| `Fatoora.make(impl)`, `Signer.make(impl)` | Layers from your own implementation |
| `fatoora-kit/invoice` | `Invoice.simplified/standard/make`, `Invoice.toXml(info)` (unsigned), `Invoice.previewQr(info, seller)` (tags 1-5, Effect, `InvalidInput | XmlError`), `Qr.*`, `Vat.*`. Runs on Hermes and workerd |
| `fatoora-kit/device` | everything in `fatoora-kit/invoice` plus `Device.sign` and `Device.signPromise` (offline signing, below). Hermes and workerd safe; no validation, XSD, network or fs |
| `Validation.load()` | Await once before `Validation.validateSync` (loads the XSD validator; `validate` loads it itself). Without WebAssembly: one `XSD-UNAVAILABLE` warning |
| `Signer.layerSandbox(sdkKeyPem)` | Sandbox only (fails `CryptoError` elsewhere): every EGS gets the SDK sample key, matching the canned sandbox production certificate. Promise: `signer: { sandboxKey: pem }` |

## `Egs`

```ts
Egs.make({ id, seller, device: { solution, model, serial }, branch: { name, industry }, issues: ["simplified" | "standard", ...] })
  // Effect<Handle, InvalidInput | CryptoError | EgsStoreError, EgsStore | Signer | ZatcaEnv>; duplicate id -> InvalidInput (EGS-DUPLICATE)
Egs.load(id)            // Effect<Handle, EgsNotFound | EgsStoreError, EgsStore>
Egs.list({ vatNumber?, env? })  // Effect<ReadonlyArray<Handle>, EgsStoreError, EgsStore>
Egs.remove(id)          // deletes key, credentials and chain
```

Input shapes are Effect Schemas: `Invoice.Seller`, `Egs.Device`, `Egs.Branch` (types also exported from `fatoora-kit/promise` as `Seller`, `Device`, `Branch`).

`seller`: `{ name, vatNumber, crn? | otherId?: { scheme, value }, address: { street?, building? (4 digits), district?, city?, postalCode? (5 digits), additionalNumber?, province?, country? = "SA" } (every part optional: ZATCA only warns BR-KSA-09/37/66; the CSR address joins the parts given), groupVatNumber? }`. `branch.name` is the CSR organizational unit.

Handle (`egs`):

| Member | Result |
|---|---|
| `egs.id` | the id |
| `egs.record` | `Effect<Record>` (secrets: do not log) |
| `egs.status` | `Effect<Status>`: `{ id, env, stage: "created" \| "compliance" \| "production", certificate?: { serial, expiresAt }, chain: { icv, hash }, warnings }` |
| `egs.onboard({ otp, restart? })` | `Status`. CSR, compliance CSID, compliance samples, production CSID. Resumable; no-op when done |
| `egs.renew({ otp, rotateKey? })` | `Status`. New production CSID before expiry |
| `egs.sign(info)` | `Signed` `{ invoice, xml, hash, qr, egsId }`. The types `Signed`, `Submitted` and `Info` are importable from `fatoora-kit` (or as `Invoice.Signed` etc.) |
| `egs.check(signed, { previousHash? }?)` | `ValidationReport` `{ valid, errors, warnings }`; never fails on errors |
| `egs.report(signed)` | `Submitted` (simplified). No check, no queue |
| `egs.clear(signed)` | `Submitted` (standard) with `clearedXml`, `clearedQr` |
| `egs.submit(signed)` | `Submitted \| Queued`: `check` then `report`/`clear`; fails `ValidationFailed` before sending; queues on outage when an `Outbox` is provided |

`Submitted`: `{ status: "REPORTED" | "CLEARED" | "ACCEPTED_WITH_WARNINGS" | "ALREADY_SUBMITTED", httpStatus, warnings: Issue[], clearedXml?, clearedQr? }`. `Queued`: `{ status: "QUEUED", reason, invoiceUuid, egsId }`.

## `Invoice`

`Invoice.simplified(input)`, `Invoice.standard(input)`, `Invoice.make({ kind, ...input })` (JSON/CLI entry), each `Effect<Info, InvalidInput>`. `Invoice.toXml(info)` (unsigned UBL), `Invoice.parse(xml)` (keeps an `IssueTime` ending in `Z` as written), `Invoice.decode(plain)` (plain object or JSON back to `Info`, `Effect<Info, InvalidInput>`).

Input fields (`number` and `lines` required):

| Field | Notes |
|---|---|
| `number`, `uuid?`, `issueDate?`, `issueTime?` | uuid defaults to v4; date/time to now in Riyadh |
| `type?` | `"invoice"` (default) `\| "credit-note" \| "debit-note" \| "prepayment"` |
| `original?`, `reason?` | credit/debit notes: `InvoiceRef \| InvoiceRef[]` (`{ number, uuid?, issueDate?, issueTime? }`; a `Signed.invoice` works) and the reason (BR-KSA-17) |
| `flags?` | `{ thirdParty, nominal, summary }` (simplified); standard also `export`, `selfBilled` |
| `currency?` | `"SAR"` default, or `{ code: "USD", rate: "3.75" }` (SAR per unit) |
| `buyer?` | `{ name?, vatNumber?, otherId?: { scheme, value }, address? }`; required on standard |
| `supplyDate?`, `supplyPeriod?` | `supplyDate` required on standard; `{ start, end }` for summary invoices |
| `lines` | `{ id?, name, quantity, unitPrice, unitCode? = "PCE", vat? = S 15%, discount?, charge?, priceDiscount?, baseQuantity?, sellerItemId?, buyerItemId?, standardItemId? }` |
| `allowances?`, `charges?` | `{ amount, reason?, reasonCode?, vat? }`; charges need `reasonCode` (UNTDID 7161, e.g. `"CG"`) |
| `prepayments?` | `{ invoice: InvoiceRef, amount, vat?, name? }` |
| `paid?`, `rounding?` | BT-113, BT-114 |
| `payment?` | `{ means: "cash" \| "credit" \| "bank-transfer" \| "card" \| "other" \| "10" \| "30" \| "42" \| "48" \| "1", terms?, account? }` (a code is the UNTDID 4461 value, BR-KSA-16) |
| `payments?` | non-empty array of `payment`: split tender, one PaymentMeans per distinct means in order; not with `payment`. `Info.payments` is always an array |
| `notes?`, `orderReference?`, `contractReference?` | free text and references |

`Vat`: `Vat.standard`, `Vat.zero(code, reason?)`, `Vat.exempt(code, reason?)`, `Vat.outOfScope(reason)`; codes are `VATEX-SA-*` (`Vat.reasonText`, `Vat.categoryOfCode`).

## `Pdf` (`fatoora-kit/pdf`)

| Call | Result |
|---|---|
| `Pdf.make(signed \| { signed, submitted }, { arabic?, logo?, notes?, labels?, fonts? }?)` | `Uint8Array` A4 bilingual PDF/A-3b. Standard invoices need `{ signed, submitted }` (embeds `clearedXml`), else `PdfError` `NotSigned` |
| `Pdf.receipt(input, { width: "80mm" \| "58mm", ... })` | thermal receipt, simplified only |
| `Pdf.extract(bytes)` | embedded invoice XML (`PdfError` `NoEmbeddedInvoice` / `Read`) |
| `Pdf.verify(bytes)` | `{ ok, pdfaPart, pdfaConformance, embedded, checks }` |

## QR and low level (`fatoora-kit/advanced`)

`Qr.png(qr, { size? })` -> `Uint8Array`, `Qr.svg(qr)` -> string (both sync), `Qr.decode(base64)` -> `Effect<Tags>` (also reads Phase 1 QRs with one-byte lengths of 128+), `Qr.verify(qr, xml)` -> `Effect<Issue[]>`. Also `Xml.parse/canonicalize`, `Hash.invoice(xml)`, `Csr.make`, `Keys`, `Certificate.parse`, `Checks`, `PreSubmit.validate(xml, { previousHash? })`, `Validation.validate(xml)`.

## Services (adapters; see skill `fatoora-kit-adapters`)

`EgsStore` (`get`, `save`, `list`, `remove`, `advance`; layers `layerMemory`, `layerFile({ dir, encryptionKey? })`, `layerSql({ table?, encryptionKey? })`, `conformance`, `migrations`, `createTable`, `generateEncryptionKey`), `Signer` (`generate`, `publicKey`, `sign`; `layerLocal`), `Outbox` (`enqueue`, `pending`, `drain`; `layerMemory`, `layerFile({ dir })`, `layerSql({ table? })`, `make(backend)`, `migrations`, `createTable`).

## `ZatcaTest` (`fatoora-kit/testing`)

`ZatcaTest.layer(options)`, `ZatcaTest.fatoora(options)` (the fake Fatoora alone, for `Zatca.make({ fatoora })`), `ZatcaTest.Control` (`calls`, `setTime(t)`, `advance(duration)`, `script(outcomes)`, `scriptCompliance(outcomes)`), `conformance` (store suite). `Call`: `{ endpoint, uuid?, invoiceHash?, result }`.

## Promise API (`fatoora-kit/promise`)

`Zatca.create(options)` returns `zatca` with: `egs.make/load/list/remove`, `invoice.simplified/standard/make`, `validate(xml, { previousHash? })`, `pdf(input, options?)`, `receipt(input, { width })`, `qr.png/svg`, `outbox.pending()/drain()`, `dispose()` (and `await using`). Handles: `id`, `status()`, `onboard`, `renew`, `sign`, `check`, `report`, `clear`, `submit`. `ZatcaError`: `_tag`, `message`, `code`, `issues`, `retryable`, `fix`, `status`, `cause`. `conformance(callbackStore)` proves your own store.

## `Device` (`fatoora-kit/device`)

Offline signing on a device that holds its own EGS key, production certificate and chain.

```ts
Device.sign(info: Invoice.Info, options: {
  privateKey: string      // PEM, secp256k1 or P-256
  certificate: string     // PEM, base64 DER or binarySecurityToken
  counter: number         // this invoice's ICV (previous + 1, first = 1)
  previousHash: string    // previous invoice's hash (first: INITIAL_PIH)
  seller?: Invoice.Seller // when info.seller is not set
  signingTime?: string    // YYYY-MM-DDThh:mm:ss UTC, default now
}): Effect<Device.Signed, CryptoError | InvalidInput | XmlError>
Device.signPromise(info, options): Promise<Device.Signed>
// Device.Signed = { invoice: Info (icv, pih set), xml, hash, qr }   qr = base64 TLV, tags 1-9
```

Persist `{ icv: signed.invoice.icv, hash: signed.hash }` as the next head. The server reports `signed.xml`; check it there (`PreSubmit.validate(xml, { previousHash })`): the server EGS record's chain head is not advanced.
