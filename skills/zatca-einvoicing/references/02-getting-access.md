# Getting access: portals, OTPs, environments

Sources: `internal/zatca/official/pdf/Fatoora-Portal-User-Manual-en.txt` (v3, May 2023), `Developer-Portal-Manual-en.txt`, `E-Invoicing-Detailed-Technical-Guideline-en.txt` (3.3.1 to 3.3.2), `internal/zatca/official/README.md`; forum `portal/242`, `portal/245`, `portal/253`, `portal/828`, `portal/2337`, `portal/9585`, `portal/8558`, `clearance/668` (`internal/zatca/forum/`); `.agents/skills/zatca-fatoora/references/xml-standard/api-onboarding.md`, `operations/announcements/digest-breaking-changes-and-api.md`; `src/ZatcaEnv.ts`. Public: https://fatoora.zatca.gov.sa/ , https://sandbox.zatca.gov.sa/ , https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Documents/Fatoora_Portal_User_Manual_English.pdf , https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Documents/DEVELOPER-PORTAL-MANUAL.pdf

Status of the URLs below: the portal URLs come from ZATCA's own manuals. The research host could not open `fatoora.zatca.gov.sa`, `sandbox.zatca.gov.sa` or the gateway (connection timeouts, likely IP restriction), so none were opened live: each is "from official manual", not "tested". **Verify on zatca.gov.sa** that a page has not moved.

## Contents

- [The three environments](#the-three-environments)
- [Base URLs and certificate templates](#base-urls-and-certificate-templates)
- [FATOORA portal: generate an OTP](#fatoora-portal-generate-an-otp)
- [Who can generate OTPs](#who-can-generate-otps)
- [Simulation portal](#simulation-portal)
- [Developer portal and sandbox](#developer-portal-and-sandbox)
- [OTP facts](#otp-facts)
- [Other portal functions](#other-portal-functions)
- [Moving sandbox, simulation, production](#moving-sandbox-simulation-production)
- [Access checklist](#access-checklist)

## The three environments

| Environment | fatoora-kit | Purpose | Real taxpayer data? | OTP | Legal effect |
|---|---|---|---|---|---|
| Developer portal / Integration Sandbox | `ZatcaEnv.Sandbox`, `env: "sandbox"` | Build and test the integration, dummy data | No: dummy VAT numbers (`399999999900003`) | From the Integration Sandbox page of https://sandbox.zatca.gov.sa/ (developer account) | None. Test CSIDs cannot be used in production |
| Simulation (pre-production, FATOORA Simulation Portal) | `ZatcaEnv.Simulation` | End-to-end functional rehearsal with the taxpayer's own data. Not for load testing | Yes: the taxpayer's own VAT number and data | From the FATOORA portal's simulation mode, main account only | None |
| Production (core) | `ZatcaEnv.Production` | Live | Yes | From the FATOORA portal, main account only | Legally binding |

Official statements: "In the developer portal (sandbox), there are only dummy values. If you want to make sure your solution is compliant with the onboarding process, use your own values and credentials in the simulation environment" (ZATCA moderator, forum 668). The simulation portal is "an additional optional tool for end-to-end functional testing ... not intended for load testing" (Fatoora Portal Manual 2). The Fatoora portal and the simulation portal are **two independent environments**: devices are onboarded to each separately.

## Base URLs and certificate templates

Host (since 2025-09-14; the old `gw-apic-gov.gazt.gov.sa` no longer resolves): `https://gw-fatoora.zatca.gov.sa/e-invoicing`

| Environment | Base URL (kit default) | CSR certificate template |
|---|---|---|
| Sandbox | `https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal` | `TSTZATCA-Code-Signing` |
| Simulation | `https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation` | `PREZATCA-Code-Signing` |
| Production | `https://gw-fatoora.zatca.gov.sa/e-invoicing/core` | `ZATCA-Code-Signing` |

The paths after the base are identical in every environment; only `developer-portal` / `simulation` / `core` changes (ZATCA's own guidance: "no other changes should be required"). The wrong template gives a 400 on the compliance CSID call. fatoora-kit picks the template from `ZatcaEnv`.

Full endpoint URLs (production shown; swap the segment):

| Purpose | URL |
|---|---|
| Compliance CSID | `https://gw-fatoora.zatca.gov.sa/e-invoicing/core/compliance` |
| Compliance invoice checks | `https://gw-fatoora.zatca.gov.sa/e-invoicing/core/compliance/invoices` |
| Production CSID (request, `PATCH` renew) | `https://gw-fatoora.zatca.gov.sa/e-invoicing/core/production/csids` |
| Reporting | `https://gw-fatoora.zatca.gov.sa/e-invoicing/core/invoices/reporting/single` |
| Clearance | `https://gw-fatoora.zatca.gov.sa/e-invoicing/core/invoices/clearance/single` |

Do not pin ZATCA TLS certificates: they rotate without notice (announcement 2025-06-02). Behind a proxy use `ZatcaEnv.make({ name, baseUrl })` or Promise `baseUrl`.

## FATOORA portal: generate an OTP

URL: **https://fatoora.zatca.gov.sa/** (also reachable from the FATOORA tile on the ZATCA taxation portal, ERAD).

| Step | Action |
|---|---|
| 1 | Open https://fatoora.zatca.gov.sa/ in a browser that is not part of the EGS |
| 2 | Log in with the taxpayer's ERAD credentials (TIN or the email registered with ZATCA, plus password). The FATOORA portal uses single sign-on with the taxation portal (forum 242). These credentials differ from the Developer Portal ones |
| 3 | Tile **"Onboard new solution unit/device"**, then "Generate OTP code" |
| 4 | Enter how many OTPs: 1 or more, **up to 100 per request**, one per EGS unit to onboard |
| 5 | The portal shows the OTPs (valid **1 hour**); copy them or download a file |
| 6 | Enter the OTP into the EGS within the hour: `egs.onboard({ otp })` |

Renewal: tile **"Renew Existing Cryptographic Stamp Identifier (CSID)"**, same steps, then `egs.renew({ otp })`.

Automatic option (not supported by fatoora-kit): the taxpayer opens the FATOORA portal from inside the EGS and the EGS reads the OTP from a response header; this works for a single EGS only (Detailed Technical Guideline 3.3.2.1). With fatoora-kit the OTP is passed explicitly, so give the user a form or a CLI prompt. There is no OTP API.

Bulk provisioning: generate N OTPs, download the file, feed one OTP to each EGS (forum 828, a community member's workflow).

## Who can generate OTPs

| Question | Answer | Source |
|---|---|---|
| Who may log in? | Taxpayers registered on the main portal (ERAD) for VAT with TRN status **Active** or **Reactive** | Detailed Technical Guideline 3.3.1.1 |
| Deregistered or suspended taxpayers | No access (90 days read-only after a status change, no OTP generation) | same |
| Which person inside the company? | Only the taxpayer's **main account** (the primary ERAD login: TIN or registered email + password) can generate OTPs. Sub-users cannot | Fatoora Portal Manual 1.A; confirmed by practitioners |
| Can a software vendor do it for the customer? | The portal is for taxpayers. A forum question from a foreign provider (forum 8558) is unanswered. Practical flow: the **taxpayer** generates the OTPs and gives them to the integrator, who completes onboarding. **Verify on zatca.gov.sa** whether delegated access exists | forum 8558 (unanswered) |
| Do solution providers need their own Saudi VAT number? | Not answered in the archive: **verify on zatca.gov.sa** | forum 8558, 8651 |
| Can a customer's VAT number be on someone else's EGS? | The certificate's VAT number is the only one allowed on invoices signed with it (`certificate-permissions`, forum 668) | forum 668 |

Treat the ERAD login as a secret of the taxpayer: do not ask for it; ask for OTPs.

## Simulation portal

| Step | Action |
|---|---|
| 1 | Log in at https://fatoora.zatca.gov.sa/ with ERAD credentials |
| 2 | Click **"FATOORA Portal Simulation"** (top right) |
| 3 | Accept the terms and conditions (checkbox, Next) |
| 4 | Tile "Onboard new solution unit/device": number of OTPs, possibly a reCAPTCHA, then the OTPs (valid 1 hour) |
| 5 | Use `ZatcaEnv.Simulation` and a **real** VAT number (the taxpayer's own) |

Switch back with "FATOORA Portal" (top right). Devices onboarded in simulation are listed (and can be revoked) separately from production ones.

Notes from the forum:

- A real OTP from the simulation portal is required; developer-portal OTPs do not work (forum 2337, 6974). Invalid-OTP there usually means a wrong environment (OTP made in the normal portal, not "FATOORA Portal Simulation"), an expired or used OTP, or a CSR template mismatch.
- ZATCA-side Invalid-OTP in simulation has been reported repeatedly with everything correct (forum 3102 in 2024, January and June 2026 threads; 8488 random Invalid-OTP/Invalid-CSR/timeouts). Live 2026-12-09: fresh OTPs from two simulation lists got the same `400 Invalid-OTP` as a made-up `000000`, from fatoora-kit, curl and another client. Escalate to sp_support@zatca.gov.sa and E-invoicing@zatca.gov.sa with that comparison.
- Portal OTP list CSV downloads quote every value (`"123456"`): parse them as CSV, or the quotes are sent and the OTP is "invalid".
- Simulation OTP checks changed over time: in January 2026 a user observed that onboarding and renewal OTPs were accepted interchangeably (forum 9585, no staff answer). Do not rely on that: use the onboarding OTP for onboarding and the renewal OTP for renewal.

## Developer portal and sandbox

| Item | URL / fact |
|---|---|
| Developer Portal and Integration Sandbox | https://sandbox.zatca.gov.sa/ (registration with its own credentials, different from FATOORA portal) |
| SDK download (Java, "fatoora" CLI, schematrons, sample XML) | https://sandbox.zatca.gov.sa/downloadSDK (announcements; needs Java 11 for R3.4.x) |
| Web XML validator | https://sandbox.zatca.gov.sa/TestXML (announcements) |
| API documentation | Swagger files on the Integration Sandbox page after login |
| Sandbox gateway | `https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal` |

Sandbox facts:

- It uses test CSIDs and **dummy data**. Anything submitted is not acknowledged or approved by ZATCA. Test CSIDs cannot be used in the core solution.
- **OTP**: the official source is the Integration Sandbox page of the developer portal (https://sandbox.zatca.gov.sa/, free developer account). Live test 2026-12-09: the sandbox gateway accepted any value (`123345`, `000000`, `987654` all got `200 ISSUED`, fixed `requestID` 1234567890123). Use the portal OTP anyway: ZATCA can turn the check on. Never use a sandbox OTP against simulation or production.
- **Production CSID is canned** (live 2026-12-09): `POST /developer-portal/production/csids` returns the SDK's sample certificate (subject "Maximum Speed Tech Supply LTD", serial `1100003803C5F74023B3FC5C5F000100003803`, issuer `PRZEINVOICESCA4-CA`) whatever CSR was sent. The compliance CSID is genuine for your key. So in the sandbox, invoices only verify when signed with the SDK sample key `Data/Certificates/ec-secp256k1-priv-key.pem`; with your own key fatoora-kit's pre-submit check fails `signatureValue` ("does not verify with the embedded certificate's public key"). fatoora-kit: `Signer.layerSandbox(pem)` (Promise `signer: { sandboxKey: pem }`), and its pre-submit `signatureValue` fix says so in the sandbox; see the fatoora-kit skill, `references/recipes.md` ("Sandbox: sign with the SDK sample key").
- **Rate limit**: the burst of compliance invoice checks during onboarding can get `429` (`FatooraUnavailable`); call `onboard` again, it resumes.
- With the SDK key, a full run (onboard, report simplified, clear standard) returned `REPORTED` and `CLEARED`, HTTP 200, no warnings (live 2026-12-09).
- The VAT number used for a test CSID must equal the one in every later test invoice, note, QR and renewal CSR done with it. A new VAT number needs a new CSID. Official sample numbers: seller `399999999900003`, buyer `399999999800003`. Any 15-digit `3…3` dummy works.
- Behaviour switches: clearance-enabled and clearance-disabled variants of reporting/clearance exist in the sandbox; the clearance API answers **303** when clearance is disabled (Developer Portal Manual 2.3.11).
- A seller-address non-compliance is accepted as a warning in the sandbox (Manual table 2) while core stricter validations (referential checks, security features) apply later: pass sandbox does not guarantee pass in production.

## OTP facts

| Fact | Value | Source |
|---|---|---|
| Validity | 1 hour from generation | Portal manuals, forum 245 |
| Use | Single use (kit: a retried `onboard` reuses the saved compliance CSID and does not burn another OTP) | Kit behaviour, docs/03-onboarding.md |
| Quantity | Up to 100 per request; one per EGS unit | Detailed Technical Guideline 3.3.2.1 |
| Types | Onboarding OTP and renewal OTP (separate portal tiles) | Portal manuals |
| Where it goes | `OTP` header of `POST /compliance` and `PATCH /production/csids` | API |
| API to get one | None. Must come from the portal | forum 253, 828 |
| Error | `Invalid-OTP` "The provided OTP is invalid" | forum 2337, 4028, 6974 |

## Other portal functions

| Tile | Use |
|---|---|
| View list of solutions and devices | See every onboarded EGS with status; **revoke** a CSID (irreversible; onboard again as a new device) |
| E-invoicing statistics | Last 12 months: accepted, accepted with warnings, rejected, with CSV of errors/warnings |
| API Documentation | Redirects to the Developer Portal (separate credentials) |

## Moving sandbox, simulation, production

An EGS is bound to the environment it was created in (`EgsNotReady` otherwise). Promotion means **new EGS records**, each onboarded with its own OTP.

| Stage | Do |
|---|---|
| Sandbox | Build against `ZatcaEnv.Sandbox` with dummy data. Run every flow you will use: standard (B2B) and simplified (B2C) invoices, credit/debit notes, prepayment, discounts, exemptions, foreign currency. Use `ZatcaTest` for unit tests |
| Simulation | Make real EGS records with the taxpayer's real seller data (VAT number, CRN, address as registered). Ask the taxpayer for simulation OTPs. Onboard and push real-looking test invoices. Test renewal and the outbox |
| Production | Provide `ZatcaEnv.Production` and a new store/KMS (or new EGS ids). Ask the taxpayer for production OTPs. Onboard each device, issue the first real invoice, check the FATOORA portal statistics |

Rules:

- Use separate stores (or at least separate EGS ids) per environment; keep simulation records away from production ones. `Egs.list({ env })` filters by environment.
- Never reuse a sandbox/simulation key or certificate in production.
- Configure with `ZatcaEnv.layerConfig` (`ZATCA_ENV`, optional `ZATCA_BASE_URL`) so the same build runs everywhere.
- Seller data (name, address, CRN) must match what ZATCA holds for the taxpayer from simulation on; sandbox accepts dummy data.
- Run the same code path in all environments; a `ZatcaEnv` swap is the only change.

## Access checklist

| Item | Who | Done when |
|---|---|---|
| Developer Portal account (optional but useful: Swagger, SDK, validator) | Developer | Can log in to https://sandbox.zatca.gov.sa/ |
| Sandbox onboarding works | Developer | `egs.onboard({ otp: "<OTP>" })` returns `stage: "production"` |
| Taxpayer ERAD access | Taxpayer | Can open https://fatoora.zatca.gov.sa/ with TRN Active/Reactive |
| Simulation OTPs | Taxpayer | Developer holds fresh OTPs (1 hour) |
| Production OTPs | Taxpayer | Fresh OTP per device at go-live time |
| Wave and go-live date | Taxpayer / adviser | **Verify on zatca.gov.sa** |
