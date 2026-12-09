// The POS flow on React Native: build the invoice and its preview QR on the device, no signing.
import { Effect } from "effect"
import { Invoice, Qr } from "fatoora-kit/invoice"

const seller = {
  name: "Acme",
  vatNumber: "399999999900003",
  crn: "1010010000",
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
}
const out = []
Effect.runPromise(Effect.gen(function*() {
  const info = yield* Invoice.simplified({ number: "POS-1", lines: [{ name: "Latte", quantity: 2, unitPrice: "14.00" }], payment: { means: "cash" } })
  out.push(`xml ${Invoice.toXml(info).length}`)
  out.push(`body ${JSON.stringify({ uuid: info.uuid, issueDate: info.issueDate, issueTime: info.issueTime }).length}`)
  const qr = yield* Invoice.previewQr(info, seller)
  const tags = yield* Qr.decode(qr)
  out.push(`qr ${tags.total} ${tags.vatTotal}`)
  out.push(`svg ${Qr.svg(qr).length} png ${Qr.png(qr).length}`)
})).then(() => print(`OK\n${out.join("\n")}`), (e) => print(`FAIL ${(e && e.stack) || e}`))
