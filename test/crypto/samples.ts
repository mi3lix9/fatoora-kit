/** Shared helpers for the crypto tests and `scripts/oracle-crypto.ts`. */
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
export const sdkFixtures = join(root, "test/fixtures/sdk")
export const goldens = join(root, "test/fixtures/crypto")

/** Fixed signing time so signed output is reproducible. */
export const SIGNING_TIME = "2026-01-01T00:00:00"

/** Paths (relative to `test/fixtures/sdk`) of the 19 official sample invoices, sorted. */
export const sampleFiles = (): Array<string> => {
  const out: Array<string> = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name))
      else if (e.name.endsWith(".xml")) out.push(relative(sdkFixtures, join(dir, e.name)))
    }
  }
  walk(sdkFixtures)
  return out.sort()
}

export const readSample = (rel: string): string => readFileSync(join(sdkFixtures, rel), "utf8")

export const readGolden = <A>(name: string): A => JSON.parse(readFileSync(join(goldens, name), "utf8")) as A

export const SDK_CERT = (): string => readFileSync(join(sdkFixtures, "cert.pem"), "utf8")
export const SDK_KEY = (): string => readFileSync(join(sdkFixtures, "ec-secp256k1-priv-key.pem"), "utf8")

/** The simplified sample with a 200-character prefix on the seller name, so QR tag 1 needs a 2-byte BER length. */
export const longSellerInvoice = (): string =>
  readSample("Simplified/Invoice/Simplified_Invoice.xml").replace(
    "<cbc:RegistrationName>",
    `<cbc:RegistrationName>${"A".repeat(200)} `
  )

/** Change the invoice total in a signed invoice by one digit (the signature must then fail). */
export const tamperedAmount = (signedXml: string): string =>
  signedXml.replace(/(<cbc:TaxInclusiveAmount[^>]*>)(\d)/, (_m, tag: string, d: string) => `${tag}${(Number(d) + 1) % 10}`)
