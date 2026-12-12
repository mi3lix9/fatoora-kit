// ESM smoke check of the built package: every public entry point, imported by
// package name through `exports`, then one real flow on the fake ZATCA.
// Run after `bun run build`: node scripts/smoke-dist.mjs
import { Effect } from "effect"
import { Egs, Invoice, Zatca, ZatcaEnv, EgsStore, Signer, Fatoora, Outbox, InvalidInput } from "fatoora-kit"
import { Xml, Hash, Signature, Qr, Csr, Keys, Certificate } from "fatoora-kit/advanced"
import { Pdf } from "fatoora-kit/pdf"
import { Zatca as ZatcaPromise, ZatcaError, conformance as promiseConformance } from "fatoora-kit/promise"
import { ZatcaTest, conformance } from "fatoora-kit/testing"
import { Invoice as PosInvoice, Qr as PosQr, Vat as PosVat } from "fatoora-kit/invoice"
import { Device, Invoice as DeviceInvoice } from "fatoora-kit/device"

const need = (name, value) => {
  if (value === undefined) throw new Error(`missing export ${name}`)
}
for (const [name, value] of Object.entries({ Egs, Invoice, Zatca, ZatcaEnv, EgsStore, Signer, Fatoora, Outbox, InvalidInput, Xml, Hash, Signature, Qr, Csr, Keys, Certificate, Pdf, ZatcaPromise, ZatcaError, ZatcaTest, conformance, promiseConformance, PosInvoice, PosQr, PosVat, Device, DeviceInvoice })) {
  need(name, value)
}
need("EgsStore.layerSql", EgsStore.layerSql)
need("Signer.layerLocal", Signer.layerLocal)
need("Signer.layerSandbox", Signer.layerSandbox)
need("Invoice.previewQr", PosInvoice.previewQr)
need("Device.sign", Device.sign)
need("Device.signPromise", Device.signPromise)
need("Fatoora.layer", Fatoora.layer)
need("ZatcaEnv.Sandbox", ZatcaEnv.Sandbox)
need("Zatca.layer", Zatca.layer)
need("Outbox.layerFile", Outbox.layerFile)

const seller = {
  name: "Acme Trading LLC",
  vatNumber: "399999999900003",
  crn: "1010010000",
  address: { street: "King Fahd Rd", building: "1234", district: "Al Olaya", city: "Riyadh", postalCode: "12345" }
}

const program = Effect.gen(function* () {
  const egs = yield* Egs.make({
    id: "smoke-1",
    seller,
    device: { solution: "Acme POS", model: "X1", serial: "0001" },
    branch: { name: "Riyadh Main", industry: "Retail" },
    issues: ["simplified"]
  })
  yield* egs.onboard({ otp: "123345" })
  const invoice = yield* Invoice.simplified({ number: "INV-1", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }] })
  const signed = yield* egs.sign(invoice)
  const result = yield* egs.submit(signed)
  const pdf = yield* Pdf.make(signed)
  return { status: result.status, icv: signed.invoice.icv, qr: signed.qr.length, pdf: pdf.length, png: Qr.png(signed.qr).length }
})

const out = await Effect.runPromise(program.pipe(Effect.provide(ZatcaTest.layer())))
if (out.status !== "REPORTED" || out.icv !== 1 || out.pdf < 1000) throw new Error(`unexpected ${JSON.stringify(out)}`)
console.log("effect api ok", JSON.stringify(out))

await using zatca = await ZatcaPromise.create({ env: "sandbox", layer: ZatcaTest.layer() })
const egs = await zatca.egs.make({
  id: "smoke-2",
  seller,
  device: { solution: "Acme POS", model: "X1", serial: "0002" },
  branch: { name: "Riyadh Main", industry: "Retail" },
  issues: ["simplified"]
})
await egs.onboard({ otp: "123345" })
const submitted = await egs.submit(await egs.sign(await zatca.invoice.simplified({ number: "INV-2", lines: [{ name: "Tea", quantity: 1, unitPrice: "5.00" }] })))
if (submitted.status !== "REPORTED") throw new Error(`unexpected ${submitted.status}`)
console.log("promise api ok", submitted.status)

// Zatca.layer without ZatcaEnv must not be runnable: it is a type error, and at runtime the missing service dies.
console.log("dist smoke ok")
