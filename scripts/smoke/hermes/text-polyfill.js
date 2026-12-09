// Hermes 0.13 predates TextEncoder/TextDecoder; React Native 0.74+ Hermes has them. UTF-8 only.
if (typeof globalThis.TextEncoder === "undefined") {
  globalThis.TextEncoder = class { encode(s = "") { const u = unescape(encodeURIComponent(s)); const a = new Uint8Array(u.length); for (let i = 0; i < u.length; i++) a[i] = u.charCodeAt(i); return a } }
}
if (typeof globalThis.TextDecoder === "undefined") {
  globalThis.TextDecoder = class { decode(b) { if (!b) return ""; const a = b instanceof Uint8Array ? b : new Uint8Array(b.buffer || b); let s = ""; for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return decodeURIComponent(escape(s)) } }
}
