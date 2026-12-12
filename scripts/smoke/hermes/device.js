// The offline-signing POS flow on React Native: sign on the device with its own key, certificate and chain.
import { Effect } from "effect"
import { Device, Invoice, Qr } from "fatoora-kit/device"
import { certificate, privateKey } from "./fixture"

const seller = {
  name: "Acme",
  vatNumber: "399999999900003",
  crn: "1010010000",
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
}
const initialPih = "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ=="
const out = []
Effect.runPromise(Effect.gen(function*() {
  const info = yield* Invoice.simplified({ number: "DEV-1", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }], payment: { means: "cash" } })
  const signed = yield* Device.sign(info, { privateKey, certificate, counter: 1, previousHash: initialPih, seller })
  const tags = yield* Qr.decode(signed.qr)
  out.push(`device icv ${signed.invoice.icv} hash ${signed.hash.length} tags ${tags.hash === signed.hash && tags.signature !== undefined && tags.publicKey !== undefined && tags.certificateSignature !== undefined ? "1-9" : "missing"}`)
  out.push(`device xml ${signed.xml.includes("ds:SignatureValue")}`)
})).then(() => print(`DEVICE OK\n${out.join("\n")}`), (e) => print(`DEVICE FAIL ${(e && e.stack) || e}`))
