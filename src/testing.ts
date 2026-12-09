/**
 * Test doubles: `ZatcaTest.layer({ fatoora: [...] })` is a whole fake ZATCA (memory
 * store, local signer, sandbox-like Fatoora, frozen clock, seeded UUIDs), and
 * `conformance` runs the shared suite against your own `EgsStore`.
 */
export * as ZatcaTest from "./Testing/index.js"
export { conformance } from "./EgsStore/index.js"
