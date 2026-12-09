/**
 * The Worker that `scripts/smoke-workerd.ts` runs in workerd. It imports the built `dist/` and runs the
 * whole flow against the fake ZATCA. The PDF fonts come in the request body: Workers have no file system.
 */
import { Effect } from "effect"
import { Zatca } from "../../dist/promise.js"
import { Invoice, Qr } from "../../dist/invoice.js"
import { Pdf } from "../../dist/pdf.js"
import { ZatcaTest } from "../../dist/testing.js"

const seller = {
  name: "Acme",
  vatNumber: "399999999900003",
  crn: "1010010000",
  address: { street: "Prince Sultan", building: "2322", district: "Al-Murabba", city: "Riyadh", postalCode: "23333" }
}
const lines = [{ name: "Latte", quantity: 2, unitPrice: "14.00" }]

const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

export default {
  async fetch(request: Request): Promise<Response> {
    const fonts = Object.fromEntries(
      Object.entries((await request.json()) as Record<string, string>).map(([k, v]) => [k, fromB64(v)])
    ) as unknown as Pdf.FontBytes
    const results: Array<[string, string]> = []
    const step = async (name: string, f: () => Promise<unknown>) => {
      try {
        results.push([name, `ok ${String(await f()).slice(0, 120)}`])
      } catch (e) {
        results.push([name, `FAIL ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)])
      }
    }

    await using zatca = await Zatca.create({ env: "sandbox", layer: ZatcaTest.layer() })
    let egs!: Awaited<ReturnType<typeof zatca.egs.make>>
    let signed!: Awaited<ReturnType<typeof egs.sign>>
    await step("egs.make", async () => (egs = await zatca.egs.make({ id: "w1", seller, device: { solution: "A", model: "B", serial: "1" }, branch: { name: "R", industry: "Retail" }, issues: ["simplified"] })).id)
    await step("egs.onboard", async () => (await egs.onboard({ otp: "1" })).stage)
    await step("egs.sign", async () => (signed = await egs.sign(await zatca.invoice.simplified({ number: "W-1", lines, payment: { means: "cash" } }))).hash.length)
    await step("egs.check", async () => {
      const report = await egs.check(signed)
      return `${report.valid} ${[...report.errors, ...report.warnings].map((i) => i.code).join(",")}`
    })
    await step("egs.submit", async () => (await egs.submit(signed)).status)
    await step("qr.png", async () => zatca.qr.png(signed.qr).length)
    await step("pdf", async () => (await zatca.pdf({ signed }, { fonts })).length)
    await step("invoice.previewQr", async () => {
      const info = await Effect.runPromise(Invoice.simplified({ number: "P-1", lines, payment: { means: "cash" } }))
      return (await Effect.runPromise(Qr.decode(await Effect.runPromise(Invoice.previewQr(info, seller))))).total
    })
    return Response.json(results)
  }
}
