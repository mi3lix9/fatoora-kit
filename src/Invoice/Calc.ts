/**
 * Turns a checked `Input` into a fully computed `Info`, following XML standard
 * §9 (calculation) and §10 (rounding): decimal math on bigint fixed point,
 * half-up rounding to two decimals on final results only.
 *
 * Pure: the caller supplies the uuid and the issue date and time.
 *
 * @internal
 */
import * as D from "../internal/decimal.js"
import { standard } from "../Vat.js"
import {
  type Adjustment,
  type AdjustmentInput,
  Info,
  type Input,
  type Kind,
  type Line,
  type LineInput,
  type Payment,
  type PaymentInput,
  type PaymentMeans,
  type PrepaymentInput,
  type Seller,
  type Vat,
  type VatBreakdown
} from "./Model.js"

/** Values the constructors resolve from Clock and Random. */
export interface Resolved {
  readonly uuid: string
  readonly issueDate: string
  readonly issueTime: string
}

const money = (value: D.Dec): string => D.toFixed(value, 2)

/** Two-decimal rounding of a user amount. */
const amount2 = (value: string | number): D.Dec => D.round(D.parse(value), 2)

const rateOf = (vat: Vat): D.Dec => D.parse(vat.rate)

/** Tax on a taxable amount: category O is always 0 (§9.6). */
const taxOn = (taxable: D.Dec, vat: Vat): D.Dec => (vat.category === "O" ? D.ZERO : D.percentOf(taxable, rateOf(vat)))

const normalizeVat = (vat: Vat): Vat => ({
  category: vat.category,
  rate: D.format(rateOf(vat), 0),
  ...(vat.exemptionCode === undefined ? {} : { exemptionCode: vat.exemptionCode }),
  ...(vat.exemptionReason === undefined ? {} : { exemptionReason: vat.exemptionReason })
})

const adjustmentOf = (input: { readonly amount: string | number; readonly reason?: string; readonly reasonCode?: string }) => ({
  amount: money(amount2(input.amount)),
  ...(input.reason === undefined ? {} : { reason: input.reason }),
  ...(input.reasonCode === undefined ? {} : { reasonCode: input.reasonCode })
})

const buildLine = (line: LineInput, index: number): Line => {
  const quantity = D.parse(line.quantity)
  const price = D.parse(line.unitPrice)
  const baseQuantity = D.parse(line.baseQuantity ?? "1")
  const vat = normalizeVat(line.vat ?? standard)
  // §9.3: the product is rounded on its own, allowance and charge are rounded
  // separately, then combined.
  const gross = D.divRound(D.mul(quantity, price), baseQuantity, 2)
  const allowance = line.discount === undefined ? D.ZERO : amount2(line.discount.amount)
  const charge = line.charge === undefined ? D.ZERO : amount2(line.charge.amount)
  const net = D.add(D.sub(gross, allowance), charge)
  const tax = taxOn(net, vat)
  return {
    id: line.id ?? String(index + 1),
    name: line.name.trim(),
    quantity: D.format(quantity, 2),
    unitCode: line.unitCode ?? "PCE",
    unitPrice: D.format(price, 2),
    baseQuantity: D.format(baseQuantity, 0),
    ...(line.priceDiscount === undefined ? {} : { priceDiscount: D.format(D.parse(line.priceDiscount), 2) }),
    vat,
    ...(line.discount === undefined ? {} : { allowance: adjustmentOf(line.discount) }),
    ...(line.charge === undefined ? {} : { charge: adjustmentOf(line.charge) }),
    netAmount: money(net),
    vatAmount: money(tax),
    totalAmount: money(D.add(net, tax)),
    ...(line.sellerItemId === undefined ? {} : { sellerItemId: line.sellerItemId }),
    ...(line.buyerItemId === undefined ? {} : { buyerItemId: line.buyerItemId }),
    ...(line.standardItemId === undefined ? {} : { standardItemId: line.standardItemId })
  }
}

/** A deduction line for one prepayment (§9.5): every principal amount is 0. */
const buildPrepaymentLine = (prepayment: PrepaymentInput, id: string): Line => {
  const vat = normalizeVat(prepayment.vat ?? standard)
  const taxable = amount2(prepayment.amount)
  return {
    id,
    name: prepayment.name?.trim() ?? "Prepayment adjustment",
    quantity: "0.00",
    unitCode: "PCE",
    unitPrice: "0.00",
    baseQuantity: "1",
    vat,
    netAmount: "0.00",
    vatAmount: "0.00",
    totalAmount: "0.00",
    prepayment: { ...prepayment.invoice, taxableAmount: money(taxable), taxAmount: money(taxOn(taxable, vat)) }
  }
}

const buildAdjustment = (input: AdjustmentInput): Adjustment => ({
  ...adjustmentOf(input),
  amount: money(amount2(input.amount)),
  vat: normalizeVat(input.vat ?? standard)
})

/** One VAT breakdown row per distinct category and rate (§9.6). */
const groupKey = (vat: Vat): string => `${vat.category}|${vat.rate}`

const buildBreakdown = (
  lines: ReadonlyArray<Line>,
  allowances: ReadonlyArray<Adjustment>,
  charges: ReadonlyArray<Adjustment>
): Array<VatBreakdown> => {
  const groups = new Map<string, { vat: Vat; taxable: D.Dec }>()
  const add = (vat: Vat, value: D.Dec): void => {
    const key = groupKey(vat)
    const group = groups.get(key)
    if (group === undefined) groups.set(key, { vat, taxable: value })
    else group.taxable = D.add(group.taxable, value)
  }
  // Deduction lines carry zero; their VAT lives on the line, not in the breakdown.
  for (const line of lines) if (line.prepayment === undefined) add(line.vat, D.parse(line.netAmount))
  for (const charge of charges) add(charge.vat, D.parse(charge.amount))
  for (const allowance of allowances) add(allowance.vat, D.neg(D.parse(allowance.amount)))
  return [...groups.values()].map(({ vat, taxable }) => ({
    vat,
    taxableAmount: money(taxable),
    // §10: VAT is rounded once per category, never as a sum of rounded line VAT
    taxAmount: money(taxOn(taxable, vat))
  }))
}

const withCountry = <A extends { readonly country?: string }>(address: A): A => ({ ...address, country: address.country ?? "SA" })

const MEANS_BY_CODE: Record<string, PaymentMeans> = { "10": "cash", "30": "credit", "42": "bank-transfer", "48": "card", "1": "other" }

/** Names for codes, then one entry per distinct means: the first wins. */
const buildPayments = (list: ReadonlyArray<PaymentInput>): Array<Payment> => {
  const seen = new Set<PaymentMeans>()
  const out: Array<Payment> = []
  for (const entry of list) {
    const means = MEANS_BY_CODE[entry.means] ?? (entry.means as PaymentMeans)
    if (seen.has(means)) continue
    seen.add(means)
    out.push({ ...entry, means })
  }
  return out
}

const normalizeSeller = (seller: Seller): Seller => {
  const { otherId, crn, ...rest } = seller
  const isCrn = otherId?.scheme === "CRN"
  return {
    ...rest,
    address: withCountry(seller.address),
    ...(crn === undefined && !isCrn ? {} : { crn: crn ?? otherId?.value ?? "" }),
    ...(otherId === undefined || isCrn ? {} : { otherId })
  }
}

/**
 * Compute the complete `Info` for a checked input.
 *
 * @param kind standard or simplified
 * @param input the decoded and checked input
 * @param resolved uuid, issue date and time (from Clock and Random unless the input fixes them)
 * @returns the normalized invoice with every amount computed
 */
export const build = (kind: Kind, input: Input, resolved: Resolved): Info => {
  const type = input.type ?? "invoice"
  const flags = input.flags ?? {}
  const currency = typeof input.currency === "object" ? input.currency.code : (input.currency ?? "SAR")
  const rate =
    currency === "SAR" || typeof input.currency !== "object" ? D.parse("1") : D.parse(input.currency.rate)

  const lines: Array<Line> = input.lines.map(buildLine)
  for (const prepayment of input.prepayments ?? []) {
    lines.push(buildPrepaymentLine(prepayment, String(lines.length + 1)))
  }
  const allowances = (input.allowances ?? []).map(buildAdjustment)
  const charges = (input.charges ?? []).map(buildAdjustment)
  const vatBreakdown = buildBreakdown(lines, allowances, charges)

  const lineExtension = D.sum(lines.map((line) => D.parse(line.netAmount)))
  const allowanceTotal = D.sum(allowances.map((a) => D.parse(a.amount)))
  const chargeTotal = D.sum(charges.map((c) => D.parse(c.amount)))
  const taxExclusive = D.add(D.sub(lineExtension, allowanceTotal), chargeTotal)
  const vatTotal = D.sum(vatBreakdown.map((row) => D.parse(row.taxAmount)))
  const taxInclusive = D.add(taxExclusive, vatTotal)
  // BT-113 = paid + sum(KSA-31 + KSA-32) over the deduction lines (§9.5)
  const prepaid = D.add(
    input.paid === undefined ? D.ZERO : amount2(input.paid),
    D.sum(lines.flatMap((line) => (line.prepayment === undefined ? [] : [D.parse(line.prepayment.taxableAmount), D.parse(line.prepayment.taxAmount)])))
  )
  const rounding = input.rounding === undefined ? D.ZERO : amount2(input.rounding)
  const payable = D.add(D.sub(taxInclusive, prepaid), rounding)

  const isNote = type === "credit-note" || type === "debit-note"
  const original = input.original === undefined ? [] : Array.isArray(input.original) ? input.original : [input.original]
  const payments = buildPayments(input.payments ?? (input.payment !== undefined ? [input.payment] : isNote ? [{ means: "cash" as const }] : []))
  const buyerAddress = input.buyer?.address

  return new Info({
    kind,
    type,
    number: input.number,
    uuid: resolved.uuid,
    issueDate: resolved.issueDate,
    issueTime: resolved.issueTime,
    flags: {
      thirdParty: flags.thirdParty === true,
      nominal: flags.nominal === true,
      export: flags.export === true,
      summary: flags.summary === true,
      selfBilled: flags.selfBilled === true
    },
    currency,
    exchangeRate: D.format(rate, 0),
    ...(input.seller === undefined ? {} : { seller: normalizeSeller(input.seller) }),
    ...(input.buyer === undefined
      ? {}
      : { buyer: { ...input.buyer, ...(buyerAddress === undefined ? {} : { address: withCountry(buyerAddress) }) } }),
    original,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    ...(input.supplyDate === undefined ? {} : { supplyDate: input.supplyDate }),
    ...(input.supplyPeriod === undefined ? {} : { supplyPeriod: input.supplyPeriod }),
    lines: lines as [Line, ...Array<Line>],
    allowances,
    charges,
    vatBreakdown,
    totals: {
      lineExtension: money(lineExtension),
      allowances: money(allowanceTotal),
      charges: money(chargeTotal),
      taxExclusive: money(taxExclusive),
      vat: money(vatTotal),
      vatInSar: money(D.mul(vatTotal, rate)),
      taxInclusive: money(taxInclusive),
      prepaid: money(prepaid),
      rounding: money(rounding),
      payable: money(payable)
    },
    payments,
    notes: input.notes ?? [],
    ...(input.orderReference === undefined ? {} : { orderReference: input.orderReference }),
    ...(input.contractReference === undefined ? {} : { contractReference: input.contractReference })
  })
}
