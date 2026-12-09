/**
 * A recorded drawing surface. Layout code appends operations to pages with y
 * measured from the top; `paint` replays them onto pdf-lib pages. Recording first
 * lets the receipt layout learn its final height, and lets boxes draw their
 * background after their content has been measured.
 */
import { PDFDocument, PDFImage, rgb } from "pdf-lib"
import { type Direction, type Faces, layoutText, type Piece } from "./Text.js"

export type Rgb = readonly [number, number, number]

export const BLACK: Rgb = [0, 0, 0]
export const GREY: Rgb = [0.38, 0.38, 0.38]
export const RULE: Rgb = [0.72, 0.72, 0.72]
export const BAND: Rgb = [0.93, 0.94, 0.95]
export const ACCENT: Rgb = [0.1, 0.32, 0.27]

export type Op =
  | { readonly k: "text"; readonly x: number; readonly y: number; readonly pieces: ReadonlyArray<Piece>; readonly size: number; readonly color: Rgb }
  | { readonly k: "rect"; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly fill?: Rgb; readonly stroke?: Rgb; readonly lw?: number }
  | { readonly k: "line"; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly lw: number; readonly color: Rgb }
  | { readonly k: "image"; readonly img: PDFImage; readonly x: number; readonly y: number; readonly w: number; readonly h: number }

export type Align = "left" | "right" | "center"

export class Sheet {
  readonly pages: Array<Array<Op>> = [[]]
  private current = 0

  constructor(readonly faces: Faces) {}

  /** Operations of the page being drawn. */
  get ops(): Array<Op> {
    return this.pages[this.current]!
  }

  get pageIndex(): number {
    return this.current
  }

  newPage(): void {
    this.pages.push([])
    this.current = this.pages.length - 1
  }

  /** Draw onto an earlier page (headers and footers), then return to the current one. */
  withPage<T>(index: number, fn: () => T): T {
    const saved = this.current
    this.current = index
    try {
      return fn()
    } finally {
      this.current = saved
    }
  }

  /** Width a string would take, without drawing it. */
  measure(str: string, size: number, bold = false, dir: Direction = "auto"): number {
    return layoutText(this.faces, str, size, bold, dir).reduce((s, p) => s + p.width, 0)
  }

  push(op: Op): void {
    this.ops.push(op)
  }

  /** Insert an operation at an earlier position of the current page (for backgrounds). */
  insert(index: number, op: Op): void {
    this.ops.splice(index, 0, op)
  }

  /**
   * Draw a string. `x` is the left edge, right edge or centre depending on `align`.
   * Returns the drawn width.
   */
  text(
    str: string,
    x: number,
    baseline: number,
    opts: { size: number; bold?: boolean; align?: Align; color?: Rgb; dir?: Direction }
  ): number {
    const pieces = layoutText(this.faces, str, opts.size, opts.bold ?? false, opts.dir ?? "auto")
    const width = pieces.reduce((s, p) => s + p.width, 0)
    const left = opts.align === "right" ? x - width : opts.align === "center" ? x - width / 2 : x
    this.push({ k: "text", x: left, y: baseline, pieces, size: opts.size, color: opts.color ?? BLACK })
    return width
  }

  rect(x: number, y: number, w: number, h: number, style: { fill?: Rgb; stroke?: Rgb; lw?: number } = {}): void {
    this.push({ k: "rect", x, y, w, h, ...style })
  }

  line(x1: number, y1: number, x2: number, y2: number, color: Rgb = RULE, lw = 0.5): void {
    this.push({ k: "line", x1, y1, x2, y2, lw, color })
  }

  image(img: PDFImage, x: number, y: number, w: number, h: number): void {
    this.push({ k: "image", img, x, y, w, h })
  }
}

/** Replay recorded pages onto the document. `heights` gives each page's height in points. */
export const paint = (doc: PDFDocument, sheet: Sheet, width: number, heights: ReadonlyArray<number>): void => {
  sheet.pages.forEach((ops, index) => {
    const height = heights[index] ?? heights[heights.length - 1]!
    const page = doc.addPage([width, height])
    const color = (c: Rgb) => rgb(c[0], c[1], c[2])
    for (const op of ops) {
      switch (op.k) {
        case "text": {
          let x = op.x
          for (const piece of op.pieces) {
            if (piece.text.trim().length > 0) {
              page.drawText(piece.text, { x, y: height - op.y, size: op.size, font: piece.font, color: color(op.color) })
            }
            x += piece.width
          }
          break
        }
        case "rect":
          page.drawRectangle({
            x: op.x,
            y: height - op.y - op.h,
            width: op.w,
            height: op.h,
            ...(op.fill ? { color: color(op.fill) } : {}),
            ...(op.stroke ? { borderColor: color(op.stroke), borderWidth: op.lw ?? 0.5 } : {})
          })
          break
        case "line":
          page.drawLine({
            start: { x: op.x1, y: height - op.y1 },
            end: { x: op.x2, y: height - op.y2 },
            thickness: op.lw,
            color: color(op.color)
          })
          break
        case "image":
          page.drawImage(op.img, { x: op.x, y: height - op.y - op.h, width: op.w, height: op.h })
          break
      }
    }
  })
}
