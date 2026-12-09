/**
 * Bidirectional, Arabic-aware text measuring and wrapping on top of pdf-lib fonts.
 *
 * The pipeline per string: bidi-js resolves embedding levels, runs of equal level
 * are reordered into visual order, Arabic runs are shaped into presentation forms
 * with arabic-persian-reshaper, and each run gets the Arabic or the Latin face.
 * fontkit lays out each (already shaped) RTL run right to left, so runs are drawn
 * left to right in visual order.
 *
 * Why the reshaper and not fontkit's own Arabic shaping: with Noto Naskh Arabic,
 * fontkit's GSUB/GPOS path misplaces dots and marks (visible in renders), while
 * presentation forms render correctly.
 */
import bidiModule from "bidi-js"
import reshaper from "arabic-persian-reshaper"
import type { PDFFont } from "pdf-lib"

// bidi-js is CommonJS without a "type" field: Node hands us the factory itself,
// while TypeScript's NodeNext resolution types the default import as the namespace.
const bidiFactory = bidiModule as unknown as typeof import("bidi-js").default
const bidi = bidiFactory()

/** The four embedded faces. */
export interface Faces {
  readonly sans: PDFFont
  readonly sansBold: PDFFont
  readonly arabic: PDFFont
  readonly arabicBold: PDFFont
}

/** One drawable run in visual order. */
export interface Piece {
  readonly text: string
  readonly font: PDFFont
  readonly width: number
}

export type Direction = "ltr" | "rtl" | "auto"

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/

const ARABIC_FACE = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿\s]/
const ARABIC_SEGMENT = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿\s]+|[^؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿\s]+/g

/** True when the text contains any Arabic-script character. */
export const hasArabic = (text: string): boolean => ARABIC.test(text)

/** True when the first strong character of the text is right-to-left. */
export const isRtl = (text: string): boolean => {
  if (text.length === 0) return false
  const { paragraphs } = bidi.getEmbeddingLevels(text)
  return (paragraphs[0]?.level ?? 0) % 2 === 1
}

interface Run {
  text: string
  level: number
}

const toRuns = (text: string, dir: Direction): Array<Run> => {
  const { levels } = bidi.getEmbeddingLevels(text, dir === "auto" ? undefined : dir)
  const mirrored = bidi.getMirroredCharactersMap(text, levels)
  const runs: Array<Run> = []
  for (let i = 0; i < text.length; i++) {
    const level = levels[i] ?? 0
    const ch = mirrored.get(i) ?? text[i]!
    const last = runs[runs.length - 1]
    if (last !== undefined && last.level === level) last.text += ch
    else runs.push({ text: ch, level })
  }
  // UAX #9 rule L2: reverse every maximal sequence of runs at or above each level,
  // from the highest level down to the lowest odd level.
  const max = runs.reduce((m, r) => Math.max(m, r.level), 0)
  const minOdd = runs.reduce((m, r) => (r.level % 2 === 1 ? Math.min(m, r.level) : m), Infinity)
  for (let level = max; level >= minOdd && level > 0; level--) {
    for (let i = 0; i < runs.length; i++) {
      if (runs[i]!.level < level) continue
      let j = i
      while (j + 1 < runs.length && runs[j + 1]!.level >= level) j++
      const slice = runs.slice(i, j + 1).reverse()
      runs.splice(i, slice.length, ...slice)
      i = j
    }
  }
  return runs
}

/** Lay a string out into visual-order pieces with measured widths. */
export const layoutText = (
  faces: Faces,
  text: string,
  size: number,
  bold = false,
  dir: Direction = "auto"
): Array<Piece> => {
  if (text.length === 0) return []
  const latin = bold ? faces.sansBold : faces.sans
  const naskh = bold ? faces.arabicBold : faces.arabic
  const piece = (shown: string, font: PDFFont): Piece => ({ text: shown, font, width: font.widthOfTextAtSize(shown, size) })
  return toRuns(text, dir).flatMap((run): Array<Piece> => {
    if (run.level % 2 === 0 || !hasArabic(run.text)) return [piece(run.text, latin)]
    // Right-to-left run: Arabic script and spaces use the Arabic face, anything else
    // (|, (, %, ...) the Latin face, because the Arabic face lacks those glyphs and
    // PDF/A forbids references to .notdef. Segments are emitted in visual order.
    const segments = run.text.match(ARABIC_SEGMENT) ?? [run.text]
    return segments
      .reverse()
      .map((seg) => (ARABIC_FACE.test(seg[0]!) ? piece(reshaper.ArabicShaper.convertArabic(seg), naskh) : piece(seg, latin)))
  })
}

/** Total advance width of a string. */
export const textWidth = (faces: Faces, text: string, size: number, bold = false, dir: Direction = "auto"): number =>
  layoutText(faces, text, size, bold, dir).reduce((sum, p) => sum + p.width, 0)

/** Greedy word wrap. Words wider than the box are broken by character. */
export const wrapText = (
  faces: Faces,
  text: string,
  maxWidth: number,
  size: number,
  bold = false,
  dir: Direction = "auto"
): Array<string> => {
  const width = (s: string) => textWidth(faces, s, size, bold, dir)
  const lines: Array<string> = []
  for (const paragraph of text.split(/\r?\n/)) {
    let line = ""
    for (const word of paragraph.split(/\s+/).filter((w) => w.length > 0)) {
      const candidate = line.length === 0 ? word : `${line} ${word}`
      if (width(candidate) <= maxWidth) {
        line = candidate
        continue
      }
      if (line.length > 0) lines.push(line)
      line = word
      while (width(line) > maxWidth && line.length > 1) {
        let cut = line.length - 1
        while (cut > 1 && width(line.slice(0, cut)) > maxWidth) cut--
        lines.push(line.slice(0, cut))
        line = line.slice(cut)
      }
    }
    lines.push(line)
  }
  return lines
}
