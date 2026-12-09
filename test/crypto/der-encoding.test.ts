/** The Buffer-free base64 / hex helpers must give exactly what Node's Buffer gives. */
import { describe, expect, it } from "vitest"
import { fromBase64, fromHex, toBase64, toHex } from "../../src/Crypto/Der.js"

const samples = [0, 1, 2, 3, 4, 5, 31, 32, 33, 255, 256, 1000].map((n) =>
  Uint8Array.from({ length: n }, (_, i) => (i * 73 + n * 31) & 0xff)
)

describe("Der base64 and hex", () => {
  it("encode like Buffer and decode back", () => {
    for (const bytes of samples) {
      const b64 = Buffer.from(bytes).toString("base64")
      expect(toBase64(bytes)).toBe(b64)
      expect(fromBase64(b64)).toEqual(bytes)
      expect(toHex(bytes)).toBe(Buffer.from(bytes).toString("hex"))
      expect(fromHex(toHex(bytes))).toEqual(bytes)
    }
  })

  it("decode loosely, like Buffer: whitespace, PEM line breaks, base64url, missing padding", () => {
    const bytes = samples[10]!
    const b64 = Buffer.from(bytes).toString("base64")
    for (const variant of [b64.replace(/(.{64})/g, "$1\n"), ` ${b64}\r\n`, b64.replace(/=+$/, ""), Buffer.from(bytes).toString("base64url")]) {
      expect(fromBase64(variant)).toEqual(Uint8Array.from(Buffer.from(variant, "base64")))
    }
  })
})
