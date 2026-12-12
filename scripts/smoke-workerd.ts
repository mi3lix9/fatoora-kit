/**
 * Smoke test on Cloudflare's runtime: bundles `scripts/smoke/workerd-worker.ts` (which imports `dist/`)
 * and runs it in real workerd through Miniflare, without `nodejs_compat`, so neither Node APIs nor
 * runtime WebAssembly compilation are available.
 *
 *   bun run build && bun scripts/smoke-workerd.ts
 */
import { Miniflare } from "miniflare"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { deviceFixture } from "./smoke/device-fixture.ts"

const root = join(import.meta.dir, "..")
const built = await Bun.build({
  entrypoints: [join(root, "scripts/smoke/workerd-worker.ts")],
  target: "browser",
  format: "esm",
  conditions: ["workerd", "worker", "browser"]
})
if (!built.success) throw new AggregateError(built.logs, "bundling the smoke Worker failed")
const script = await built.outputs[0]!.text()

const font = (file: string) => readFileSync(join(root, "assets/fonts", file)).toString("base64")
const fonts = {
  sans: font("NotoSans-Regular.ttf"),
  sansBold: font("NotoSans-Bold.ttf"),
  arabic: font("NotoNaskhArabic-Regular.ttf"),
  arabicBold: font("NotoNaskhArabic-Bold.ttf")
}

// One prebundled module: Miniflare's own module tracing rejects libxml2-wasm's dynamic `import(m)` (a Node-only branch).
const mf = new Miniflare({ modules: [{ type: "ESModule", path: "worker.mjs", contents: script }], compatibilityDate: "2026-06-01" })
try {
  const response = await mf.dispatchFetch("http://smoke/", { method: "POST", body: JSON.stringify({ ...fonts, device: await deviceFixture() }) })
  const text = await response.text()
  if (!response.ok) throw new Error(`Worker answered ${response.status}: ${text.slice(0, 800)}`)
  const results = JSON.parse(text) as Array<[string, string]>
  for (const [name, result] of results) console.log(`${result.startsWith("ok") ? "✓" : "✗"} ${name}: ${result}`)

  const expect: Record<string, (r: string) => boolean> = {
    "egs.make": (r) => r === "ok w1",
    "egs.onboard": (r) => r === "ok production",
    "egs.sign": (r) => r.startsWith("ok "),
    // libxml2-wasm cannot compile in workerd: one warning, the rest of the checks pass.
    "egs.check": (r) => r === "ok true XSD-UNAVAILABLE",
    "egs.submit": (r) => r === "ok REPORTED",
    "qr.png": (r) => r.startsWith("ok "),
    pdf: (r) => r.startsWith("ok "),
    "invoice.previewQr": (r) => r === "ok 32.20",
    "device.sign": (r) => r === "ok 1 1-9"
  }
  const failed = Object.entries(expect).filter(([name, ok]) => !ok(results.find(([n]) => n === name)?.[1] ?? "missing"))
  if (failed.length > 0) throw new Error(`workerd smoke failed: ${failed.map(([n]) => n).join(", ")}`)
  console.log("workerd smoke ok")
} finally {
  await mf.dispose()
}
