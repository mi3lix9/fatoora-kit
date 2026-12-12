import { Info, Signed } from "../../src/Invoice/Model.js"

/** A minimal signed simplified invoice for outbox tests. */
export const signedInvoice = (input: { readonly uuid: string; readonly issueDate?: string; readonly issueTime?: string; readonly egsId?: string }) =>
  new Signed({
    invoice: new Info({
      kind: "simplified",
      type: "invoice",
      number: `INV-${input.uuid}`,
      uuid: input.uuid,
      issueDate: input.issueDate ?? "2026-12-09",
      issueTime: input.issueTime ?? "10:00:00",
      flags: { thirdParty: false, nominal: false, export: false, summary: false, selfBilled: false },
      currency: "SAR",
      exchangeRate: "1",
      original: [],
      lines: [{
        id: "1",
        name: "Item",
        quantity: "1",
        unitCode: "PCE",
        unitPrice: "100.00",
        baseQuantity: "1",
        vat: { category: "S", rate: "15" },
        netAmount: "100.00",
        vatAmount: "15.00",
        totalAmount: "115.00"
      }],
      allowances: [],
      charges: [],
      vatBreakdown: [{ vat: { category: "S", rate: "15" }, taxableAmount: "100.00", taxAmount: "15.00" }],
      totals: {
        lineExtension: "100.00",
        allowances: "0.00",
        charges: "0.00",
        taxExclusive: "100.00",
        vat: "15.00",
        vatInSar: "15.00",
        taxInclusive: "115.00",
        prepaid: "0.00",
        rounding: "0.00",
        payable: "115.00"
      },
      payments: [],
      notes: [],
      icv: 1,
      pih: "x"
    }),
    xml: `<Invoice>${input.uuid}</Invoice>`,
    hash: "aGFzaA==",
    qr: "cXI=",
    egsId: input.egsId ?? "egs-1"
  })
