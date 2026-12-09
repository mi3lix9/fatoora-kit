# fatoora-kit

A ZATCA (Saudi e-invoicing / FATOORA) library built on Effect.

`docs/` (user docs) and `skills/` (agent skills shipped in the npm package) are public: update them with any change to public behaviour. `internal/` is our gitignored research and design notes.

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
| Official ZATCA PDFs, Excel, API specs, SDK fixtures (with `.txt`/`.csv` extractions to grep) | `internal/zatca/official/` (index: `README.md`) |
| Developer forum archive: real errors and ZATCA staff answers | `internal/zatca/forum/` (index: `README.md`, codes: `errors-index.md`) |
| Other ZATCA implementations (all languages) to use as references | `internal/zatca/packages/` (index: `README.md`) |
| Our previous Effect implementation (an earlier internal implementation) | `internal/references/` (index: `README.md`) |
| Official Java SDK R3.4.8 (`fatoora` CLI): oracle + sample invoices, schematrons, XSDs | `internal/zatca/official/sdk/` (index: `README-java-sdk.md`). Needs **Java 11**; Java 16+ can't verify secp256k1 signatures |
| Agent-first API research and the DX proposal | `internal/research/agent-first-sdk.md`, `internal/design/dx-proposal.html` |

Grep the extractions; don't load PDFs or XLSX into context. When an official doc or forum answer contradicts the skill, trust the newer official source and update the skill.
