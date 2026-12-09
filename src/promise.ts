/**
 * The Promise API: `await using zatca = await Zatca.create({ env: "sandbox" })`.
 * Same behavior and errors as `zatca-effect`; failures throw `ZatcaError`.
 */
export { Zatca, ZatcaError, conformance } from "./Promise/index.js"
export type {
  CallbackSigner,
  CallbackStore,
  CreateOptions,
  DrainResult,
  EgsHandle,
  Lifecycle,
  Queued,
  RecordJson,
  Status,
  StoreFilter
} from "./Promise/index.js"
