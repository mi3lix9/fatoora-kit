/**
 * Offline signing on a device that holds its own EGS key, production certificate and invoice chain
 * (a React Native POS). One call signs a built invoice and returns the signed XML, the invoice hash
 * (the next invoice's PIH) and the Phase 2 QR. Pure: no network, validation or storage; the caller
 * keeps the counter and the hash.
 */
import { Effect } from "effect"
import { parse as parseCertificate } from "./Crypto/Certificate.js"
import { layerLocal } from "./Crypto/LocalSigner.js"
import { localRef, parseKey } from "./Crypto/Keys.js"
import type { CryptoError, InvalidInput, XmlError } from "./Errors.js"
import type { Info, Seller } from "./Invoice/Model.js"
import * as Invoice from "./Invoice/index.js"
import * as Signature from "./Signature.js"

/** What the device holds: its key and certificate, and the chain position of this invoice. */
export interface SignOptions {
  /** The EGS private key, SEC1 or PKCS#8 PEM (secp256k1 or P-256). */
  readonly privateKey: string
  /** The production certificate: PEM, base64 DER, or the `binarySecurityToken` as ZATCA returned it. */
  readonly certificate: string
  /** ICV of this invoice: the previous invoice's ICV + 1 (1 for the first). */
  readonly counter: number
  /** Hash of the previous invoice (its `hash`); for the first invoice, the initial PIH `NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==`. */
  readonly previousHash: string
  /** Seller to write into the invoice; leave out when `invoice.seller` is set. */
  readonly seller?: Seller
  /** `YYYY-MM-DDThh:mm:ss` UTC; defaults to now. */
  readonly signingTime?: string
}

/** A signed invoice. Keep `hash` as the next invoice's `previousHash` and `invoice.icv` as its counter. */
export interface Signed {
  /** The invoice as signed, with `icv` and `pih` set. */
  readonly invoice: Info
  /** Signed UBL XML. */
  readonly xml: string
  /** Base64 invoice hash. */
  readonly hash: string
  /** Base64 TLV QR payload with tags 1-9: print it (`Qr.svg` / `Qr.png`). */
  readonly qr: string
}

/**
 * Sign a built invoice (`Invoice.simplified` / `Invoice.standard`) on the device. Fails with
 * `CryptoError` for an unreadable key or certificate, `InvalidInput` (rule id, path, fix) when the invoice or seller is not a valid `Info`, and `XmlError` when the invoice has no seller.
 */
export const sign = (invoice: Info, options: SignOptions): Effect.Effect<Signed, CryptoError | InvalidInput | XmlError> =>
  Effect.gen(function*() {
    const key = yield* parseKey(options.privateKey)
    const certificate = yield* parseCertificate(options.certificate)
    const chained = yield* Invoice.decode({
      ...invoice,
      ...(options.seller === undefined ? {} : { seller: options.seller }),
      icv: options.counter,
      pih: options.previousHash
    })
    const result = yield* Signature.sign({
      xml: Invoice.toXml(chained),
      certificate,
      key: localRef(key.privateKey, key.curve),
      ...(options.signingTime === undefined ? {} : { signingTime: options.signingTime })
    })
    return { invoice: chained, xml: result.xml, hash: result.hash, qr: result.qr }
  }).pipe(Effect.provide(layerLocal))

/** `sign` for plain Promises. */
export const signPromise = (invoice: Info, options: SignOptions): Promise<Signed> => Effect.runPromise(sign(invoice, options))
