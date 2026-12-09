# 🤝 Contributing to fatoora-kit

Thanks for helping. Bug reports, fixes, docs and new adapters are all welcome.

## 🐛 Reporting a bug

Open an issue with:

- the fatoora-kit version and runtime (Node, Bun, Deno);
- the environment (sandbox, simulation, production);
- the error `_tag`, and the `issues` list for `ValidationFailed` or `InvoiceRejected`;
- the invoice XML if you can share it. **Remove private keys, certificates, CSIDs and OTPs first.**

## 🛠️ Setup

```sh
git clone https://github.com/mi3lix9/fatoora-kit.git
cd fatoora-kit
bun install
```

| Command | What it checks |
|---|---|
| `bun run typecheck` | Types for `src/` and `test/` |
| `bun run test` | Unit, end-to-end (on the fake FATOORA) and SDK golden tests |
| `bun run build && bun run smoke` | The built package imports and runs from `dist/` |
| `bun run smoke:workerd` | After a build: the package runs in real workerd (Miniflare), without `nodejs_compat` |
| `bun run smoke:hermes` | After a build: `fatoora-kit/invoice` bundles with Metro and runs on Hermes. The first run installs Metro, Expo's Babel preset and the Hermes CLI into `~/.cache` |

Run all three before opening a pull request.

### Optional suites

| Suite | How to run |
|---|---|
| 🐘 PostgreSQL store | `docker run -d -e POSTGRES_PASSWORD=pg -p 5432:5432 postgres:16-alpine`, then `ZATCA_TEST_PG_URL=postgres://postgres:pg@localhost:5432/postgres bun run test test/io` |
| 🌐 Live sandbox | `ZATCA_LIVE=1 ZATCA_OTP=<OTP> bunx vitest run test/live`, with an OTP from the Integration Sandbox page of [sandbox.zatca.gov.sa](https://sandbox.zatca.gov.sa/) |
| ☕ SDK oracle | Download ZATCA's Java SDK (R3.4.8), install **Java 11** (newer Java cannot verify secp256k1 signatures), then `ZATCA_SDK_DIR=<unpacked SDK> JAVA11_HOME=<java 11> bun scripts/oracle-e2e.ts` |
| 🖨️ PDF/A | `bun scripts/verapdf.ts` (needs veraPDF) |

## 🧭 Project layout

| Path | Contents |
|---|---|
| `src/Egs/` | The EGS handle: onboard, sign, check, submit |
| `src/Invoice/` | Invoice model, calculation, UBL writer and parser |
| `src/Validation/` | Pre-submit validation; rules are generated from the SDK schematrons by `scripts/extract-rules.ts` |
| `src/Fatoora/` | FATOORA HTTP client |
| `src/EgsStore/`, `src/Outbox/` | Storage adapters |
| `src/Crypto/`, `src/Xml/`, `src/Qr/` | Keys, CSR, C14N, XAdES signing, QR |
| `src/Pdf/` | PDF/A-3 invoices and receipts |
| `src/Promise/`, `src/Testing/` | Promise facade and the fake FATOORA |
| `docs/` | User documentation |
| `skills/` | Agent skills shipped with the package |

## ✍️ Guidelines

- 🧪 **Test behaviour, not internals.** Add a test that fails before your fix.
- 📏 **ZATCA's SDK is the reference.** When the SDK and a PDF spec disagree, match the SDK and leave a comment that says so.
- 🔁 **Don't change golden bytes casually.** `test/fixtures` goldens were verified by the official SDK. If one must change, re-run the oracle and say so in the pull request.
- 🧩 **New storage adapter?** It must pass `EgsStore.conformance`.
- 🔐 **Never commit secrets**: private keys, CSIDs, OTPs or real taxpayer data.
- 📝 **Update `docs/` and `skills/`** when you change public behaviour.

## 🚀 Pull requests

1. Branch from `main`.
2. Keep each pull request to one topic.
3. Describe what changed and why, and paste the output of the three checks.

By contributing you agree that your work is released under the [MIT license](LICENSE).
