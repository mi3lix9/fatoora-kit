# zatca-effect

A ZATCA (Saudi e-invoicing / FATOORA) library built on Effect.

# Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.

# ZATCA resources

Before any ZATCA work, load the `zatca-fatoora` skill (`.agents/skills/zatca-fatoora/SKILL.md`). Its pitfalls list is mandatory reading.

| Need | Where |
|---|---|
| Distilled implementation guides, full spec text, data dictionary | `.agents/skills/zatca-fatoora/references/` |
| Official ZATCA PDFs, Excel, API specs, SDK fixtures (with `.txt`/`.csv` extractions to grep) | `docs/zatca/official/` (index: `README.md`) |
| Developer forum archive: real errors and ZATCA staff answers | `docs/zatca/forum/` (index: `README.md`, codes: `errors-index.md`) |
| Other ZATCA implementations (all languages) to use as references | `docs/zatca/packages/` (index: `README.md`) |
| Our previous Effect implementation (an earlier internal implementation) | `docs/references/` (index: `README.md`) |
| Official Java SDK R3.4.8 (`fatoora` CLI): oracle + sample invoices, schematrons, XSDs | `docs/zatca/official/sdk/` (index: `README-java-sdk.md`). Needs **Java 11**; Java 16+ can't verify secp256k1 signatures |
| Agent-first API research and the DX proposal | `docs/research/agent-first-sdk.md`, `docs/design/dx-proposal.html` |

Grep the extractions; don't load PDFs or XLSX into context. When an official doc or forum answer contradicts the skill, trust the newer official source and update the skill.
