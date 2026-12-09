import { Effect } from "effect"
import { InvalidInput } from "../../src/Errors.js"
import * as Invoice from "../../src/Invoice/index.js"
import { buyer, seller } from "./samples.js"

/** Fixed number, uuid and issue date and time, so nothing depends on Clock or Random. */
export const fixed = {
  number: "INV-1",
  uuid: "6e3b1c9a-3f1d-4b2a-9d3e-0a5f6b7c8d90",
  issueDate: "2026-12-01",
  issueTime: "10:30:00"
} as const

export const sellerAndBuyer = { seller, buyer, supplyDate: "2026-12-01" } as const

/** Build with the given input over the fixed header. Fails the test if the input is rejected. */
export const simple = (input: Partial<Invoice.Input> & Pick<Invoice.Input, "lines">): Effect.Effect<Invoice.Info, InvalidInput> =>
  Invoice.simplified({ ...fixed, ...input })

export const standardInvoice = (input: Partial<Invoice.Input> & Pick<Invoice.Input, "lines">): Effect.Effect<Invoice.Info, InvalidInput> =>
  Invoice.standard({ ...fixed, ...sellerAndBuyer, ...input })
