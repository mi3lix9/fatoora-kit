import fontkit from "@pdf-lib/fontkit"
import { PDFDocument } from "pdf-lib"
import { A4_HEIGHT, A4_WIDTH, layoutA4 } from "./A4.js"
import { paint, Sheet } from "./Canvas.js"
import { attachmentName, embedLogo, issueInstant, titleOf } from "./Common.js"
import { resolveFonts } from "./Fonts.js"
import { loadIcc } from "./Icc.js"
import { resolveLabels } from "./Labels.js"
import { finalizePdfA } from "./PdfA.js"
import { layoutReceipt, receiptWidth } from "./Receipt.js"
import type { Faces } from "./Text.js"
import type { MakeOptions, ReceiptOptions, Source } from "./Types.js"

const setup = async (options: MakeOptions) => {
  const doc = await PDFDocument.create({ updateMetadata: false })
  doc.registerFontkit(fontkit)
  const bytes = await resolveFonts(options.fonts)
  const [sans, sansBold, arabic, arabicBold] = await Promise.all([
    doc.embedFont(bytes.sans, { subset: true }),
    doc.embedFont(bytes.sansBold, { subset: true }),
    doc.embedFont(bytes.arabic, { subset: true }),
    doc.embedFont(bytes.arabicBold, { subset: true })
  ])
  const faces: Faces = { sans, sansBold, arabic, arabicBold }
  const logo = options.logo !== undefined ? await embedLogo(doc, options.logo) : undefined
  const notes = options.notes === undefined ? [] : typeof options.notes === "string" ? [options.notes] : [...options.notes]
  return { doc, faces, logo, notes, labels: resolveLabels(options.labels), arabic: options.arabic ?? {} }
}

const finish = async (doc: PDFDocument, src: Source, titleEn: string): Promise<Uint8Array> =>
  finalizePdfA(
    doc,
    {
      title: `${titleEn} ${src.info.number}`,
      author: src.info.seller?.name ?? "zatca-effect",
      subject: `ZATCA e-invoice ${src.info.number}`,
      date: issueInstant(src.info),
      lang: "en"
    },
    { name: attachmentName(src.info), bytes: new TextEncoder().encode(src.xml), description: "ZATCA e-invoice XML" },
    await loadIcc()
  )

/** Render the A4 PDF/A-3b for a resolved source. */
export const renderA4 = async (src: Source, options: MakeOptions): Promise<Uint8Array> => {
  const { doc, faces, logo, notes, labels, arabic } = await setup(options)
  const sheet = new Sheet(faces)
  layoutA4(sheet, { info: src.info, qr: src.qr, labels, arabic, notes, logo })
  paint(doc, sheet, A4_WIDTH, [A4_HEIGHT])
  return finish(doc, src, titleOf(src.info, labels).en)
}

/** Render the thermal receipt PDF/A-3b for a resolved simplified source. */
export const renderReceipt = async (src: Source, options: ReceiptOptions): Promise<Uint8Array> => {
  const { doc, faces, logo, notes, labels, arabic } = await setup(options)
  const sheet = new Sheet(faces)
  const height = layoutReceipt(sheet, { info: src.info, qr: src.qr, labels, arabic, notes, logo, width: options.width })
  paint(doc, sheet, receiptWidth(options.width), [height])
  return finish(doc, src, titleOf(src.info, labels).en)
}
