/**
 * Thermal receipt layout (80 mm / 58 mm roll) for simplified invoices: one tall
 * page whose height is measured from the content.
 */
import type { PDFImage } from "pdf-lib"
import type { Info } from "../Invoice/Model.js"
import { ACCENT, type Align, GREY, RULE, Sheet } from "./Canvas.js"
import { arabicAddressText, drawQr, isZero, paymentLabel, titleOf, trimQuantity, vatCategoryLabel } from "./Common.js"
import type { Label, Labels } from "./Labels.js"
import { isRtl, wrapText } from "./Text.js"
import type { ArabicOptions } from "./Types.js"

const MM = 72 / 25.4

export const receiptWidth = (width: "80mm" | "58mm"): number => (width === "80mm" ? 80 : 58) * MM

export interface ReceiptInput {
  readonly info: Info
  readonly qr: string
  readonly labels: Labels
  readonly arabic: ArabicOptions
  readonly notes: ReadonlyArray<string>
  readonly logo: PDFImage | undefined
  readonly width: "80mm" | "58mm"
}

/** Draw the receipt and return the page height in points. */
export const layoutReceipt = (sheet: Sheet, input: ReceiptInput): number => {
  const { info, labels, arabic } = input
  const faces = sheet.faces
  const W = receiptWidth(input.width)
  const narrow = input.width === "58mm"
  const m = narrow ? 6 : 9
  const cw = W - 2 * m
  const size = narrow ? 6.6 : 7.4
  const lead = size + 2.6
  let y = m

  const centered = (text: string, opts: { size?: number; bold?: boolean; color?: readonly [number, number, number] } = {}) => {
    const s = opts.size ?? size
    for (const row of wrapText(faces, text, cw, s, opts.bold ?? false)) {
      sheet.text(row, W / 2, y + s, { size: s, bold: opts.bold ?? false, align: "center", color: opts.color ?? [0, 0, 0] })
      y += s + 2.6
    }
  }
  const rule = () => {
    y += 3
    sheet.line(m, y, W - m, y, RULE, 0.5)
    y += 5
  }
  /** Label left, value right; the Arabic label sits next to the value when it fits. */
  const row = (label: Label, value: string, opts: { bold?: boolean; size?: number; arabicLabel?: boolean } = {}) => {
    const s = opts.size ?? size
    const bold = opts.bold ?? false
    const valueW = sheet.measure(value, s, bold, "ltr")
    const enW = sheet.measure(label.en, s, bold, "ltr")
    const arW = sheet.measure(label.ar, s, bold, "rtl")
    sheet.text(label.en, m, y + s, { size: s, bold, dir: "ltr" })
    if (opts.arabicLabel !== false && enW + arW + valueW + 14 <= cw) {
      sheet.text(label.ar, W - m - valueW - 6, y + s, { size: s, bold, align: "right", color: GREY, dir: "rtl" })
    }
    sheet.text(value, W - m, y + s, { size: s, bold, align: "right", dir: "ltr" })
    y += s + 3
  }
  const left = (text: string, opts: { size?: number; color?: readonly [number, number, number]; align?: Align } = {}) => {
    const s = opts.size ?? size
    for (const r of wrapText(faces, text, cw, s)) {
      const align = opts.align ?? (isRtl(r) ? "right" : "left")
      sheet.text(r, align === "right" ? W - m : m, y + s, { size: s, align, color: opts.color ?? [0, 0, 0] })
      y += s + 2.2
    }
  }

  if (input.logo !== undefined) {
    const scale = Math.min((cw * 0.6) / input.logo.width, 36 / input.logo.height, 1)
    const w = input.logo.width * scale
    sheet.image(input.logo, (W - w) / 2, y, w, input.logo.height * scale)
    y += input.logo.height * scale + 5
  }
  const seller = info.seller
  if (seller !== undefined) {
    centered(seller.name, { size: size + 1.6, bold: true })
    if (arabic.seller?.name !== undefined) centered(arabic.seller.name, { size: size + 1.6, bold: true })
    centered(`${labels.vatShort.en} ${seller.vatNumber}`)
    centered(`${labels.vatShort.ar} ${seller.vatNumber}`)
    const a = seller.address
    centered([a.street, a.building, a.district, a.city, a.postalCode].filter((p): p is string => p !== undefined && p.length > 0).join(", "), { color: GREY })
    const arAddress = arabicAddressText(arabic.seller?.address)
    if (arAddress !== undefined) centered(arAddress.replace(/\n/g, "، "), { color: GREY })
  }
  rule()
  const title = titleOf(info, labels)
  centered(title.en, { size: size + 2.4, bold: true, color: ACCENT })
  centered(title.ar, { size: size + 2.4, bold: true, color: ACCENT })
  y += 2
  row(labels.invoiceNumber, info.number, { arabicLabel: false })
  row(labels.issueDate, `${info.issueDate} ${info.issueTime}`, { arabicLabel: false })
  for (const ref of info.original) row(labels.originalInvoice, ref.number, { arabicLabel: false })
  if (info.reason !== undefined) left(`${labels.reason.en}: ${info.reason}`, { color: GREY })
  if (info.buyer?.name !== undefined) left(`${labels.buyer.en}: ${info.buyer.name}`, { color: GREY })
  if (info.buyer?.vatNumber !== undefined) left(`${labels.vatShort.en}: ${info.buyer.vatNumber}`, { color: GREY })
  rule()

  for (const line of info.lines) {
    for (const r of wrapText(faces, line.name, cw, size, true)) {
      sheet.text(r, m, y + size, { size, bold: true })
      y += lead
    }
    const arName = arabic.lines?.[line.id]
    if (arName !== undefined) {
      for (const r of wrapText(faces, arName, cw, size, true)) {
        sheet.text(r, W - m, y + size, { size, bold: true, align: "right", dir: "rtl" })
        y += lead
      }
    }
    const detail = `${trimQuantity(line.quantity)} × ${line.unitPrice}   ${line.vat.rate}%`
    sheet.text(detail, m, y + size - 0.6, { size: size - 0.6, color: GREY, dir: "ltr" })
    sheet.text(line.totalAmount, W - m, y + size, { size, align: "right", dir: "ltr" })
    y += lead
    if (line.allowance !== undefined && !isZero(line.allowance.amount)) {
      sheet.text(`${labels.discount.en} -${line.allowance.amount}`, m, y + size - 0.6, { size: size - 0.6, color: GREY, dir: "ltr" })
      y += lead - 1
    }
    y += 1.5
  }
  rule()

  const t = info.totals
  row(labels.taxExclusive, t.taxExclusive)
  for (const b of info.vatBreakdown) {
    const cat = vatCategoryLabel(b.vat.category, labels)
    row({ en: `${cat.en} ${b.vat.rate}%`, ar: cat.ar }, b.taxAmount, { arabicLabel: !narrow })
    const why = [b.vat.exemptionCode, b.vat.exemptionReason].filter((s): s is string => s !== undefined).join(" · ")
    if (why.length > 0) left(why, { size: size - 1, color: GREY })
  }
  row(labels.taxInclusive, t.taxInclusive, { bold: true })
  if (!isZero(t.prepaid)) row(labels.prepaid, t.prepaid)
  if (!isZero(t.rounding)) row(labels.rounding, t.rounding)
  row(labels.payable, `${t.payable} ${info.currency}`, { bold: true, size: size + 1.4 })
  if (info.currency !== "SAR") row(labels.vatTotalSar, t.vatInSar)
  if (info.payments.length > 0) {
    row(labels.paymentMeans, info.payments.map((payment) => paymentLabel(payment.means, labels).en).join(", "), { arabicLabel: false })
  }
  rule()

  const qr = Math.min(cw, narrow ? 100 : 118)
  drawQr(sheet, input.qr, (W - qr) / 2, y, qr)
  y += qr + 6
  for (const note of input.notes) centered(note, { size: size - 0.4, color: GREY })
  return y + m
}
