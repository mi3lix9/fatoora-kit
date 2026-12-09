# Operations: storage, keys, outbox, renewal, monitoring, testing

Sources: `docs/08-storage.md`, `docs/05-submitting.md`, `docs/03-onboarding.md`, `docs/10-testing.md`, `docs/09-promise-api.md`, `skills/fatoora-kit-adapters/{SKILL.md,references/custom-store.md,references/signer-kms.md}`, `src/Egs/Handle.ts`; ZATCA side from `.agents/skills/zatca-fatoora/references/xml-standard/api-onboarding.md` (chain-state persistence, SSL handling), `.agents/skills/zatca-fatoora/references/operations/announcements/digest-breaking-changes-and-api.md`, `internal/zatca/official/pdf/{E-Invoicing-Implementation-Resolution-en-2023-05-19.txt,Fatoora-Portal-User-Manual-en.txt,Security-Features-Implementation-Standards-v1.2-2023-05-19.txt}`; forum `clearance/9462`, `portal/9585` (`internal/zatca/forum/`).

## Contents

- [Production readiness checklist](#production-readiness-checklist)
- [Storing EGS records and keys](#storing-egs-records-and-keys)
- [Key custody: KMS or HSM](#key-custody-kms-or-hsm)
- [One chain, many instances](#one-chain-many-instances)
- [Outbox for outages](#outbox-for-outages)
- [Renewal before expiry](#renewal-before-expiry)
- [Monitoring and warnings](#monitoring-and-warnings)
- [Archiving and retention](#archiving-and-retention)
- [Backup and recovery](#backup-and-recovery)
- [Testing with ZatcaTest](#testing-with-zatcatest)
- [Security notes](#security-notes)

## Production readiness checklist

| Check | Done when |
|---|---|
| Durable store | `EgsStore.layerSql` / `layerFile` (or a proven custom store); never memory |
| Store proven | `EgsStore.conformance` / `conformance` passes in CI against the real engine |
| Secrets encrypted | `encryptionKey` from a secret manager, or KMS refs only |
| Outbox | durable (`layerSql`, `layerFile` or `{ path }`) with one scheduled `drain` |
| Renewal job | alerts at `status.warnings`; a person can get a renewal OTP in time |
| Archive | signed XML, cleared XML, PDF and ZATCA result stored per invoice |
| Clock | NTP on every signing host |
| Env | `ZATCA_ENV=production`, production OTPs, no sandbox records |
| Monitoring | alerts on rejected invoices, queue age, 401s, certificate expiry |
| Rehearsed | simulation run end to end, including renewal and outage |

## Storing EGS records and keys

The store holds, per EGS: identity, key (or KMS reference), compliance and production CSIDs (token + secret), certificate expiry, and the chain head (`icv`, `hash`). It is the single source of truth for the chain.

| Layer | Storage | Use |
|---|---|---|
| `EgsStore.layerMemory` | process memory | tests, demos (lost on restart) |
| `EgsStore.layerFile({ dir, encryptionKey?, lockTimeout?, lockStaleAfter? })` | one JSON file per EGS, atomic writes, lock files, owner-only permissions; needs `FileSystem` (`@effect/platform-node`) | single host |
| `EgsStore.layerSql({ table?, encryptionKey? })` | one row per EGS; Postgres, MySQL, SQLite (SQL Server untested); refuses ClickHouse and Cloudflare D1 | multiple instances |
| Your own `EgsStore` / Promise `CallbackStore` | anything with transactions | D1, DynamoDB, etc. |

```ts
import { PgClient } from "@effect/sql-pg"
import { Effect, Layer, Redacted } from "effect"
import { EgsStore, Outbox, Zatca, ZatcaEnv } from "fatoora-kit"

const pg = PgClient.layer({ url: Redacted.make(process.env.DATABASE_URL ?? "") })
// Create the tables once (idempotent), or run EgsStore.migrations / Outbox.migrations with a Migrator.
const tables = Layer.effectDiscard(Effect.andThen(EgsStore.createTable(), Outbox.createTable())).pipe(Layer.provideMerge(pg))

export const ZatcaLive = Zatca.make({
  store: EgsStore.layerSql({ table: "zatca_egs", encryptionKey: Redacted.make(process.env.ZATCA_STORE_KEY ?? "") }).pipe(Layer.provide(tables)),
  outbox: Outbox.layerSql({ table: "zatca_outbox" }).pipe(Layer.provide(tables))
}).pipe(Layer.provide(ZatcaEnv.Production))
```

Promise:

```ts
import { Zatca } from "fatoora-kit/promise"

await using zatca = await Zatca.create({
  env: "production",
  store: { path: "/var/lib/zatca/egs", encryptionKey: process.env.ZATCA_STORE_KEY ?? "" }, // needs @effect/platform-node
  outbox: { path: "/var/lib/zatca/outbox" } // durable. `outbox: true` is memory and refused with a persistent store
})
```

Encryption key: 32 bytes as 64 hex characters or base64; make one with `yield* EgsStore.generateEncryptionKey`. It encrypts private keys and CSID secrets with AES-256-GCM. Keep it in a secret manager, outside the database, and back it up: **losing it loses the stored secrets**. Table names: letters, digits, underscores; give each migration loader its own migrations table.

Custom store contract (details in skill `fatoora-kit-adapters`):

| Method | Contract |
|---|---|
| `get(id)` / `list({ vatNumber?, env? })` / `remove(id)` | read, filter, delete (unknown id is not an error) |
| `save(record)` | insert or replace; **reject a stale `version`**, store `version + 1` |
| `advance(id, f)` | under a lock: read the head, run `f(head)`, store the returned head **and `version + 1`**, return its value; if `f` fails the head is unchanged; calls for one id are serialized |

Prove it: `EgsStore.conformance(Layer)` (Effect) or `await conformance(callbackStore)` (Promise): get/save/list/remove, stale version, failing `advance`, secrets round trip, 50 concurrent `advance` calls give 50 distinct consecutive ICVs. Run it in CI against the real database, not a mock.

## Key custody: KMS or HSM

Default: a PEM private key inside the EGS record (encrypt it). For stronger custody, plug a `Signer`; the record then holds only `{ _tag: "Ref", ref }` and the key never leaves the vault.

| Requirement | Value |
|---|---|
| Key type | **secp256k1** (AWS KMS `ECC_SECG_P256K1`, SIGN_VERIFY). Confirm your vault supports it; P-256 keys are rejected by ZATCA's CA |
| `publicKey` | uncompressed SEC1 point, 65 bytes (`0x04 || X || Y`); strip the SPKI wrapper KMS returns |
| `sign(key, message)` | ECDSA over **SHA-256 of the raw message** (KMS: message type RAW, `ECDSA_SHA_256`), return **DER** |
| Failures | `CryptoError` |
| Load | one `sign` call per invoice: budget vault latency and rate limits |

```ts
import { Effect } from "effect"
import { CryptoError, Signer, Zatca } from "fatoora-kit"

interface Vault {
  createKey(label: string): Promise<{ readonly keyId: string; readonly publicKey: Uint8Array }>
  publicKey(keyId: string): Promise<Uint8Array>
  signRaw(keyId: string, message: Uint8Array): Promise<Uint8Array>
}

const crypto = <A>(what: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new CryptoError({ message: `${what} failed`, cause }) })

const refOf = (key: Signer.GeneratedKey["key"]) =>
  key._tag === "Ref" ? Effect.succeed(key.ref) : Effect.fail(new CryptoError({ message: "this signer only handles Ref keys" }))

export const VaultSigner = (vault: Vault) =>
  Signer.make({
    generate: (egsId) =>
      crypto("key generation", async () => {
        const created = await vault.createKey(`zatca-${egsId}`)
        return { key: { _tag: "Ref" as const, ref: created.keyId }, publicKey: created.publicKey }
      }),
    publicKey: (key) => Effect.flatMap(refOf(key), (ref) => crypto("public key", () => vault.publicKey(ref))),
    sign: (key, message) => Effect.flatMap(refOf(key), (ref) => crypto("signing", () => vault.signRaw(ref, message)))
  })

export const ZatcaWithVault = (vault: Vault) => Zatca.make({ signer: VaultSigner(vault) })
```

Do not mix: a record with a local PEM and a Ref-only signer fails `CryptoError`. Moving an existing EGS to a vault means a new EGS (new key, CSR, onboarding). `egs.renew({ otp, rotateKey: true })` calls `generate` again.

## One chain, many instances

- All processes that sign for one EGS id **must share one durable store**. `egs.sign` serializes through `EgsStore.advance` (`FOR UPDATE` in Postgres/MySQL, `BEGIN IMMEDIATE` in SQLite, lock files in the file store).
- Never run two stores for one device, never copy a record to a second machine to sign in parallel, never restore an old backup over a live store (the chain would go back and reuse ICVs).
- Do not sign and discard: a signed document has advanced the chain. If a signed invoice cannot be sent to the customer, it still exists in the chain: submit it (cancel with a credit note if needed).
- Throughput per EGS is bounded by the chain lock and the signer. For many terminals use one EGS per terminal or branch (each has its own chain and CSID), not one EGS for everything.
- Multi-tenant: `Egs.make` per device with a unique `id`; `Egs.list({ vatNumber })` finds a tenant's devices. Seller VAT number must match the certificate; one tenant's OTP and CSIDs only for that tenant.

## Outbox for outages

For **simplified** invoices only. A signed simplified invoice is valid for the customer immediately; ZATCA needs it within 24 hours (BR-KSA-98). With an `Outbox` layer, `egs.submit` on `FatooraUnavailable` stores the invoice and returns `{ status: "QUEUED" }`.

```ts
import { NodeFileSystem } from "@effect/platform-node"
import { Effect, Layer, Schedule } from "effect"
import { Egs, Outbox, Zatca, ZatcaEnv } from "fatoora-kit"

const layer = Zatca.make({
  outbox: Outbox.layerFile({ dir: "./.zatca-outbox" }).pipe(Layer.provide(NodeFileSystem.layer))
})

const drainOnce = Effect.gen(function* () {
  const outbox = yield* Outbox
  const result = yield* outbox.drain({
    submit: (signed) => Effect.flatMap(Egs.load(signed.egsId), (egs) => egs.report(signed))
  })
  console.log(result) // { submitted, failed, rejected, remaining, stoppedEarly }
})

// Run ONE drainer per outbox.
export const worker = drainOnce.pipe(
  Effect.repeat(Schedule.spaced("5 minutes")),
  Effect.provide(layer),
  Effect.provide(ZatcaEnv.Production)
)
```

| Semantics | Detail |
|---|---|
| `enqueue` | idempotent on invoice UUID |
| Order | oldest first |
| Removal | only after `submit` succeeds (200, 202, 208, 409) |
| `FatooraUnavailable` | retried per item (3 times, exponential from 1 s), then the drain stops early; items stay |
| `InvoiceRejected` | item marked `rejected`, kept for a human, skipped unless `retryRejected: true`. Fix the cause and **re-issue** a new invoice |
| Other errors | stays `pending`, `attempts` and `lastError` updated |
| Age | warning logged past `warnAfter` (default 20 h) |
| After a crash | an item may be submitted twice: ZATCA answers 409, harmless |

Outbox backends: `layerMemory` (no restart survival), `layerFile({ dir })`, `layerSql({ table? })`, `Outbox.make({ insert, all, update, remove })`. Promise: `zatca.outbox.pending()`, `zatca.outbox.drain()`.

Standard invoices are never queued: clearance must precede delivery. If clearance fails with `FatooraUnavailable`, the sale waits and you retry the same `Signed`.

If you have no outbox: on `FatooraUnavailable` store the `Signed` yourself and retry the same bytes within 24 hours.

## Renewal before expiry

The production certificate expires (up to 60 months; Security Features standard). Before that, a **fresh renewal OTP** from the taxpayer's FATOORA portal is required, so the human step needs lead time.

```ts
import { Effect } from "effect"
import { Egs } from "fatoora-kit"

export const checkExpiry = (id: string) =>
  Effect.gen(function* () {
    const egs = yield* Egs.load(id)
    const status = yield* egs.status
    // warnings appear 30 days before expiry and after it. Alert the taxpayer to generate a renewal OTP.
    return { id, expiresAt: status.certificate?.expiresAt, warnings: status.warnings }
  })

export const renew = (id: string, otp: string) =>
  Effect.gen(function* () {
    const egs = yield* Egs.load(id)
    const status = yield* egs.renew({ otp, rotateKey: false }) // true: new key pair for the new certificate
    return status.certificate?.expiresAt
  })
```

| Fact | Detail |
|---|---|
| Call | `PATCH /production/csids` with a new CSR and the renewal OTP, authenticated with the current production CSID |
| What the kit stores | the PATCH answer is saved as the new production CSID (`egs.renew` does not run compliance checks afterwards) |
| **Unresolved discrepancy** | a ZATCA moderator describes the PATCH answer as the compliance CSID of the new CSR, after which "repeat the onboarding steps as usual" (compliance checks, then production CSID) at `/production/csids` (forum 524, 3905). The Developer Portal Manual lists "production CSID as part of renewal (requires a test compliance CSID)". If, after `egs.renew`, signed invoices get 401/`invalid-signing-certificate` or HTTP 428, treat it as this case: **verify on zatca.gov.sa**, and as a fallback onboard a new EGS (new OTP) and revoke the old CSID in the portal |
| Saved only on success | nothing changes if ZATCA refuses |
| Chain | ICV and PIH continue unchanged |
| After expiry | `egs.sign` fails `EgsNotReady`; `fix` says renew. If renewal then fails, onboard again as a new EGS |
| OTP type | use a renewal OTP (portal tile "Renew Existing CSID"); a forum report says the simulation environment stopped enforcing onboarding/renewal OTP types in Jan 2026 (forum 9585): do not depend on it |
| 428 | "CSID renewed but not compliant yet": run compliance checks with the returned compliance CSID, then request a production CSID |
| Revocation | the taxpayer can revoke a CSID in the portal; that EGS is dead, onboard a new one |

Schedule the check daily and page someone at 30 days. Test it with `ZatcaTest` (`control.advance("1900 days")`).

## Monitoring and warnings

| Signal | Where | Action |
|---|---|---|
| `status.warnings` | `egs.status` | certificate expiry in 30 days or expired: renew |
| `Submitted.warnings` | every 202 | log code, message, fix; repeated warnings on every invoice mean a data problem to fix at the source |
| `InvoiceRejected` | submit | alert; the invoice must be corrected and re-issued; items in the outbox are marked `rejected` |
| `Unauthorized` | submit | credentials, environment or expired/revoked certificate |
| `FatooraUnavailable` rate | submit | ZATCA incident (for example Jan 2026 slow reporting, forum 9462); outbox absorbs it |
| Outbox `pending()` age | outbox | items older than `warnAfter` (20 h) risk the 24-hour deadline |
| 208 / `ALREADY_SUBMITTED` counts | submit | ZATCA monitors repeats; find out why you resubmit |
| FATOORA portal "E-invoicing statistics" | portal | 12-month counts of accepted, with warnings, rejected, plus CSV details |
| Chain head | `egs.status.chain` | `ICV-AHEAD` or `KSA-13` in checks means a store or concurrency bug |

Do not log `egs.record` or store rows (private keys, CSID secrets), and do not paste `Signed.xml` into third-party tools: it holds customer and tax data.

## Archiving and retention

- The Resolution requires protection of invoices from alteration or deletion and the ability to archive them offline in the specified format. Keep, per invoice: signed XML, cleared XML (standard), the PDF/A-3, the ZATCA response and warnings, ICV, hash.
- Store XML as text exactly as returned; never reformat.
- **The legal retention period is not in the sources we hold. Verify on zatca.gov.sa** (VAT Implementing Regulation art. 66 on record keeping) before choosing a deletion policy.
- Cleared XML is returned once; an already-cleared invoice (208) returns it again but ZATCA may contact heavy repeaters. Persist the first answer in the same transaction as your invoice record.

## Backup and recovery

| Item | Rule |
|---|---|
| Database / store backups | include the chain head; restore only to a state that is not behind ZATCA (restoring an old backup reuses ICVs) |
| Encryption key / KMS key | back up separately from the data |
| Lost store | the EGS cannot sign with the right chain: onboard a **new** EGS (new OTP, new key, new CSID); the old CSID can be revoked in the portal. Verify with ZATCA how it treats the new device's chain (**verify on zatca.gov.sa**) |
| Chain drift | `egs.check(signed, { previousHash })` and `egs.status.chain` show the head; `ICV-AHEAD` means the store lost writes |

## Testing with ZatcaTest

`ZatcaTest.layer(options)` from `fatoora-kit/testing` is a whole fake ZATCA: store, signer (deterministic keys), fake FATOORA (real X.509 test CA, the six compliance checks, duplicate detection), `ZatcaEnv` (sandbox), a frozen clock (`2026-12-09T09:00:00Z`) and seeded UUIDs, so the same input gives byte-identical XML.

```ts
import { Effect } from "effect"
import { Egs, Invoice } from "fatoora-kit"
import type { Invoice as InvoiceNs } from "fatoora-kit"
import { ZatcaTest } from "fatoora-kit/testing"

declare const seller: InvoiceNs.Seller

const program = Effect.gen(function* () {
  const egs = yield* Egs.make({
    id: "t1",
    seller,
    device: { solution: "Acme POS", model: "X1", serial: "0001" },
    branch: { name: "Main", industry: "Retail" },
    issues: ["simplified"]
  })
  yield* egs.onboard({ otp: "any" })
  const signed = yield* egs.sign(
    yield* Invoice.simplified({ number: "T-1", lines: [{ name: "Latte", quantity: 1, unitPrice: "14.00" }], payment: { means: "cash" } })
  )
  const failure = yield* Effect.flip(egs.submit(signed)) // first scripted outcome
  const control = yield* ZatcaTest.Control
  return { tag: failure._tag, calls: (yield* control.calls).length }
})

export const run = Effect.runPromise(program.pipe(Effect.provide(ZatcaTest.layer({ fatoora: ["rejected:BR-KSA-17"] }))))
```

| Option | Use |
|---|---|
| `fatoora` | scripted outcomes for `report` / `clear`, consumed in order, then success: `"reported"`, `"cleared"`, `"already-submitted"`, `` `warning:${code}` ``, `` `rejected:${code}` ``, `"unavailable"`, `"unauthorized"` |
| `compliance` | outcomes for the onboarding sample checks |
| `otp` | accept only this OTP (test the wrong-OTP path) |
| `env`, `now`, `seed`, `store`, `outbox`, `certificateValidityDays` | environment, clock, determinism, own store, in-memory outbox, certificate length |

`Control`: `calls` (what reached the fake), `script`, `scriptCompliance`, `setTime`, `advance("31 days")`. Promise: `Zatca.create({ env: "sandbox", layer: ZatcaTest.layer({ outbox: true }) })` or `fatoora: ZatcaTest.fatoora(...)`.

What to test: each invoice kind your product issues; rejection and warning handling; outage then outbox drain; duplicate answers (`"already-submitted"`); certificate expiry via `advance`; restart (store round trip); your store (`conformance`). The fake does not replace ZATCA: always rehearse in the sandbox and simulation, which apply real validations (and production adds more, see [02](02-getting-access.md#developer-portal-and-sandbox)).

Check invoices produced elsewhere without ZATCA: `zatca.validate(xml, { previousHash })` / `PreSubmit.validate`.

## Security notes

- Secrets live in the store/KMS only; never in logs, tickets, source or this skill's examples.
- Do not pin ZATCA's TLS certificates (they rotate without notice, announcement 2025-06-02); keep standard TLS validation. The old host `gw-apic-gov.gazt.gov.sa` was decommissioned 2025-09-14.
- Keep the clock correct (NTP): issue date must not be in the future (BR-KSA-04) and signing time/QR timestamp come from it.
- ZATCA developer forum posts often contain pasted keys and CSIDs; never copy them, and rotate any credential you pasted anywhere public.
