/**
 * Entry for devices that sign offline and hold their own EGS key and certificate (React Native POS apps):
 * everything in `fatoora-kit/invoice`, plus `Device.sign` (signed XML, invoice hash and the Phase 2 QR from
 * a private key, certificate, ICV and previous hash). No validation, XSD/WebAssembly, network, file system
 * or `node:*` code is loaded, so it bundles with Metro and runs on Hermes. Check the signed invoice on
 * your server (`egs.check`) when you report it.
 */
export * from "./invoice.js"
export * as Device from "./OfflineSign.js"
