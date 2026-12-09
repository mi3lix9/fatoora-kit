/**
 * Minimal ASN.1 DER reader and writer: only what ZATCA certificates, CSRs and
 * secp256k1 keys need. Everything is plain bytes; no floats, no big-number lib
 * beyond `bigint`.
 */

/** A decoded TLV: `tag` is the identifier octet, `value` the content bytes, `raw` the whole encoding. */
export interface Tlv {
  readonly tag: number
  readonly value: Uint8Array
  readonly raw: Uint8Array
}

/** Read one TLV at `offset`; returns it with the offset after it. Throws `Error` on malformed input. */
export const readTlv = (bytes: Uint8Array, offset = 0): { readonly tlv: Tlv; readonly next: number } => {
  const tag = bytes[offset]
  const first = bytes[offset + 1]
  if (tag === undefined || first === undefined) throw new Error("DER: unexpected end of input")
  let length = first
  let headerLen = 2
  if ((first & 0x80) !== 0) {
    const n = first & 0x7f
    if (n === 0 || n > 4) throw new Error("DER: unsupported length encoding")
    length = 0
    for (let i = 0; i < n; i++) {
      const b = bytes[offset + 2 + i]
      if (b === undefined) throw new Error("DER: unexpected end of input")
      length = length * 256 + b
    }
    headerLen = 2 + n
  }
  const start = offset + headerLen
  const end = start + length
  if (end > bytes.length) throw new Error("DER: length exceeds input")
  return { tlv: { tag, value: bytes.subarray(start, end), raw: bytes.subarray(offset, end) }, next: end }
}

/** Read every TLV directly inside `bytes` (the content of a constructed value). */
export const readChildren = (bytes: Uint8Array): Array<Tlv> => {
  const out: Array<Tlv> = []
  let offset = 0
  while (offset < bytes.length) {
    const { next, tlv } = readTlv(bytes, offset)
    out.push(tlv)
    offset = next
  }
  return out
}

const encodeLength = (n: number): Uint8Array => {
  if (n < 0x80) return Uint8Array.of(n)
  const bytes: Array<number> = []
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256)
  return Uint8Array.of(0x80 | bytes.length, ...bytes)
}

/** Concatenate byte arrays. */
export const concat = (...parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

/** Encode a TLV with an arbitrary identifier octet. */
export const tlv = (tag: number, ...content: ReadonlyArray<Uint8Array>): Uint8Array => {
  const body = concat(...content)
  return concat(Uint8Array.of(tag), encodeLength(body.length), body)
}

/** DER SEQUENCE of the given encoded elements. */
export const sequence = (...c: ReadonlyArray<Uint8Array>): Uint8Array => tlv(0x30, ...c)
/** DER SET of the given encoded elements. */
export const set = (...c: ReadonlyArray<Uint8Array>): Uint8Array => tlv(0x31, ...c)
/** DER OCTET STRING. */
export const octetString = (b: Uint8Array): Uint8Array => tlv(0x04, b)
/** DER UTF8String. */
export const utf8String = (s: string): Uint8Array => tlv(0x0c, new TextEncoder().encode(s))
/** DER PrintableString (ASCII subset, e.g. a country code). */
export const printableString = (s: string): Uint8Array => tlv(0x13, new TextEncoder().encode(s))
/** DER BIT STRING; `unusedBits` is the count of unused bits in the last octet. */
export const bitString = (b: Uint8Array, unusedBits = 0): Uint8Array => tlv(0x03, Uint8Array.of(unusedBits), b)
/** Context-specific constructed `[n]` wrapper (EXPLICIT tagging). */
export const explicit = (n: number, ...c: ReadonlyArray<Uint8Array>): Uint8Array => tlv(0xa0 | n, ...c)

/** Non-negative INTEGER from a bigint. */
export const integer = (n: bigint): Uint8Array => {
  let hex = n.toString(16)
  if (hex.length % 2 === 1) hex = `0${hex}`
  let bytes = fromHex(hex)
  if ((bytes[0] ?? 0) >= 0x80) bytes = concat(Uint8Array.of(0), bytes)
  return tlv(0x02, bytes)
}

/** OBJECT IDENTIFIER from dotted notation. */
export const oid = (dotted: string): Uint8Array => {
  const parts = dotted.split(".").map((p) => BigInt(p))
  const first = parts[0]!
  const second = parts[1]!
  const body: Array<number> = []
  const push = (v: bigint) => {
    const chunk: Array<number> = [Number(v & 0x7fn)]
    for (let r = v >> 7n; r > 0n; r >>= 7n) chunk.unshift(Number(r & 0x7fn) | 0x80)
    body.push(...chunk)
  }
  push(first * 40n + second)
  for (const p of parts.slice(2)) push(p)
  return tlv(0x06, Uint8Array.from(body))
}

/** Dotted notation of an OBJECT IDENTIFIER's content bytes. */
export const oidToString = (content: Uint8Array): string => {
  const arcs: Array<bigint> = []
  let acc = 0n
  for (const b of content) {
    acc = (acc << 7n) | BigInt(b & 0x7f)
    if ((b & 0x80) === 0) {
      arcs.push(acc)
      acc = 0n
    }
  }
  const head = arcs[0] ?? 0n
  const first = head < 80n ? head / 40n : 2n
  const second = head < 80n ? head % 40n : head - 80n
  return [first, second, ...arcs.slice(1)].join(".")
}

/** Unsigned big-endian bytes to bigint. */
export const bytesToBigInt = (b: Uint8Array): bigint => {
  let n = 0n
  for (const x of b) n = (n << 8n) | BigInt(x)
  return n
}

// Plain helpers instead of Node's Buffer, so the package runs on workerd and React Native.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const B64_INDEX = new Map([...B64].map((c, i) => [c, i] as const))

/** Lowercase hex of bytes. */
export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")

/** Bytes of an even-length hex string. */
export const fromHex = (hex: string): Uint8Array =>
  Uint8Array.from({ length: hex.length >> 1 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16))

/** Standard base64 of bytes. */
export const toBase64 = (b: Uint8Array): string => {
  let out = ""
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! +
      (i + 1 < b.length ? B64[(n >> 6) & 63]! : "=") + (i + 2 < b.length ? B64[n & 63]! : "=")
  }
  return out
}

/** Bytes of a base64 (or base64url) string. Like Node's Buffer, it skips characters outside the alphabet. */
export const fromBase64 = (s: string): Uint8Array => {
  const out: Array<number> = []
  let acc = 0
  let bits = 0
  for (const c of s.replace(/=.*$/s, "")) {
    const v = B64_INDEX.get(c === "-" ? "+" : c === "_" ? "/" : c)
    if (v === undefined) continue
    acc = (acc << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((acc >> bits) & 0xff)
    }
  }
  return Uint8Array.from(out)
}

/** Wrap DER bytes as a PEM block with 64-column lines. */
export const toPem = (label: string, der: Uint8Array): string => {
  const lines = toBase64(der).match(/.{1,64}/g) ?? []
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`
}

/** DER bytes of the first PEM block, or of a bare base64 body when there are no markers. */
export const fromPem = (text: string): { readonly label: string | undefined; readonly der: Uint8Array } => {
  const m = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/.exec(text)
  if (m !== null) return { label: m[1]!, der: fromBase64(m[2]!) }
  return { label: undefined, der: fromBase64(text) }
}
