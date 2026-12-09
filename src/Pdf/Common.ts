import qrcode from "qrcode-generator"
import { PDFDocument, type PDFImage } from "pdf-lib"
import { DateTime, Option } from "effect"
import { PdfError } from "../Errors.js"
import type { Info } from "../Invoice/Model.js"
import { type Sheet } from "./Canvas.js"
import type { Label, Labels } from "./Labels.js"
import type { ArabicAddress, PdfInput, Source } from "./Types.js"

/** Pull the QR payload (BR-KSA-27 reference with ID "QR") out of invoice XML. */
const qrFromXml = (xml: string): string | undefined =>
  /<cbc:ID>\s*QR\s*<\/cbc:ID>[\s\S]*?<cbc:EmbeddedDocumentBinaryObject[^>]*>\s*([^<\s]+)\s*</.exec(xml)?.[1]

const notSigned = (message: string) => new PdfError({ reason: "NotSigned", message })

/** Decide what to print and what to embed. Standard invoices need the cleared XML. */
export const resolveSource = (input: PdfInput): Source => {
  const signed = "signed" in input ? input.signed : input
  const submitted = "signed" in input ? input.submitted : undefined
  const info = signed.invoice
  if (info.kind === "simplified") return { info, xml: signed.xml, qr: signed.qr }
  if (submitted?.clearedXml === undefined) {
    throw notSigned(
      "A standard invoice's PDF must embed the XML ZATCA returned. Clear it first (egs.clear) and pass { signed, submitted } with submitted.clearedXml."
    )
  }
  const qr = submitted.clearedQr ?? qrFromXml(submitted.clearedXml)
  if (qr === undefined) throw notSigned("The cleared XML has no QR code (AdditionalDocumentReference ID QR).")
  return { info, xml: submitted.clearedXml, qr }
}

/** Filesystem-safe name of the embedded XML: `<invoice number>.xml`. */
export const attachmentName = (info: Info): string => `${info.number.replace(/[^A-Za-z0-9._-]+/g, "_")}.xml`

/** The invoice issue instant, as the `Date` pdf-lib takes. Issue times are Saudi local time (UTC+3). */
export const issueInstant = (info: Info): Date => {
  const instant = DateTime.make(`${info.issueDate}T${info.issueTime}+03:00`)
  if (Option.isNone(instant)) {
    throw new PdfError({ reason: "Render", message: `Invalid issue date/time: ${info.issueDate} ${info.issueTime}` })
  }
  return DateTime.toDateUtc(instant.value)
}

/** Embed a PNG or JPEG logo. */
export const embedLogo = async (doc: PDFDocument, bytes: Uint8Array): Promise<PDFImage> => {
  const png = bytes[0] === 0x89 && bytes[1] === 0x50
  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8
  if (!png && !jpg) throw new PdfError({ reason: "Render", message: "options.logo must be PNG or JPEG bytes." })
  return png ? doc.embedPng(bytes) : doc.embedJpg(bytes)
}

export const titleOf = (info: Info, labels: Labels): Label => {
  if (info.type === "credit-note") return labels.creditNote
  if (info.type === "debit-note") return labels.debitNote
  if (info.flags.selfBilled) return labels.selfBilledInvoice
  return info.kind === "simplified" ? labels.simplifiedInvoice : labels.taxInvoice
}

/** Flags worth printing under the title. */
export const flagLabels = (info: Info, labels: Labels): Array<Label> => {
  const out: Array<Label> = []
  if (info.type === "prepayment") out.push(labels.prepayment)
  if (info.flags.export) out.push(labels.export)
  if (info.flags.summary) out.push(labels.summary)
  if (info.flags.nominal) out.push(labels.nominal)
  if (info.flags.thirdParty) out.push(labels.thirdParty)
  return out
}

export const paymentLabel = (means: NonNullable<Info["payment"]>["means"], labels: Labels): Label => {
  switch (means) {
    case "cash":
      return labels.cash
    case "credit":
      return labels.credit
    case "bank-transfer":
      return labels.bankTransfer
    case "card":
      return labels.card
    case "other":
      return labels.other
  }
}

export const vatCategoryLabel = (category: "S" | "Z" | "E" | "O", labels: Labels): Label => {
  switch (category) {
    case "S":
      return labels.vatStandard
    case "Z":
      return labels.vatZero
    case "E":
      return labels.vatExempt
    case "O":
      return labels.vatOutOfScope
  }
}

export const idSchemeLabel = (scheme: string, labels: Labels): Label =>
  (labels as Record<string, Label>)[`id${scheme}`] ?? labels.idOTH

/** "33.000000" -> "33", "2.500000" -> "2.5". */
export const trimQuantity = (q: string): string => (q.includes(".") ? q.replace(/0+$/, "").replace(/\.$/, "") : q)

/** True when a decimal string is zero ("0", "0.00", "-0.00"). */
export const isZero = (amount: string): boolean => /^-?0+(\.0+)?$/.test(amount)

export const arabicAddressText = (address: string | ArabicAddress | undefined): string | undefined => {
  if (address === undefined) return undefined
  if (typeof address === "string") return address
  const parts = [address.street, address.district, address.city, address.province].filter(
    (p): p is string => p !== undefined && p.length > 0
  )
  return parts.length > 0 ? parts.join("\n") : undefined
}

/** Draw a QR code as vector modules inside the square at (x, y). Quiet zone is not drawn. */
export const drawQr = (sheet: Sheet, payload: string, x: number, y: number, size: number): void => {
  const qr = qrcode(0, "M")
  qr.addData(payload, "Byte")
  qr.make()
  const n = qr.getModuleCount()
  const cell = size / n
  for (let row = 0; row < n; row++) {
    let col = 0
    while (col < n) {
      if (!qr.isDark(row, col)) {
        col++
        continue
      }
      let end = col
      while (end + 1 < n && qr.isDark(row, end + 1)) end++
      sheet.rect(x + col * cell, y + row * cell, (end - col + 1) * cell, cell, { fill: [0, 0, 0] })
      col = end + 1
    }
  }
}
