/**
 * The checks `egs.check` adds to the XML validation: QR, SIGNATURE and PIH,
 * built on slice A (`Qr.verify`, `Signature.verify`) and the invoice chain
 * fields. Each is a `Stage` so `Validation.validate({ extraStages })` can run it.
 *
 * Issue codes are the official SDK's (R3.4.8): QR `QRCODE_INVALID`, `sellerName`,
 * `hashedXml`, ...; SIGNATURE `invoiceSignedDataDigestValue`, `signatureValue`, ...;
 * PIH `KSA-13`. `test/validation/stages.test.ts` compares every stage with the SDK's
 * result on 21 tampered invoices.
 *
 * Stricter than the SDK on purpose: the SDK runs QR and SIGNATURE only on simplified
 * invoices (`InvoiceTypeCode/@name` starting `02`), while `egs.check` runs them on every
 * invoice this library signed, standard ones too, because a broken signature there is
 * rejected by clearance. The SDK also compares the PIH with one configured value; here
 * it is compared with the previous invoice's hash (`previousHash`) or the chain head.
 */
import { Effect } from "effect"
import { INITIAL_PIH } from "./Record.js"
import type { Issue, IssueCategory } from "../Errors.js"
import * as Qr from "../Qr/index.js"
import * as Signature from "../Signature.js"
import * as Hash from "../Hash.js"
import { NS } from "../Hash.js"
import type { XmlDocument, XmlElement } from "../Xml/index.js"

/** One extra validation stage: runs on the parsed document and its text, returns the issues it found. */
export interface Stage {
  readonly name: IssueCategory
  readonly run: (doc: XmlDocument, xml: string) => Effect.Effect<ReadonlyArray<Issue>>
}

const error = (category: IssueCategory, code: string, message: string, fix?: string): Issue => ({
  code,
  category,
  severity: "error",
  message,
  ...(fix === undefined ? {} : { fix })
})

const children = (parent: XmlElement, ns: string, local: string): Array<XmlElement> => {
  const out: Array<XmlElement> = []
  for (let c = parent.firstChild; c !== null; c = c.nextSibling) {
    if (c.nodeType === 1 && (c as XmlElement).namespaceURI === ns && (c as XmlElement).localName === local) out.push(c as XmlElement)
  }
  return out
}

const text = (el: XmlElement | undefined): string | undefined => {
  const value = el?.textContent?.trim()
  return value === undefined || value === "" ? undefined : value
}

/** The ICV counter and the PIH written in the invoice XML (`AdditionalDocumentReference` ids `ICV` and `PIH`). */
const chainFields = (doc: XmlDocument): { readonly icv?: string; readonly pih?: string } => {
  const root = doc.documentElement as XmlElement
  let icv: string | undefined
  let pih: string | undefined
  for (const ref of children(root, NS.cac, "AdditionalDocumentReference")) {
    const id = text(children(ref, NS.cbc, "ID")[0])
    if (id === "ICV") icv = text(children(ref, NS.cbc, "UUID")[0])
    if (id === "PIH") {
      const attachment = children(ref, NS.cac, "Attachment")[0]
      pih = attachment === undefined ? undefined : text(children(attachment, NS.cbc, "EmbeddedDocumentBinaryObject")[0])
    }
  }
  return { ...(icv === undefined ? {} : { icv }), ...(pih === undefined ? {} : { pih }) }
}

/**
 * QR issues: the QR embedded in the XML must be present and consistent with the
 * invoice (tags 1-5 equal the fields, tag 6 the hash, tag 7 the signature value).
 */
export const qrIssues = (doc: XmlDocument, xml: string): Effect.Effect<ReadonlyArray<Issue>> => {
  const embedded = Qr.embeddedQr(doc)
  if (embedded === undefined || embedded === "") {
    return Effect.succeed([
      error("QR", "QRCODE_INVALID", "The invoice has no QR code (AdditionalDocumentReference ID QR)", "Sign the invoice with egs.sign")
    ])
  }
  return Qr.verify(embedded, xml).pipe(
    Effect.catchTag("XmlError", (e) => Effect.succeed([error("QR", "QRCODE_INVALID", e.message)]))
  )
}

/** SIGNATURE issues from `Signature.verify` (digests, ECDSA value, certificate claims). */
export const signatureIssues = (xml: string): Effect.Effect<ReadonlyArray<Issue>> =>
  Signature.verify(xml).pipe(
    Effect.catchTag("XmlError", (e) => Effect.succeed([error("SIGNATURE", "SIGNATURE-INVALID", e.message)]))
  )

/** What `pihIssues` knows about the chain. */
export interface PihExpectation {
  /** The hash the previous invoice must have, when known. */
  readonly previousHash?: string
  /** The device's chain head, to cross-check a stored invoice against. */
  readonly head?: { readonly icv: number; readonly hash: string }
  /** The invoice's own hash (`Signed.hash`), compared with the head when the ICV equals the head's. */
  readonly hash?: string
}

/**
 * PIH issues: the ICV and PIH are present and well formed (a missing or wrong PIH is
 * `KSA-13`, the SDK's code; ICV problems have no SDK code); PIH equals the
 * previous hash when it is known (an explicit `previousHash`, or the initial
 * PIH for ICV 1); and the invoice does not claim an ICV beyond the device's
 * chain head, nor the head's ICV with a different hash.
 */
export const pihIssues = (doc: XmlDocument, expected: PihExpectation = {}): ReadonlyArray<Issue> => {
  const { icv, pih } = chainFields(doc)
  const out: Array<Issue> = []
  if (icv === undefined || !/^\d+$/.test(icv) || Number(icv) < 1) {
    out.push(error("PIH", "ICV-INVALID", `The invoice counter (ICV) is ${icv === undefined ? "missing" : `"${icv}"`}`, "Sign through egs.sign, which sets ICV = previous + 1"))
  }
  if (pih === undefined) {
    out.push(error("PIH", "KSA-13", "The invoice has no previous invoice hash (PIH)", "Sign through egs.sign, which sets PIH = previous hash"))
    return out
  }
  const number = icv !== undefined && /^\d+$/.test(icv) ? Number(icv) : undefined
  const previous = expected.previousHash ?? (number === 1 ? INITIAL_PIH : undefined)
  if (previous !== undefined && pih !== previous) {
    out.push(error("PIH", "KSA-13", `The PIH is ${pih} but the previous invoice's hash is ${previous}`, "Sign the invoice again so it chains onto the previous one"))
  }
  if (expected.head !== undefined && number !== undefined) {
    if (number > expected.head.icv) {
      out.push(error("PIH", "ICV-AHEAD", `The invoice has ICV ${number} but this EGS's chain is at ${expected.head.icv}`, "This invoice was not signed by this EGS state; check the EGS id and the store"))
    } else if (number === expected.head.icv && expected.hash !== undefined && expected.hash !== expected.head.hash) {
      out.push(error("PIH", "PIH-HEAD-HASH", `ICV ${number} is the chain head but its hash differs from the head's hash`, "The invoice was altered or re-signed after it entered the chain"))
    }
  }
  return out
}

/** The QR stage. */
export const qrStage: Stage = { name: "QR", run: (doc, xml) => qrIssues(doc, xml) }

/** The SIGNATURE stage. */
export const signatureStage: Stage = { name: "SIGNATURE", run: (_doc, xml) => signatureIssues(xml) }

/** The PIH stage for the given expectation. */
export const pihStage = (expected: PihExpectation = {}): Stage => ({
  name: "PIH",
  run: (doc) => Effect.succeed(pihIssues(doc, expected))
})

/**
 * Cross-check the fields a `Signed` carries next to its XML: `hash` must be
 * the XML's invoice hash and `qr` the QR embedded in it, otherwise a submission
 * would send one invoice's hash with another's body.
 */
export const carriedStage = (signed: { readonly hash: string; readonly qr: string }): Stage => ({
  name: "SIGNATURE",
  run: (doc, xml) =>
    Effect.gen(function*() {
      const out: Array<Issue> = []
      const actual = yield* Hash.invoice(xml).pipe(Effect.orElseSucceed(() => undefined))
      if (actual !== undefined && actual !== signed.hash) {
        out.push(error("SIGNATURE", "SIGNATURE-HASH-FIELD", `Signed.hash is ${signed.hash} but the XML hashes to ${actual}`, "Do not edit Signed.xml or Signed.hash; sign the invoice again"))
      }
      const embedded = Qr.embeddedQr(doc)
      if (embedded !== undefined && embedded !== signed.qr) {
        out.push(error("QR", "QR-MISMATCH", "Signed.qr differs from the QR embedded in the XML", "Use the QR from the same Signed value"))
      }
      return out
    })
})
