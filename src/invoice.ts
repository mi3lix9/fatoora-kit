/**
 * Lightweight entry for devices that build invoices but do not sign them (POS apps, browsers,
 * React Native): `Invoice` (build, totals, unsigned XML, `toJson` / `fromJson`, `previewQr`), `Vat`
 * and `Qr`. No signing, network, validation or file system code is loaded, so it bundles with Metro
 * and runs on Hermes. Send `Invoice.toJson(info)` to the server, which signs and submits it.
 */
export * as Invoice from "./Invoice/index.js"
export * as Qr from "./Qr/index.js"
export * as Vat from "./Vat.js"
export { InvalidInput, XmlError } from "./Errors.js"
export type { Info, Seller } from "./Invoice/Model.js"
