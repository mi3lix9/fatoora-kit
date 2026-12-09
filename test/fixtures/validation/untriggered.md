# Rules the corpus cannot trigger

`parity.test.ts` pins this list. Every other rule id of both stylesheets (EN 100 of 103, KSA 141 of 142) is raised
by the SDK on at least one corpus file, and our result equals the SDK's on all 266 files.

| Rule | Why it cannot fire on a ZATCA invoice |
|---|---|
| `BR-41`, `BR-DEC-24`, `BR-DEC-25` (EN) | Invoice-line **allowance** rules. In the EN stylesheet the line-allowance context `/ubl:Invoice/cac:InvoiceLine/cac:AllowanceCharge[ChargeIndicator=false()]` (priority 31) fires first and its pattern shadows the rule that carries these asserts (`//cac:InvoiceLine/cac:AllowanceCharge[…]`, priority 26). The shadowed rule only runs for nodes the first one does not match: `cac:CreditNoteLine` under a `cn:CreditNote` root. ZATCA credit notes are `Invoice` documents (type 381), so the three asserts are dead code for ZATCA. The charge twins (`BR-43`, `BR-DEC-27`, `BR-DEC-28`) are not shadowed and are covered. |
| `BR-KSA-F-02` (KSA) | `ChargeIndicator` must be `true` or `false`. The test is `(.) = false() or (.) = true()`: every value castable to xs:boolean equals one of them, and every other value (for example `maybe`) raises a dynamic error before the assert is evaluated. The SDK then reports the whole stage as `SaxonApiException` (recorded as `BR-KSA-F-02@0`; we reproduce it). |

Cases worth knowing, all in the corpus:

* `BR-KSA-EN16931-12@1` (zero base quantity): BR-KSA-EN16931-11 divides a decimal by it; the SDK fails the whole KSA stage with `SaxonApiException`. fontoxpath returns INF for decimal division by zero, so the extractor guards the one data-dependent divisor to raise like XPath does.
* Rules whose context is shadowed by an earlier rule of the same pattern fire only for nodes the earlier rule does not match; the engine reproduces this per schematron pattern (`Rule.pattern`).
