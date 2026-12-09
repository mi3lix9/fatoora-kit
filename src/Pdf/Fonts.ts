/**
 * Font bytes for the PDF renderer. The bundled fonts (Noto Sans and Noto Naskh
 * Arabic, SIL OFL 1.1, see `assets/fonts/OFL.txt`) are read from disk relative
 * to this module. On runtimes without a file system, pass all four fonts.
 */
import { PdfError } from "../Errors.js"

/** TrueType bytes for the four faces the layout uses. */
export interface FontBytes {
  /** Latin, digits and punctuation. */
  readonly sans: Uint8Array
  readonly sansBold: Uint8Array
  /** Arabic script. Must also contain the space character. */
  readonly arabic: Uint8Array
  readonly arabicBold: Uint8Array
}

const FILES: Record<keyof FontBytes, string> = {
  sans: "NotoSans-Regular.ttf",
  sansBold: "NotoSans-Bold.ttf",
  arabic: "NotoNaskhArabic-Regular.ttf",
  arabicBold: "NotoNaskhArabic-Bold.ttf"
}

let defaults: Promise<FontBytes> | undefined

const readDefaults = async (): Promise<FontBytes> => {
  const { readFile } = await import("node:fs/promises")
  const read = async (file: string) => new Uint8Array(await readFile(new URL(`../../assets/fonts/${file}`, import.meta.url)))
  const [sans, sansBold, arabic, arabicBold] = await Promise.all([
    read(FILES.sans),
    read(FILES.sansBold),
    read(FILES.arabic),
    read(FILES.arabicBold)
  ])
  return { sans, sansBold, arabic, arabicBold }
}

/** Resolve the fonts to embed: caller overrides first, bundled files for the rest. */
export const resolveFonts = async (overrides: Partial<FontBytes> = {}): Promise<FontBytes> => {
  if (overrides.sans && overrides.sansBold && overrides.arabic && overrides.arabicBold) {
    return overrides as FontBytes
  }
  try {
    defaults ??= readDefaults()
    return { ...(await defaults), ...overrides }
  } catch (cause) {
    defaults = undefined
    throw new PdfError({
      reason: "Render",
      message: "Could not read the bundled fonts from assets/fonts. Pass all four fonts in options.fonts on runtimes without a file system.",
      cause
    })
  }
}
