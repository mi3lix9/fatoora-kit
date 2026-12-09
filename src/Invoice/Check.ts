/**
 * Up-front input checks. They run on a decoded `Input` before any amount is
 * computed, and every problem becomes an `Issue` with the rule id (when ZATCA
 * has one), the path into the input, and a one-line fix.
 *
 * @internal
 */
import type { Issue } from "../Errors.js"
import * as D from "../internal/decimal.js"
import { categoryOfCode } from "../Vat.js"
import type { AdjustmentInput, Input, Kind, Vat } from "./Model.js"

type Path = ReadonlyArray<string | number>

const issue = (code: string, path: Path, message: string, fix: string): Issue => ({
  code,
  category: "INPUT",
  severity: "error",
  message,
  fix,
  path
})

const blank = (value: string | undefined): boolean => value === undefined || value.trim() === ""

/** True for a real Gregorian calendar date written `YYYY-MM-DD`. */
export const isCalendarDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1) return false
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0
  return day <= days
}

/** True for a real wall-clock time `HH:mm:ss`. */
const isClockTime = (value: string): boolean => {
  const match = /^(\d{2}):(\d{2}):(\d{2})$/.exec(value)
  return match !== null && Number(match[1]) < 24 && Number(match[2]) < 60 && Number(match[3]) < 60
}

const isNumeric = (value: string | number): boolean => {
  try {
    D.parse(value)
    return true
  } catch {
    return false
  }
}

const dateIssue = (value: string | undefined, path: Path, code = "BR-KSA-F-01"): Array<Issue> =>
  value !== undefined && !isCalendarDate(value)
    ? [issue(code, path, `"${value}" is not a real calendar date`, "Use a Gregorian date written YYYY-MM-DD")]
    : []

const timeIssue = (value: string | undefined, path: Path): Array<Issue> =>
  value !== undefined && !isClockTime(value)
    ? [issue("BR-KSA-F-02", path, `"${value}" is not a valid time`, "Use a time written HH:mm:ss, Saudi local time")]
    : []

/** Where a VAT value is used: it decides which rule id reports a non-zero rate. */
type VatSite = "line" | "allowance" | "charge" | "prepayment"

const RATE_RULES: Record<"Z" | "E" | "O", Record<VatSite, string>> = {
  Z: { line: "BR-Z-05", allowance: "BR-Z-06", charge: "BR-Z-07", prepayment: "BR-KSA-76" },
  E: { line: "BR-E-05", allowance: "BR-E-06", charge: "BR-E-07", prepayment: "BR-KSA-77" },
  O: { line: "BR-KSA-11", allowance: "BR-KSA-12", charge: "BR-KSA-13", prepayment: "BR-KSA-78" }
}

const checkVat = (vat: Vat, site: VatSite, path: Path): Array<Issue> => {
  const issues: Array<Issue> = []
  const vatPath = [...path, "vat"]
  if (!isNumeric(vat.rate)) {
    return [issue("BR-KSA-18", [...vatPath, "rate"], `VAT rate "${vat.rate}" is not a number`, "Use Vat.standard, Vat.zero, Vat.exempt or Vat.outOfScope")]
  }
  const rate = D.parse(vat.rate)
  if (vat.category === "S") {
    if (!D.equals(rate, D.parse("15")) && !D.equals(rate, D.parse("5"))) {
      issues.push(issue("BR-KSA-84", [...vatPath, "rate"], `Standard rate must be 15 (or the legacy 5), got ${vat.rate}`, "Use Vat.standard for 15%"))
    }
    return issues
  }
  if (!D.isZero(rate)) {
    issues.push(
      issue(RATE_RULES[vat.category][site], [...vatPath, "rate"], `VAT category ${vat.category} must have rate 0, got ${vat.rate}`, "Use Vat.zero, Vat.exempt or Vat.outOfScope, which set rate 0")
    )
  }
  if (vat.exemptionCode === undefined) {
    const code = vat.category === "E" ? "BR-KSA-23" : vat.category === "O" ? "BR-KSA-24" : "BR-KSA-CL-04"
    issues.push(
      issue(code, [...vatPath, "exemptionCode"], `VAT category ${vat.category} needs a VATEX exemption code`, "Pass a code: Vat.zero(\"VATEX-SA-35\"), Vat.exempt(\"VATEX-SA-30\") or Vat.outOfScope(\"reason\")")
    )
  } else if (categoryOfCode[vat.exemptionCode] !== vat.category) {
    issues.push(
      issue(
        "BR-KSA-CL-04",
        [...vatPath, "exemptionCode"],
        `${vat.exemptionCode} belongs to category ${categoryOfCode[vat.exemptionCode]}, not ${vat.category}`,
        `Use the ${categoryOfCode[vat.exemptionCode]} helper for this code`
      )
    )
  }
  if (vat.category === "O" && blank(vat.exemptionReason)) {
    issues.push(issue("BR-O-10", [...vatPath, "exemptionReason"], "Out of scope needs a reason text", "Pass the reason: Vat.outOfScope(\"Government fee\")"))
  }
  return issues
}

const checkAdjustment = (
  adjustment: AdjustmentInput,
  charge: boolean,
  site: "line" | "document",
  path: Path
): Array<Issue> => {
  const issues: Array<Issue> = []
  if (!isNumeric(adjustment.amount)) {
    issues.push(issue("BR-DEC-01", [...path, "amount"], `Amount "${String(adjustment.amount)}" is not a number`, "Use a decimal such as \"20.00\""))
  } else if (D.isNegative(D.parse(adjustment.amount))) {
    issues.push(issue("BR-KSA-DEC-01", [...path, "amount"], "Allowance and charge amounts must not be negative", "Pass a positive amount"))
  }
  if (charge) {
    if (blank(adjustment.reasonCode)) {
      issues.push(
        issue(
          site === "document" ? "BR-KSA-19" : "BR-KSA-20",
          [...path, "reasonCode"],
          "A charge needs a UNTDID 7161 reason code",
          "Add reasonCode, e.g. \"CG\" for cleaning or \"FC\" for freight"
        )
      )
    }
    if (blank(adjustment.reason)) {
      issues.push(
        issue(site === "document" ? "BR-KSA-21" : "BR-KSA-22", [...path, "reason"], "A charge needs a reason text", "Add reason, e.g. \"Delivery\"")
      )
    }
  }
  return issues
}

const isNote = (type: Input["type"]): boolean => type === "credit-note" || type === "debit-note"

const isSaudi = (country: string | undefined): boolean => country === undefined || country === "SA"

/**
 * Run every kind-specific rule against a decoded input.
 *
 * @param kind `"standard"` (B2B, clearance) or `"simplified"` (B2C, reporting)
 * @param input the decoded invoice input
 * @returns every issue found, empty when the input is acceptable
 */
export const check = (kind: Kind, input: Input): Array<Issue> => {
  const issues: Array<Issue> = []
  const type = input.type ?? "invoice"
  const flags = input.flags ?? {}
  const buyer = input.buyer

  if (blank(input.number)) {
    issues.push(issue("BR-02", ["number"], "The invoice number is empty", "Set number to your sequential invoice number"))
  }
  if (input.uuid !== undefined && !/^[A-Za-z0-9-]+$/.test(input.uuid)) {
    issues.push(issue("BR-KSA-03", ["uuid"], "The UUID may only hold letters, digits and dashes", "Omit uuid to get a random v4 UUID"))
  }
  issues.push(...dateIssue(input.issueDate, ["issueDate"]), ...timeIssue(input.issueTime, ["issueTime"]))
  issues.push(...dateIssue(input.supplyDate, ["supplyDate"]))
  if (input.supplyPeriod !== undefined) {
    issues.push(...dateIssue(input.supplyPeriod.start, ["supplyPeriod", "start"]), ...dateIssue(input.supplyPeriod.end, ["supplyPeriod", "end"]))
    if (input.supplyPeriod.start > input.supplyPeriod.end) {
      issues.push(issue("BR-KSA-72", ["supplyPeriod"], "The supply period ends before it starts", "Swap start and end"))
    }
  }

  // Flags (BR-KSA-07, BR-KSA-31)
  if (kind === "simplified") {
    if (flags.export === true) {
      issues.push(
        issue("BR-KSA-31", ["flags", "export"], "Simplified invoices cannot be export invoices; only thirdParty, nominal and summary are allowed", "Use Invoice.standard for exports")
      )
    }
    if (flags.selfBilled === true) {
      issues.push(
        issue("BR-KSA-31", ["flags", "selfBilled"], "Simplified invoices cannot be self-billed; only thirdParty, nominal and summary are allowed", "Use Invoice.standard for self-billing")
      )
    }
  }
  if (flags.export === true && flags.selfBilled === true) {
    issues.push(issue("BR-KSA-07", ["flags", "selfBilled"], "Self-billing is not allowed on export invoices", "Set either flags.export or flags.selfBilled, not both"))
  }

  // Notes (BR-KSA-17, BR-KSA-56)
  if (isNote(type)) {
    if (blank(input.reason)) {
      issues.push(issue("BR-KSA-17", ["reason"], "Credit and debit notes need a reason for issuing", "Set reason, e.g. \"Goods returned by customer\""))
    }
    const originals = input.original === undefined ? [] : Array.isArray(input.original) ? input.original : [input.original]
    if (originals.length === 0) {
      issues.push(issue("BR-KSA-56", ["original"], "Credit and debit notes need the invoice they correct", "Set original to { number } of the invoice, or to the signed invoice"))
    }
    originals.forEach((reference, index) => {
      if (blank(reference.number)) {
        issues.push(issue("BR-KSA-56", ["original", index, "number"], "The referenced invoice number is empty", "Set the original invoice number"))
      }
    })
  }

  // Delivery (BR-KSA-15, BR-KSA-71, BR-KSA-72)
  if (kind === "standard" && type === "invoice" && input.supplyDate === undefined && input.supplyPeriod === undefined) {
    issues.push(issue("BR-KSA-15", ["supplyDate"], "Standard tax invoices need the supply date", "Set supplyDate to the delivery date (YYYY-MM-DD)"))
  }
  if (flags.summary === true) {
    if (blank(buyer?.name)) {
      issues.push(issue("BR-KSA-71", ["buyer", "name"], "Summary invoices need the buyer name", "Set buyer.name"))
    }
    if (input.supplyPeriod === undefined) {
      issues.push(issue("BR-KSA-72", ["supplyPeriod"], "Summary invoices need the supply start and end dates", "Set supplyPeriod: { start, end }"))
    }
  }

  // Currency
  if (input.currency !== undefined) {
    const code = typeof input.currency === "string" ? input.currency : input.currency.code
    if (!/^[A-Z]{3}$/.test(code)) {
      issues.push(issue("BR-KSA-CL-01", ["currency"], `"${code}" is not an ISO 4217 code`, "Use three capital letters, e.g. \"USD\""))
    } else if (code !== "SAR") {
      if (typeof input.currency === "string") {
        issues.push(issue("INPUT-EXCHANGE-RATE", ["currency"], `${code} needs a SAR exchange rate for the VAT total`, `Pass currency: { code: "${code}", rate: "3.75" }`))
      } else if (!isNumeric(input.currency.rate) || D.compare(D.parse(input.currency.rate), D.ZERO) <= 0) {
        issues.push(issue("INPUT-EXCHANGE-RATE", ["currency", "rate"], "The exchange rate must be a number above 0", "Pass the SAR value of one unit, e.g. \"3.75\""))
      }
    }
  }

  // Seller (BR-KSA-08, BR-KSA-37, BR-KSA-66)
  const seller = input.seller
  if (seller !== undefined) {
    if (seller.crn === undefined && seller.otherId === undefined) {
      issues.push(issue("BR-KSA-08", ["seller", "crn"], "The seller needs an identification (CRN, MOM, MLS, 700, SAG or OTH)", "Set seller.crn or seller.otherId"))
    } else if (seller.crn !== undefined && seller.otherId !== undefined) {
      issues.push(issue("BR-KSA-08", ["seller", "otherId"], "Give exactly one seller identification", "Remove seller.crn or seller.otherId"))
    }
    if (isSaudi(seller.address.country)) {
      if (!/^\d{4}$/.test(seller.address.building)) {
        issues.push(issue("BR-KSA-37", ["seller", "address", "building"], "The seller building number must be 4 digits", "Use the 4 digit building number of the national address"))
      }
      if (!/^\d{5}$/.test(seller.address.postalCode)) {
        issues.push(issue("BR-KSA-66", ["seller", "address", "postalCode"], "The seller postal code must be 5 digits", "Use the 5 digit postal code of the national address"))
      }
    }
  }

  // Buyer (BR-KSA-42, 44, 46, 63, 67, 81, 10)
  if (kind === "standard") {
    if (buyer === undefined) {
      issues.push(issue("BR-KSA-42", ["buyer"], "Standard invoices need a buyer", "Set buyer: { name, vatNumber, address }"))
    } else {
      if (blank(buyer.name)) {
        issues.push(issue("BR-KSA-42", ["buyer", "name"], "Standard invoices need the buyer name", "Set buyer.name"))
      }
      if (flags.export !== true && buyer.vatNumber === undefined && buyer.otherId === undefined) {
        issues.push(issue("BR-KSA-81", ["buyer", "vatNumber"], "A buyer without a VAT number needs another ID", "Set buyer.vatNumber or buyer.otherId"))
      }
      const address = buyer.address
      if (address === undefined || blank(address.street) || blank(address.city)) {
        issues.push(issue("BR-KSA-10", ["buyer", "address"], "The buyer address needs a street, a city and a country", "Set buyer.address: { street, city, ... }"))
      } else if (isSaudi(address.country)) {
        const needed = ["building", "district", "postalCode"] as const
        for (const field of needed) {
          if (blank(address[field])) {
            issues.push(issue("BR-KSA-63", ["buyer", "address", field], `A Saudi buyer address needs ${field}`, `Set buyer.address.${field}`))
          }
        }
        if (address.postalCode !== undefined && !/^\d{5}$/.test(address.postalCode)) {
          issues.push(issue("BR-KSA-67", ["buyer", "address", "postalCode"], "The buyer postal code must be 5 digits", "Use the 5 digit postal code"))
        }
      }
    }
  }
  if (flags.export === true && buyer?.vatNumber !== undefined) {
    issues.push(issue("BR-KSA-46", ["buyer", "vatNumber"], "Export invoices must not carry a buyer VAT number", "Remove buyer.vatNumber; use buyer.otherId if needed"))
  }

  // Lines
  const usedCodes = new Set<string>()
  input.lines.forEach((line, index) => {
    const path = ["lines", index]
    if (!isNumeric(line.quantity)) {
      issues.push(issue("BR-22", [...path, "quantity"], `Quantity "${String(line.quantity)}" is not a number`, "Use a decimal such as \"2\" or \"1.5\""))
    }
    if (!isNumeric(line.unitPrice)) {
      issues.push(issue("BR-26", [...path, "unitPrice"], `Unit price "${String(line.unitPrice)}" is not a number`, "Use a decimal such as \"14.00\""))
    } else if (D.isNegative(D.parse(line.unitPrice))) {
      issues.push(issue("BR-27", [...path, "unitPrice"], "The item net price must not be negative", "Pass a positive unitPrice; use a credit note to reverse a sale"))
    }
    if (line.baseQuantity !== undefined && (!isNumeric(line.baseQuantity) || D.compare(D.parse(line.baseQuantity), D.ZERO) <= 0)) {
      issues.push(issue("INPUT-BASE-QUANTITY", [...path, "baseQuantity"], "The base quantity must be above 0", "Use 1 when the price is per unit"))
    }
    if (line.priceDiscount !== undefined && (!isNumeric(line.priceDiscount) || D.isNegative(D.parse(line.priceDiscount)))) {
      issues.push(issue("BR-KSA-DEC-01", [...path, "priceDiscount"], "The price discount must be a number of at least 0", "Pass a positive discount"))
    }
    if (line.discount !== undefined) issues.push(...checkAdjustment(line.discount, false, "line", [...path, "discount"]))
    if (line.charge !== undefined) issues.push(...checkAdjustment(line.charge, true, "line", [...path, "charge"]))
    if (line.vat !== undefined) {
      issues.push(...checkVat(line.vat, "line", path))
      if (line.vat.exemptionCode !== undefined) usedCodes.add(line.vat.exemptionCode)
    }
  })

  // Document allowances and charges
  const adjustmentSites: Array<[string, ReadonlyArray<AdjustmentInput> | undefined, boolean]> = [
    ["allowances", input.allowances, false],
    ["charges", input.charges, true]
  ]
  for (const [name, list, charge] of adjustmentSites) {
    list?.forEach((adjustment, index) => {
      const path = [name, index]
      issues.push(...checkAdjustment(adjustment, charge, "document", path))
      if (adjustment.vat !== undefined) {
        issues.push(...checkVat(adjustment.vat, charge ? "charge" : "allowance", path))
        if (adjustment.vat.exemptionCode !== undefined) usedCodes.add(adjustment.vat.exemptionCode)
      }
    })
  }

  // One VAT breakdown row per category and rate (§9.6) can state only one exemption code (BR-Z-08, BR-E-08, BR-O-08)
  const firstCode = new Map<string, string>()
  const vatSites: Array<[Path, Vat | undefined]> = [
    ...input.lines.map((line, index): [Path, Vat | undefined] => [["lines", index, "vat"], line.vat]),
    ...(input.allowances ?? []).map((a, index): [Path, Vat | undefined] => [["allowances", index, "vat"], a.vat]),
    ...(input.charges ?? []).map((c, index): [Path, Vat | undefined] => [["charges", index, "vat"], c.vat])
  ]
  for (const [path, vat] of vatSites) {
    if (vat === undefined || vat.category === "S" || vat.exemptionCode === undefined) continue
    const key = `${vat.category}|${D.format(D.parse(isNumeric(vat.rate) ? vat.rate : "0"), 0)}`
    const first = firstCode.get(key)
    if (first === undefined) firstCode.set(key, vat.exemptionCode)
    else if (first !== vat.exemptionCode) {
      issues.push(
        issue(
          `BR-${vat.category}-08`,
          [...path, "exemptionCode"],
          `VAT category ${vat.category} is used with two exemption codes (${first} and ${vat.exemptionCode}); the VAT breakdown has one row per category and can state only one`,
          "Issue separate invoices for supplies with different exemption codes, or use one code"
        )
      )
    }
  }

  // Prepayments (BR-KSA-73)
  input.prepayments?.forEach((prepayment, index) => {
    const path = ["prepayments", index]
    if (blank(prepayment.invoice.number)) {
      issues.push(issue("BR-KSA-73", [...path, "invoice", "number"], "The prepayment invoice number is empty", "Set invoice.number to the prepayment invoice number"))
    }
    if (prepayment.invoice.issueDate === undefined) {
      issues.push(issue("BR-KSA-73", [...path, "invoice", "issueDate"], "A prepayment reference needs the issue date of the prepayment invoice", "Set invoice.issueDate"))
    }
    if (prepayment.invoice.issueTime === undefined) {
      issues.push(issue("BR-KSA-73", [...path, "invoice", "issueTime"], "A prepayment reference needs the issue time of the prepayment invoice", "Set invoice.issueTime"))
    }
    issues.push(
      ...dateIssue(prepayment.invoice.issueDate, [...path, "invoice", "issueDate"]),
      ...timeIssue(prepayment.invoice.issueTime, [...path, "invoice", "issueTime"])
    )
    if (!isNumeric(prepayment.amount)) {
      issues.push(issue("BR-KSA-79", [...path, "amount"], `Amount "${String(prepayment.amount)}" is not a number`, "Pass the prepaid amount excluding VAT"))
    } else if (D.isNegative(D.parse(prepayment.amount))) {
      issues.push(issue("BR-KSA-79", [...path, "amount"], "The prepaid amount must not be negative", "Pass a positive amount"))
    }
    if (prepayment.vat !== undefined) issues.push(...checkVat(prepayment.vat, "prepayment", path))
  })

  for (const [name, value] of [["paid", input.paid], ["rounding", input.rounding]] as const) {
    if (value !== undefined && !isNumeric(value)) {
      issues.push(issue("BR-DEC-01", [name], `${name} "${String(value)}" is not a number`, "Use a decimal such as \"0.01\""))
    }
  }

  // Education and healthcare zero rating (BR-KSA-25, BR-KSA-49)
  if (usedCodes.has("VATEX-SA-EDU") || usedCodes.has("VATEX-SA-HEA")) {
    if (kind === "simplified" && blank(buyer?.name)) {
      issues.push(issue("BR-KSA-25", ["buyer", "name"], "Education and healthcare supplies need the buyer name", "Set buyer.name"))
    }
    if (buyer?.otherId?.scheme !== "NAT") {
      issues.push(issue("BR-KSA-49", ["buyer", "otherId"], "Education and healthcare supplies need the buyer national ID", "Set buyer.otherId: { scheme: \"NAT\", value }"))
    }
  }

  return issues
}
