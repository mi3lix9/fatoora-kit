/**
 * A4 bilingual (English left, Arabic right) invoice layout. Fields follow the
 * data dictionary's human-readable columns and ZATCA's sample PDFs: title, QR,
 * identifiers and dates, seller and buyer, lines, VAT breakdown, totals.
 */
import type { PDFImage } from "pdf-lib"
import type { Info, Line, Vat } from "../Invoice/Model.js"
import { ACCENT, type Align, BAND, BLACK, GREY, RULE, type Rgb, Sheet } from "./Canvas.js"
import {
  arabicAddressText,
  drawQr,
  flagLabels,
  idSchemeLabel,
  isZero,
  paymentLabel,
  trimQuantity,
  titleOf,
  vatCategoryLabel
} from "./Common.js"
import type { Label, Labels } from "./Labels.js"
import { isRtl, wrapText } from "./Text.js"
import type { ArabicOptions } from "./Types.js"

export const A4_WIDTH = 595.28
export const A4_HEIGHT = 841.89
const M = 32
const CW = A4_WIDTH - 2 * M
const BOTTOM = A4_HEIGHT - 50

const SIZE = 8.4
const LEAD = 11.2
const LABEL = 6.6

export interface A4Input {
  readonly info: Info
  readonly qr: string
  readonly labels: Labels
  readonly arabic: ArabicOptions
  readonly notes: ReadonlyArray<string>
  readonly logo: PDFImage | undefined
}

const joinPresent = (...parts: Array<string | undefined>): string =>
  parts.filter((p): p is string => p !== undefined && p.length > 0).join(" ")

const addressLines = (a: NonNullable<Info["seller"]>["address"] | NonNullable<Info["buyer"]>["address"]): string | undefined => {
  if (a === undefined) return undefined
  const lines = [
    joinPresent(a.street, a.building),
    joinPresent(a.district),
    joinPresent(a.city, a.postalCode),
    a.additionalNumber !== undefined ? `Additional No. ${a.additionalNumber}` : "",
    joinPresent(a.province, a.country)
  ].filter((l) => l.length > 0)
  return lines.length > 0 ? lines.join("\n") : undefined
}

const vatText = (vat: Vat): string => `${vat.rate}%`

/** Draw the whole invoice onto `sheet`, adding pages as needed. */
export const layoutA4 = (sheet: Sheet, input: A4Input): void => {
  const { info, labels, arabic } = input
  const faces = sheet.faces
  let y = M

  // ---- helpers ------------------------------------------------------------

  const ensure = (height: number) => {
    if (y + height > BOTTOM && y > M + 1) {
      sheet.newPage()
      y = M
    }
  }

  /** Run `draw` at the current y; if it overflows the page, redo it on a fresh page. */
  const place = (draw: (top: number) => number): number => {
    const start = sheet.ops.length
    const height = draw(y)
    if (y + height > BOTTOM && y > M + 1) {
      sheet.ops.splice(start)
      sheet.newPage()
      y = M
      const again = draw(y)
      y += again
      return again
    }
    y += height
    return height
  }

  const wrap = (text: string, width: number, size: number, bold = false) => wrapText(faces, text, width, size, bold)

  const labelPair = (label: Label, x: number, w: number, top: number, size = LABEL) => {
    sheet.text(label.en, x, top + size, { size, color: GREY, dir: "ltr" })
    sheet.text(label.ar, x + w, top + size, { size, color: GREY, align: "right", dir: "rtl" })
  }

  /** Text lines at (x, w); an RTL first strong character right-aligns the block. */
  const lines = (text: string, x: number, w: number, top: number, opts: { size?: number; bold?: boolean; align?: Align; lead?: number } = {}): number => {
    const size = opts.size ?? SIZE
    const lead = opts.lead ?? LEAD
    const rows = wrap(text, w, size, opts.bold)
    rows.forEach((row, i) => {
      const align = opts.align ?? (isRtl(row) ? "right" : "left")
      const ax = align === "right" ? x + w : align === "center" ? x + w / 2 : x
      sheet.text(row, ax, top + size + i * lead, { size, bold: opts.bold ?? false, align })
    })
    return rows.length * lead
  }

  /** A labelled value: label pair on top, English value left and optional Arabic value right. */
  const field = (label: Label, x: number, w: number, top: number, en: string | undefined, ar?: string, valueLabel?: Label): number => {
    labelPair(label, x, w, top)
    let h = 10
    if (valueLabel !== undefined) {
      const enH = lines(valueLabel.en, x, w / 2 - 4, top + h)
      const arH = lines(valueLabel.ar, x + w / 2 + 4, w / 2 - 4, top + h, { align: "right" })
      return h + Math.max(enH, arH) + 4
    }
    if (ar !== undefined && ar.length > 0) {
      const half = w / 2 - 4
      const enH = en !== undefined ? lines(en, x, half, top + h) : 0
      const arH = lines(ar, x + w / 2 + 4, half, top + h, { align: "right" })
      h += Math.max(enH, arH)
    } else if (en !== undefined) {
      h += lines(en, x, w, top + h)
    }
    return h + 4
  }

  // ---- header -------------------------------------------------------------

  if (input.logo !== undefined) {
    const maxW = 140
    const maxH = 44
    const scale = Math.min(maxW / input.logo.width, maxH / input.logo.height, 1)
    sheet.image(input.logo, M, y, input.logo.width * scale, input.logo.height * scale)
    y += input.logo.height * scale + 8
  }
  const title = titleOf(info, labels)
  sheet.text(title.en, M, y + 16, { size: 16, bold: true, color: ACCENT, dir: "ltr" })
  sheet.text(title.ar, A4_WIDTH - M, y + 16, { size: 16, bold: true, color: ACCENT, align: "right", dir: "rtl" })
  y += 24
  const flags = flagLabels(info, labels)
  if (flags.length > 0) {
    sheet.text(flags.map((f) => f.en).join("  ·  "), M, y + 7.5, { size: 7.5, color: GREY, dir: "ltr" })
    sheet.text(flags.map((f) => f.ar).join("  ·  "), A4_WIDTH - M, y + 7.5, { size: 7.5, color: GREY, align: "right", dir: "rtl" })
    y += 12
  }
  sheet.line(M, y + 2, A4_WIDTH - M, y + 2, ACCENT, 1)
  y += 10

  // ---- identifiers, dates and QR -----------------------------------------

  const QR = 104
  const metaW = CW - QR - 14
  const colW = (metaW - 14) / 2
  const sar = info.currency === "SAR"
  const cells: Array<(x: number, top: number) => number> = []
  const add = (label: Label, en: string | undefined, ar?: string, valueLabel?: Label) => {
    if (en === undefined && valueLabel === undefined) return
    cells.push((x, top) => field(label, x, colW, top, en, ar, valueLabel))
  }
  add(labels.invoiceNumber, info.number)
  add(labels.issueDate, `${info.issueDate}  ${info.issueTime}`)
  if (info.supplyDate !== undefined) add(labels.supplyDate, info.supplyDate)
  if (info.supplyPeriod !== undefined) add(labels.supplyPeriod, `${info.supplyPeriod.start}  –  ${info.supplyPeriod.end}`)
  add(labels.currency, sar ? info.currency : `${info.currency}  (1 ${info.currency} = ${info.exchangeRate} SAR)`)
  if (info.original.length > 0) {
    add(labels.originalInvoice, info.original.map((r) => joinPresent(r.number, r.issueDate !== undefined ? `(${r.issueDate})` : undefined)).join("\n"))
  }
  if (info.reason !== undefined) add(labels.reason, info.reason)
  for (const payment of info.payments) {
    add(labels.paymentMeans, undefined, undefined, paymentLabel(payment.means, labels))
    if (payment.account !== undefined) add(labels.paymentAccount, payment.account)
  }
  const terms = info.payments.find((payment) => payment.terms !== undefined)?.terms
  if (terms !== undefined) add(labels.paymentTerms, terms)
  if (info.orderReference !== undefined) add(labels.orderReference, info.orderReference)
  if (info.contractReference !== undefined) add(labels.contractReference, info.contractReference)

  place((top) => {
    let rowTop = top
    for (let i = 0; i < cells.length; i += 2) {
      const left = cells[i]!(M, rowTop)
      const right = cells[i + 1]?.(M + colW + 14, rowTop) ?? 0
      rowTop += Math.max(left, right) + 2
    }
    drawQr(sheet, input.qr, A4_WIDTH - M - QR, top + 2, QR)
    return Math.max(rowTop - top, QR + 6)
  })

  // ---- seller and buyer ---------------------------------------------------

  const partyBox = (
    x: number,
    w: number,
    top: number,
    title: Label,
    party: { name?: string | undefined; vat?: string | undefined; groupVat?: string | undefined; otherId?: { scheme: string; value: string } | undefined; address?: string | undefined },
    ar: { name?: string | undefined; address?: string | undefined }
  ): number => {
    const start = sheet.ops.length
    sheet.text(title.en, x + 6, top + 10, { size: 8, bold: true, dir: "ltr" })
    sheet.text(title.ar, x + w - 6, top + 10, { size: 8, bold: true, align: "right", dir: "rtl" })
    let h = 17
    const inner = w - 12
    if (party.name !== undefined || ar.name !== undefined) h += field(labels.name, x + 6, inner, top + h, party.name, ar.name)
    if (party.vat !== undefined) h += field(labels.vatNumber, x + 6, inner, top + h, party.vat)
    if (party.groupVat !== undefined) h += field(labels.groupVatNumber, x + 6, inner, top + h, party.groupVat)
    if (party.otherId !== undefined) {
      h += field(idSchemeLabel(party.otherId.scheme, labels), x + 6, inner, top + h, party.otherId.value)
    }
    if (party.address !== undefined || ar.address !== undefined) h += field(labels.address, x + 6, inner, top + h, party.address, ar.address)
    sheet.insert(start, { k: "rect", x, y: top, w, h, stroke: RULE, lw: 0.6 })
    sheet.insert(start + 1, { k: "rect", x, y: top, w, h: 14, fill: BAND })
    return h + 2
  }

  const sellerInfo = info.seller
  const buyerInfo = info.buyer
  const boxW = (CW - 12) / 2
  place((top) => {
    const hs = partyBox(
      M,
      boxW,
      top,
      labels.seller,
      {
        name: sellerInfo?.name,
        vat: sellerInfo?.vatNumber,
        groupVat: sellerInfo?.groupVatNumber,
        otherId: sellerInfo?.otherId ?? (sellerInfo?.crn !== undefined ? { scheme: "CRN", value: sellerInfo.crn } : undefined),
        address: addressLines(sellerInfo?.address)
      },
      { name: arabic.seller?.name, address: arabicAddressText(arabic.seller?.address) }
    )
    const hb = partyBox(
      M + boxW + 12,
      boxW,
      top,
      labels.buyer,
      {
        name: buyerInfo?.name,
        vat: buyerInfo?.vatNumber,
        otherId: buyerInfo?.otherId,
        address: addressLines(buyerInfo?.address)
      },
      { name: arabic.buyer?.name, address: arabicAddressText(arabic.buyer?.address) }
    )
    return Math.max(hs, hb) + 6
  })

  // ---- lines table --------------------------------------------------------

  type Col = { key: string; w: number; label: Label; align: Align }
  const cols: Array<Col> = [
    { key: "no", w: 20, label: { en: "#", ar: "" }, align: "center" },
    { key: "item", w: 171, label: labels.item, align: "left" },
    { key: "qty", w: 40, label: labels.quantity, align: "right" },
    { key: "price", w: 52, label: labels.unitPrice, align: "right" },
    { key: "disc", w: 44, label: labels.discount, align: "right" },
    { key: "taxable", w: 56, label: labels.taxableAmount, align: "right" },
    { key: "rate", w: 34, label: labels.vatRate, align: "right" },
    { key: "vat", w: 48, label: labels.vatAmount, align: "right" },
    { key: "total", w: 66.28, label: labels.total, align: "right" }
  ]
  const colX: Array<number> = []
  cols.reduce((x, c) => (colX.push(x), x + c.w), M)

  const tableHeader = (top: number): number => {
    const en = cols.map((c) => (c.label.en.length > 0 ? wrap(c.label.en, c.w - 4, 6.2, true) : []))
    const ar = cols.map((c) => (c.label.ar.length > 0 ? wrap(c.label.ar, c.w - 4, 6.2, true) : []))
    const rows = Math.max(...en.map((e, i) => e.length + ar[i]!.length))
    const h = rows * 7.6 + 7
    sheet.rect(M, top, CW, h, { fill: BAND })
    cols.forEach((c, i) => {
      const cx = colX[i]! + c.w / 2
      let line = 0
      for (const text of en[i]!) sheet.text(text, cx, top + 8 + 7.6 * line++, { size: 6.2, bold: true, align: "center", dir: "ltr" })
      for (const text of ar[i]!) sheet.text(text, cx, top + 8 + 7.6 * line++, { size: 6.2, bold: true, align: "center", dir: "rtl" })
    })
    return h
  }

  const lineRow = (top: number, line: Line): number => {
    const itemX = colX[1]! + 3
    const itemW = cols[1]!.w - 6
    const nameEn = wrap(line.name, itemW, SIZE)
    const arName = arabic.lines?.[line.id]
    const nameAr = arName !== undefined ? wrap(arName, itemW, SIZE) : []
    const subs: Array<string> = []
    if (line.sellerItemId !== undefined) subs.push(`Code: ${line.sellerItemId}`)
    if (line.prepayment !== undefined) subs.push(`${labels.prepaymentRef.en}: ${line.prepayment.number}`)
    if (line.charge !== undefined) subs.push(`${labels.charge.en}: ${line.charge.amount}`)
    const itemH = nameEn.length * LEAD + nameAr.length * LEAD + subs.length * 8.4
    const h = Math.max(itemH, LEAD + 8) + 5

    cols.forEach((c, i) => {
      const right = colX[i]! + c.w - 3
      const text = (s: string, dy: number, size = SIZE, color: Rgb = BLACK) =>
        sheet.text(s, c.align === "center" ? colX[i]! + c.w / 2 : right, top + 3 + size + dy, { size, align: c.align, color, dir: "ltr" })
      switch (c.key) {
        case "no":
          text(line.id, 0)
          break
        case "qty":
          text(trimQuantity(line.quantity), 0)
          text(line.unitCode, LEAD - 2, 6.2, GREY)
          break
        case "price":
          text(line.unitPrice, 0)
          break
        case "disc":
          text(line.allowance?.amount ?? "0.00", 0)
          break
        case "taxable":
          text(line.netAmount, 0)
          break
        case "rate":
          text(vatText(line.vat), 0)
          text(line.vat.category, LEAD - 2, 6.2, GREY)
          break
        case "vat":
          text(line.vatAmount, 0)
          break
        case "total":
          text(line.totalAmount, 0)
          break
      }
    })
    let ty = top + 3
    for (const row of nameEn) sheet.text(row, itemX, (ty += LEAD) - 2.6, { size: SIZE, dir: "auto" })
    for (const row of nameAr) sheet.text(row, itemX + itemW, (ty += LEAD) - 2.6, { size: SIZE, align: "right", dir: "rtl" })
    for (const row of subs) sheet.text(row, itemX, (ty += 8.4) - 1.6, { size: 6.4, color: GREY, dir: "auto" })
    sheet.line(M, top + h, M + CW, top + h, RULE, 0.4)
    return h
  }

  sheet.text(labels.lineItems.en, M, y + 8, { size: 8, bold: true, dir: "ltr" })
  sheet.text(labels.lineItems.ar, A4_WIDTH - M, y + 8, { size: 8, bold: true, align: "right", dir: "rtl" })
  y += 13
  // header goes right under the caption; keep the caption with the first rows
  ensure(60)
  y += tableHeader(y) + 1
  for (const line of info.lines) {
    const probe = sheet.ops.length
    const h = lineRow(y, line)
    if (y + h > BOTTOM) {
      sheet.ops.splice(probe)
      sheet.newPage()
      y = M
      y += tableHeader(y) + 1
      y += lineRow(y, line)
    } else {
      y += h
    }
  }
  y += 8

  // ---- document-level discounts and charges --------------------------------

  const adjustments = [
    ...info.allowances.map((a) => ({ label: labels.allowances, sign: "-", a })),
    ...info.charges.map((a) => ({ label: labels.charges, sign: "+", a }))
  ].filter(({ a }) => !isZero(a.amount))
  if (adjustments.length > 0) {
    place((top) => {
      let h = 0
      for (const { label, sign, a } of adjustments) {
        sheet.text(label.en, M, top + h + 8, { size: 7.2, color: GREY, dir: "ltr" })
        sheet.text(label.ar, A4_WIDTH - M - 150, top + h + 8, { size: 7.2, color: GREY, align: "right", dir: "rtl" })
        const reason = a.reason ?? a.reasonCode
        if (reason !== undefined) sheet.text(reason, M + 90, top + h + 8, { size: 7.2, dir: "auto" })
        sheet.text(`${sign}${a.amount}`, A4_WIDTH - M - 60, top + h + 8, { size: SIZE, align: "right", dir: "ltr" })
        sheet.text(vatText(a.vat), A4_WIDTH - M - 3, top + h + 8, { size: SIZE, align: "right", dir: "ltr" })
        h += 12
      }
      return h + 6
    })
  }

  // ---- VAT breakdown (left) and totals (right) ----------------------------

  const totalsW = 250
  const vatW = CW - totalsW - 14
  const vatCols = [
    { w: vatW - 32 - 65 - 60, label: labels.category },
    { w: 32, label: labels.vatRate },
    { w: 65, label: labels.taxableAmount },
    { w: 60, label: labels.vatAmount }
  ]

  const vatBlock = (top: number): number => {
    labelPair(labels.vatBreakdown, M, vatW, top, 7)
    let h = 11
    const head = vatCols.map((c) => [...wrap(c.label.en, c.w - 4, 6.2, true), ...wrap(c.label.ar, c.w - 4, 6.2, true)])
    const hh = Math.max(...head.map((r) => r.length)) * 7.6 + 6
    sheet.rect(M, top + h, vatW, hh, { fill: BAND })
    let x = M
    vatCols.forEach((c, i) => {
      head[i]!.forEach((t, j) => sheet.text(t, x + c.w / 2, top + h + 8 + j * 7.6, { size: 6.2, bold: true, align: "center", dir: j < wrap(c.label.en, c.w - 4, 6.2, true).length ? "ltr" : "rtl" }))
      x += c.w
    })
    h += hh
    for (const row of info.vatBreakdown) {
      const cat = vatCategoryLabel(row.vat.category, labels)
      const rowTop = top + h
      const c0 = vatCols[0]!.w
      sheet.text(`${row.vat.category}  ${cat.en}`, M + 3, rowTop + 10, { size: 7.4, dir: "ltr" })
      sheet.text(cat.ar, M + c0 - 3, rowTop + 10, { size: 7.4, align: "right", dir: "rtl" })
      let rh = 14
      const reason = [row.vat.exemptionCode, row.vat.exemptionReason].filter((s): s is string => s !== undefined).join(" · ")
      if (reason.length > 0) {
        const rows = wrap(reason, c0 - 6, 6.4)
        rows.forEach((t, i) => sheet.text(t, M + 3, rowTop + 18 + i * 8, { size: 6.4, color: GREY, dir: "auto" }))
        rh += rows.length * 8
      }
      let cx = M + c0
      const nums = [vatText(row.vat), row.taxableAmount, row.taxAmount]
      nums.forEach((n, i) => {
        const w = vatCols[i + 1]!.w
        sheet.text(n, cx + w - 3, rowTop + 10, { size: SIZE, align: "right", dir: "ltr" })
        cx += w
      })
      sheet.line(M, rowTop + rh, M + vatW, rowTop + rh, RULE, 0.4)
      h += rh
    }
    return h
  }

  const totalsBlock = (top: number): number => {
    const x = M + vatW + 14
    labelPair({ en: `${labels.totals.en} (${info.currency})`, ar: labels.totals.ar }, x, totalsW, top, 7)
    let h = 11
    const t = info.totals
    const rows: Array<{ label: Label; value: string; strong?: boolean; show: boolean }> = [
      { label: labels.lineExtension, value: t.lineExtension, show: true },
      { label: labels.allowanceTotal, value: t.allowances, show: !isZero(t.allowances) },
      { label: labels.chargeTotal, value: t.charges, show: !isZero(t.charges) },
      { label: labels.taxExclusive, value: t.taxExclusive, show: true },
      { label: labels.vatTotal, value: t.vat, show: true },
      { label: labels.vatTotalSar, value: t.vatInSar, show: !sar },
      { label: labels.taxInclusive, value: t.taxInclusive, strong: true, show: true },
      { label: labels.prepaid, value: t.prepaid, show: !isZero(t.prepaid) },
      { label: labels.rounding, value: t.rounding, show: !isZero(t.rounding) },
      { label: labels.payable, value: t.payable, strong: true, show: true }
    ]
    const amountW = 70
    const labelW = totalsW - amountW - 6
    for (const r of rows) {
      if (!r.show) continue
      const size = r.strong === true ? 8.2 : 7.4
      const bold = r.strong ?? false
      const enW = sheet.measure(r.label.en, size, bold, "ltr")
      const arW = sheet.measure(r.label.ar, size, bold, "rtl")
      const stacked = enW + arW + 8 > labelW
      const rh = stacked ? 21 : 13
      if (r.label === labels.payable) sheet.rect(x, top + h, totalsW, rh, { fill: BAND })
      sheet.text(r.label.en, x + 3, top + h + 9, { size, bold, dir: "ltr" })
      sheet.text(r.label.ar, x + labelW, top + h + (stacked ? 17 : 9), { size, bold, align: "right", dir: "rtl" })
      sheet.text(r.value, x + totalsW - 3, top + h + 9, { size: size + 0.4, bold: r.strong ?? false, align: "right", dir: "ltr" })
      sheet.line(x, top + h + rh, x + totalsW, top + h + rh, RULE, 0.4)
      h += rh
    }
    return h
  }

  place((top) => Math.max(vatBlock(top), totalsBlock(top)) + 8)

  // ---- notes ----------------------------------------------------------------

  if (input.notes.length > 0) {
    place((top) => {
      labelPair(labels.notes, M, CW, top, 7)
      let h = 11
      for (const note of input.notes) h += lines(note, M, CW, top + h, { size: 7.8 }) + 2
      return h + 4
    })
  }

  // ---- footer on every page -------------------------------------------------

  const total = sheet.pages.length
  const footerY = A4_HEIGHT - 26
  for (let i = 0; i < total; i++) {
    sheet.withPage(i, () => {
      sheet.line(M, footerY - 9, A4_WIDTH - M, footerY - 9, RULE, 0.5)
      const left = joinPresent(sellerInfo?.vatNumber !== undefined ? `${labels.vatShort.en} ${sellerInfo.vatNumber}` : undefined, `·  ${info.number}`)
      sheet.text(left, M, footerY, { size: 6.8, color: GREY, dir: "ltr" })
      const ar = `${labels.page.ar} ${i + 1} ${labels.of.ar} ${total}`
      const en = `${labels.page.en} ${i + 1} ${labels.of.en} ${total}`
      const arW = sheet.text(ar, A4_WIDTH - M, footerY, { size: 6.8, color: GREY, align: "right", dir: "rtl" })
      sheet.text(en, A4_WIDTH - M - arW - 12, footerY, { size: 6.8, color: GREY, align: "right", dir: "ltr" })
    })
  }
}
