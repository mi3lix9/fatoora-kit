/** The sRGB ICC profile used as the PDF/A output intent (`assets/icc/sRGB-v2-micro.icc`, CC0). */
let cached: Promise<Uint8Array> | undefined

export const loadIcc = (): Promise<Uint8Array> =>
  (cached ??= (async () => {
    const { readFile } = await import("node:fs/promises")
    return new Uint8Array(await readFile(new URL("../../assets/icc/sRGB-v2-micro.icc", import.meta.url)))
  })().catch((cause) => {
    cached = undefined
    throw cause
  }))
