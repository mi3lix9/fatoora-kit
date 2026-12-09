# 🌍 Environments

ZATCA runs three separate environments. They share one API, but they have different jobs, different OTPs and different quirks.

```mermaid
flowchart LR
  S["🧪 Sandbox<br/>does my code work?"] --> M["🎭 Simulation<br/>does it work for this taxpayer?"] --> P["✅ Production<br/>legally binding"]
```

## 📊 Side by side

| | 🧪 Sandbox | 🎭 Simulation | ✅ Production |
|---|---|---|---|
| fatoora-kit | `ZatcaEnv.Sandbox` / `"sandbox"` | `ZatcaEnv.Simulation` / `"simulation"` | `ZatcaEnv.Production` / `"production"` |
| Run from | [Developer Portal](https://sandbox.zatca.gov.sa/) (its own free account) | [FATOORA portal](https://fatoora.zatca.gov.sa/) → **FATOORA Portal Simulation** button | [FATOORA portal](https://fatoora.zatca.gov.sa/) |
| API base | `…/e-invoicing/developer-portal` | `…/e-invoicing/simulation` | `…/e-invoicing/core` |
| CSR template | `TSTZATCA-Code-Signing` | `PREZATCA-Code-Signing` | `ZATCA-Code-Signing` |
| Seller data | Dummy (`399999999900003`) | The taxpayer's real data | Real |
| OTP | Integration Sandbox page (see [quirks](#-sandbox-quirks)) | Simulation mode, **main account** only | **Main account** only |
| Certificates | Test | Test-signed | Real |
| Checks | Looser (some errors are only warnings) | Like production | Full |
| Legal effect | None | None | Binding |
| Use it to | Build and test the whole flow | Rehearse go-live with real data | Run the business |

The API base is `https://gw-fatoora.zatca.gov.sa`. fatoora-kit picks the base URL and the CSR template from `ZatcaEnv`. An EGS belongs to the environment it was created in, so moving up means new EGS records and new OTPs. See [Going live](13-going-live.md).

## 🧪 Sandbox quirks

The sandbox is a stand-in for ZATCA, not a copy of it. A full run with fatoora-kit on 2026-12-09 (onboard, report, clear) showed:

| What | What happens | What to do |
|---|---|---|
| OTP | Any value was accepted: `123345`, `000000` and `987654` all got a compliance CSID | Use the one from the Integration Sandbox page anyway: ZATCA can turn the check on at any time |
| Compliance CSID | A real test certificate for **your** key | Nothing |
| Compliance checks | The burst of compliance invoices can get `429` (`FatooraUnavailable`) | Call `onboard` again: it resumes where it stopped |
| Production CSID | Always the **SDK's sample certificate** ("Maximum Speed Tech Supply LTD"), whatever CSR you sent | Sign with the SDK's sample key, below. Otherwise every invoice fails the local check: "The ECDSA signature does not verify with the embedded certificate's public key" |
| Reporting, clearance | Real answers: `REPORTED` and `CLEARED`, HTTP 200 | Nothing |

### Sign with the SDK's sample key in the sandbox

The key is `Data/Certificates/ec-secp256k1-priv-key.pem` in the [ZATCA SDK download](https://sandbox.zatca.gov.sa/downloadSDK). Give it to the sandbox EGS through a `Signer` whose `generate` returns that key:

```ts
import { Effect, Layer } from "effect"
import { readFileSync } from "node:fs"
import { Signer, Zatca } from "fatoora-kit"
import { Keys } from "fatoora-kit/advanced"

const sdkKeyPem = readFileSync("./ec-secp256k1-priv-key.pem", "utf8")

const sandboxSigner = Layer.effect(
  Signer,
  Effect.gen(function*() {
    const local = yield* Signer
    const scalar = yield* Keys.parsePem(sdkKeyPem)
    return Signer.of({
      ...local,
      generate: () => Effect.succeed({ key: Keys.localRef(scalar), publicKey: Keys.publicKey(scalar) })
    })
  })
).pipe(Layer.provide(Signer.layerLocal))

// Sandbox only: never use this key, or this signer, in simulation or production.
export const sandboxLayer = Zatca.make({ signer: sandboxSigner })
```

Provide `sandboxLayer` with `ZatcaEnv.Sandbox`. For unit tests you don't need any of this: the fake ZATCA in [Testing](10-testing.md) has no such quirks and needs no network.

## 🎭 Simulation notes

- Make the OTP after switching the FATOORA portal to **FATOORA Portal Simulation**. OTPs from the normal portal are production OTPs, and simulation refuses them with `Invalid-OTP`.
- The CSR must carry the taxpayer's own VAT number.
- When everything checks out and you still get `Invalid-OTP`, the problem may be on ZATCA's side: it has been reported on the developer forum more than once. A made-up OTP gets exactly the same answer, which is a useful test to include when you contact `sp_support@zatca.gov.sa`.
- Simulation and production are separate: devices are onboarded, listed and revoked in each one on its own.
- Not for load testing.

## ✅ Production notes

- Every OTP comes from the taxpayer's main account, one per device, right before onboarding.
- Every invoice is legally binding. Rehearse in simulation first.

## 🔧 Configure

```ts
import { ZatcaEnv } from "fatoora-kit"

// ZATCA_ENV=sandbox | simulation | production, optional ZATCA_BASE_URL for a proxy
export const fromEnv = ZatcaEnv.layerConfig
export const viaProxy = ZatcaEnv.make({ name: "simulation", baseUrl: "https://zatca-proxy.example.com/simulation" })
```

Run the same code in every environment and change only `ZatcaEnv` (and, in the sandbox, the signer).

Next: [Onboarding](03-onboarding.md), [Going live](13-going-live.md), [Testing](10-testing.md)
