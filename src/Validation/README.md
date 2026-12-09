# Validation

Pre-submit validation that reports every error and warning the official ZATCA SDK (R3.4.8) reports.

```ts
import { Validation } from "fatoora-kit"      // slice F wires the export
Validation.validate(xml, { stages?: ["XSD","EN","KSA","QR","SIGNATURE","PIH"], extraStages?: Stage[] })
  // Effect<ValidationReport, XmlError>;   validateSync(...) for plain code
```

| Stage | Implementation |
|---|---|
| `XSD` | `libxml2-wasm` against the UBL 2.1 Invoice schema, bundled in `xsd.generated.ts` (originals in `xsd/`, OASIS licence) |
| `EN` | `rules/en.generated.ts`: SDK `CEN-EN16931-UBL.xsl`, **LGPL-3** (derived from the EU CEN schematron) |
| `KSA` | `rules/ksa.generated.ts`: SDK `20210819_ZATCA_E-invoice_Validation_Rules.xsl`, LGPL-3 (ZATCA) |
| `QR`, `SIGNATURE`, `PIH` | not here: pass them as `extraStages` (they need crypto). SDK behaviour is recorded in `test/fixtures/validation/stages/` |

## How the rules work

`scripts/extract-rules.ts` reads the schxslt-compiled XSLTs and emits, per assert, a self-contained XPath 3.1 expression
that returns the failing nodes: the XSLT's `xsl:if` / `for-each` / `choose` / `variable` nesting is folded into `if`, `!`, `let`.
`rules/Engine.ts` evaluates them with fontoxpath on an xmldom document. Semantics kept from schxslt: a node walks the
templates of the XSLT mode in priority order (ties: last in the stylesheet first) and each schematron *pattern* fires at most once per node
(`Rule.pattern`). The `xsl:if/@test` is the failure condition; the documented schematron `@test` is kept as `test` for reading only.

Deviations from the SDK, all deliberate:

* `format-number` is registered (fontoxpath has none): the pictures the rules use (`0`, `0.00`, `#.00`) with Saxon's half-even rounding.
* `xs:decimal div 0` returns INF in fontoxpath; the one data-dependent divisor (price base quantity) is guarded so it raises like Saxon.
* A dynamic XPath error aborts the whole stage in the SDK and is reported as `SaxonApiException`; we do the same.
* XSD: libxml2 reports every schema error (code `XSD`), the SDK only the first (`SAXParseException`). Parity compares pass/fail.
* Results are not de-duplicated by rule id like the SDK's map: one `Issue` per failing node, with its `xpath`.

## Regenerating and proving

```sh
SDK=internal/zatca/official/sdk/zatca-einvoicing-sdk-Java-238-R3.4.8   # from the main checkout
node --experimental-strip-types scripts/extract-rules.ts $SDK      # rules/*.generated.ts
node --experimental-strip-types scripts/extract-xsd.ts             # xsd.generated.ts (from xsd/)
SDK_DIR=$SDK node --experimental-strip-types scripts/oracle-validation.ts   # needs Java 11; records test/fixtures/validation/
bunx vitest run test/validation                                    # parity: ours == SDK on 19 samples + 247 mutations
bun scripts/bench-validation.ts                                    # warm timing
```

Mutations are data (`test/fixtures/validation/mutations.json`: sample + XPath edits, see `scripts/lib/mutate.ts`). Rules
the corpus cannot trigger, and why: `test/fixtures/validation/untriggered.md`.
