/**
 * The Worker that `scripts/smoke-workerd.ts` runs in workerd. It imports the built `dist/` and runs the
 * whole flow against the fake ZATCA. The PDF fonts come in the request body: Workers have no file system.
 */
import { Effect } from "effect"
import { Zatca } from "../../dist/promise.js"
import { Invoice, Qr } from "../../dist/invoice.js"
import { Device } from "../../dist/device.js"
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
    const { device, ...encodedFonts } = (await request.json()) as { device: { privateKey: string; certificate: string } } & Record<string, string>
    const fonts = Object.fromEntries(Object.entries(encodedFonts).map(([k, v]) => [k, fromB64(v)])) as unknown as Pdf.FontBytes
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
    await step("device.sign", async () => {
      const info = await Effect.runPromise(Invoice.simplified({ number: "D-1", lines, payment: { means: "cash" } }))
      const initialPih = "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ=="
      const out = await Device.signPromise(info, { ...device, counter: 1, previousHash: initialPih, seller })
      const tags = await Effect.runPromise(Qr.decode(out.qr))
      return `${out.invoice.icv} ${tags.hash === out.hash && tags.signature && tags.publicKey && tags.certificateSignature ? "1-9" : "missing"}`
    })
    return Response.json(results)
  }
}
