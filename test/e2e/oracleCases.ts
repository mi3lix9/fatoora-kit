/**
 * The 10 invoices the SDK oracle checks. They are signed by the real `egs.sign`
 * with the SDK's own test certificate and key (a store record built from
 * `test/fixtures/sdk`), on a fixed clock and a fixed seed, so the XML is
 * byte-identical every time. `scripts/oracle-e2e.ts` runs them through
 * `fatoora -validate`; `oracle.test.ts` checks the goldens.
 */
import { Effect, Redacted } from "effect"
import { Record } from "../../src/Egs/Record.js"
import { INITIAL_PIH } from "../../src/Egs/Record.js"
import * as Egs from "../../src/Egs/index.js"
import { EgsStore } from "../../src/EgsStore.js"
import * as Invoice from "../../src/Invoice/index.js"
import * as Vat from "../../src/Vat.js"
import { SDK_CERT, SDK_KEY } from "../crypto/samples.js"
import { branch, buyer, device, seller } from "./helpers.js"

export const ORACLE_ID = "sdk-test-egs"

/** Create the store record: the SDK's test key and certificate as the EGS's production CSID. */
export const seedSdkEgs = Effect.gen(function*() {
  const store = yield* EgsStore
  const certificate = SDK_CERT().replace(/-----(BEGIN|END) CERTIFICATE-----|\s+/g, "")
  yield* store.save(
    new Record({
      id: ORACLE_ID,
      env: "sandbox",
      seller,
      device,
      branch,
      issues: ["standard", "simplified"],
      key: { _tag: "Local", privateKeyPem: Redacted.make(SDK_KEY()) },
      production: {
        binarySecurityToken: Buffer.from(certificate).toString("base64"),
        secret: Redacted.make("sdk-test-secret"),
        requestId: "1"
      },
      chain: { icv: 0, hash: INITIAL_PIH },
      version: 0,
      createdAt: "2026-12-09T09:00:00Z",
      updatedAt: "2026-12-09T09:00:00Z"
    })
  )
  return yield* Egs.load(ORACLE_ID)
})

const at = (n: number) => ({ issueDate: "2026-12-09", issueTime: `10:${String(n).padStart(2, "0")}:00` })

/** Build, sign and return the ten invoices as `[name, signed]`. */
export const oracleInvoices = Effect.gen(function*() {
  const egs = yield* seedSdkEgs
  const out: Array<readonly [string, Invoice.Signed]> = []
  const sign = Effect.fnUntraced(function*(name: string, info: Invoice.Info) {
    const signed = yield* egs.sign(info)
    out.push([name, signed] as const)
    return signed
  })
  const lines = [{ name: "Latte | لاتيه", quantity: 2, unitPrice: "14.00" }] as const

  const simplified = yield* sign("01-simplified-invoice", yield* Invoice.simplified({
    number: "INV-1001",
    ...at(1),
    lines: [...lines, { name: "Paracetamol", quantity: 1, unitPrice: "9.50", vat: Vat.zero("VATEX-SA-35") }],
    payment: { means: "cash" }
  }))
  const standard = yield* sign("02-standard-invoice", yield* Invoice.standard({
    number: "INV-2001",
    ...at(2),
    buyer,
    supplyDate: "2026-12-09",
    lines: [{ name: "Consulting", quantity: 10, unitPrice: "500.00", unitCode: "HUR" }],
    payment: { means: "bank-transfer", terms: "Net 30" }
  }))
  yield* sign("03-simplified-credit-note", yield* Invoice.simplified({
    number: "CN-1001",
    ...at(3),
    type: "credit-note",
    original: simplified.invoice,
    reason: "Goods returned by customer",
    lines,
    payment: { means: "cash" }
  }))
  yield* sign("04-standard-debit-note", yield* Invoice.standard({
    number: "DN-2001",
    ...at(4),
    type: "debit-note",
    original: standard.invoice,
    reason: "Price adjustment",
    buyer,
    supplyDate: "2026-12-09",
    lines: [{ name: "Consulting", quantity: 1, unitPrice: "100.00" }],
    payment: { means: "bank-transfer" }
  }))
  const advance = yield* sign("05-standard-prepayment", yield* Invoice.standard({
    number: "PP-0007",
    ...at(5),
    type: "prepayment",
    buyer,
    supplyDate: "2026-12-09",
    lines: [{ name: "Advance, order 77", quantity: 1, unitPrice: "1000.00" }],
    payment: { means: "bank-transfer" }
  }))
  yield* sign("06-standard-final-with-prepayment", yield* Invoice.standard({
    number: "INV-2077",
    ...at(6),
    buyer,
    supplyDate: "2026-12-09",
    lines: [{ name: "Order 77", quantity: 1, unitPrice: "4000.00" }],
    prepayments: [{ invoice: advance.invoice, amount: "1000.00" }],
    payment: { means: "bank-transfer" }
  }))
  yield* sign("07-standard-export-usd", yield* Invoice.standard({
    number: "EXP-0003",
    ...at(7),
    flags: { export: true },
    currency: { code: "USD", rate: "3.75" },
    buyer: {
      name: "Gulf Imports FZE",
      otherId: { scheme: "OTH", value: "AE12345678" },
      address: { street: "Sheikh Zayed Rd", city: "Dubai", postalCode: "12345", country: "AE" }
    },
    supplyDate: "2026-12-09",
    lines: [{ name: "Steel pipes", quantity: 40, unitPrice: "120.00", vat: Vat.zero("VATEX-SA-32") }],
    payment: { means: "bank-transfer" }
  }))
  yield* sign("08-simplified-summary-third-party", yield* Invoice.simplified({
    number: "SUM-2026-11",
    ...at(8),
    flags: { summary: true, thirdParty: true },
    buyer: { name: "Walk-in account 88" },
    supplyPeriod: { start: "2026-11-01", end: "2026-11-30" },
    lines,
    payment: { means: "card" }
  }))
  yield* sign("09-standard-all-vat-categories", yield* Invoice.standard({
    number: "MIX-1",
    ...at(9),
    buyer,
    supplyDate: "2026-12-09",
    lines: [
      { name: "Phone", quantity: 1, unitPrice: "2000", discount: { amount: "100", reason: "Promo" } },
      { name: "Medicine", quantity: 3, unitPrice: "9.50", vat: Vat.zero("VATEX-SA-35") },
      { name: "Rent", quantity: 1, unitPrice: "5000", vat: Vat.exempt("VATEX-SA-30") },
      { name: "Fine", quantity: 1, unitPrice: "50", vat: Vat.outOfScope("Government fee") }
    ],
    allowances: [{ amount: "20", reason: "Loyalty", vat: Vat.standard }],
    charges: [{ amount: "15", reasonCode: "CG", reason: "Delivery", vat: Vat.standard }],
    payment: { means: "bank-transfer" }
  }))
  yield* sign("10-simplified-debit-note-nominal", yield* Invoice.simplified({
    number: "DN-1002",
    ...at(10),
    type: "debit-note",
    flags: { nominal: true },
    original: simplified.invoice,
    reason: "Price adjustment",
    lines: [{ name: "Latte", quantity: 1, unitPrice: "3.00" }],
    payment: { means: "card" }
  }))
  return out
})
