/**
 * VAT category helpers: `Vat.standard`, `Vat.zero(code)`, `Vat.exempt(code)` and
 * `Vat.outOfScope(reason)`. Each returns the `Vat` shape used by invoice lines,
 * allowances, charges and prepayments.
 */
import type { ExemptionCode, Vat } from "./Invoice/Model.js"

/** VATEX codes that mark a zero-rated (`Z`) supply. */
export type ZeroCode = Extract<
  ExemptionCode,
  | "VATEX-SA-32" | "VATEX-SA-33" | "VATEX-SA-34-1" | "VATEX-SA-34-2" | "VATEX-SA-34-3" | "VATEX-SA-34-4"
  | "VATEX-SA-34-5" | "VATEX-SA-35" | "VATEX-SA-36" | "VATEX-SA-EDU" | "VATEX-SA-HEA" | "VATEX-SA-MLTRY"
>

/** VATEX codes that mark an exempt (`E`) supply. */
export type ExemptCode = Extract<ExemptionCode, "VATEX-SA-29" | "VATEX-SA-29-7" | "VATEX-SA-30">

/** Official reason text (English | Arabic) per VATEX code, XML standard §11.2.4. */
export const reasonText: Readonly<Record<ExemptionCode, string>> = {
  "VATEX-SA-29": "Financial services mentioned in Article 29 of the VAT Regulations | الخدمات المالية",
  "VATEX-SA-29-7": "Life insurance services mentioned in Article 29 of the VAT Regulations | عقد تأمين على الحياة",
  "VATEX-SA-30": "Real estate transactions mentioned in Article 30 of the VAT Regulations | التوريدات العقارية المعفاة من الضريبة",
  "VATEX-SA-32": "Export of goods | صادرات السلع من المملكة",
  "VATEX-SA-33": "Export of services | صادرات الخدمات من المملكة",
  "VATEX-SA-34-1": "The international transport of Goods | النقل الدولي للسلع",
  "VATEX-SA-34-2": "international transport of passengers | النقل الدولي للركاب",
  "VATEX-SA-34-3":
    "services directly connected and incidental to a Supply of international passenger transport | الخدمات المرتبطة مباشرة أو عرضياً بتوريد النقل الدولي للركاب",
  "VATEX-SA-34-4": "Supply of a qualifying means of transport | توريد وسائل النقل المؤهلة",
  "VATEX-SA-34-5":
    "Any services relating to Goods or passenger transportation, as defined in article twenty five of these Regulations | الخدمات ذات الصلة بنقل السلع أو الركاب، وفقاً للتعريف الوارد بالمادة الخامسة والعشرين من اللائحة التنفيذية لنظام ضريبة القيمة المضافة",
  "VATEX-SA-35": "Medicines and medical equipment | الأدوية والمعدات الطبية",
  "VATEX-SA-36": "Qualifying metals | المعادن المؤهلة",
  "VATEX-SA-EDU": "Private education to citizen | الخدمات التعليمية الخاصة للمواطنين",
  "VATEX-SA-HEA": "Private healthcare to citizen | الخدمات الصحية الخاصة للمواطنين",
  "VATEX-SA-MLTRY": "supply of qualified military goods | توريد السلع العسكرية المؤهلة",
  "VATEX-SA-OOS": "Services outside scope of tax / Not subject to VAT | التوريدات الغير خاضعة للضريبة"
}

/** The VAT category each VATEX code belongs to. */
export const categoryOfCode: Readonly<Record<ExemptionCode, "Z" | "E" | "O">> = {
  "VATEX-SA-29": "E",
  "VATEX-SA-29-7": "E",
  "VATEX-SA-30": "E",
  "VATEX-SA-32": "Z",
  "VATEX-SA-33": "Z",
  "VATEX-SA-34-1": "Z",
  "VATEX-SA-34-2": "Z",
  "VATEX-SA-34-3": "Z",
  "VATEX-SA-34-4": "Z",
  "VATEX-SA-34-5": "Z",
  "VATEX-SA-35": "Z",
  "VATEX-SA-36": "Z",
  "VATEX-SA-EDU": "Z",
  "VATEX-SA-HEA": "Z",
  "VATEX-SA-MLTRY": "Z",
  "VATEX-SA-OOS": "O"
}

/** Standard rated: category `S`, 15%. This is the default for lines, allowances and charges. */
export const standard: Vat = { category: "S", rate: "15" }

/**
 * Zero rated (`Z`, 0%) with a VATEX code, e.g. `Vat.zero("VATEX-SA-35")` for medicines.
 * The reason text defaults to the official text for the code.
 */
export const zero = (code: ZeroCode, reason?: string): Vat => ({
  category: "Z",
  rate: "0",
  exemptionCode: code,
  exemptionReason: reason ?? reasonText[code]
})

/**
 * Exempt from VAT (`E`) with a VATEX code, e.g. `Vat.exempt("VATEX-SA-30")` for real estate.
 * The reason text defaults to the official text for the code.
 */
export const exempt = (code: ExemptCode, reason?: string): Vat => ({
  category: "E",
  rate: "0",
  exemptionCode: code,
  exemptionReason: reason ?? reasonText[code]
})

/**
 * Out of scope (`O`, "not subject to VAT"). The reason is free text; the code
 * defaults to `VATEX-SA-OOS`.
 */
export const outOfScope = (reason: string, code: "VATEX-SA-OOS" = "VATEX-SA-OOS"): Vat => ({
  category: "O",
  rate: "0",
  exemptionCode: code,
  exemptionReason: reason
})
