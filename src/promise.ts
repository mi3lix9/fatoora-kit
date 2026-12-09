/**
 * The Promise API: `await using zatca = await Zatca.create({ env: "sandbox" })`.
 * Same behavior and errors as `fatoora-kit`; failures throw `ZatcaError`.
 */
export { Zatca, ZatcaError, conformance } from "./Promise/index.js"
export type {
  Branch,
  CallbackSigner,
  CallbackStore,
  CreateOptions,
  Device,
  DrainResult,
  EgsHandle,
  Lifecycle,
  Queued,
  RecordJson,
  Seller,
  Status,
  StoreFilter
} from "./Promise/index.js"
