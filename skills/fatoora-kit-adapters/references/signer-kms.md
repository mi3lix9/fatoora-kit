# KMS / HSM signer

The private key stays in the vault; the EGS record holds only `{ _tag: "Ref", ref }`. Requirements (also in `../SKILL.md`):

- key type secp256k1 (AWS KMS `ECC_SECG_P256K1`, usage SIGN_VERIFY; confirm your vault supports it before committing to it);
- `publicKey` = uncompressed SEC1 point, 65 bytes (`0x04 || X || Y`);
- `sign(key, message)`: ECDSA over SHA-256 of `message` (raw message in, vault hashes), DER signature out;
- failures are `CryptoError`.

## Effect

```ts
import { Effect } from "effect"
import { CryptoError, Signer, Zatca } from "fatoora-kit"

// Your vault client (shape is yours; this is what the adapter needs from it).
interface Vault {
  createKey(label: string): Promise<{ readonly keyId: string; readonly publicKey: Uint8Array }> // publicKey: 65-byte point
  publicKey(keyId: string): Promise<Uint8Array>
  signRaw(keyId: string, message: Uint8Array): Promise<Uint8Array> // ECDSA_SHA_256, DER
}

const crypto = <A>(what: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new CryptoError({ message: `${what} failed`, cause }) })

const refOf = (key: Signer.GeneratedKey["key"]) =>
  key._tag === "Ref"
    ? Effect.succeed(key.ref)
    : Effect.fail(new CryptoError({ message: "this signer only handles Ref keys, but the EGS holds a local PEM" }))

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

export const ZatcaLive = (vault: Vault) => Zatca.make({ signer: VaultSigner(vault) }) // plus store, outbox, ...
```

`Egs.make` calls `generate(egsId)` once; `egs.renew({ otp, rotateKey: true })` calls it again for a new key. Every `egs.sign` calls `sign`, so budget the vault's request rate and latency.

## Promise

```ts
import { Zatca } from "fatoora-kit/promise"
import type { CallbackSigner } from "fatoora-kit/promise"

export const vaultSigner = (vault: Vault): CallbackSigner => ({
  generate: async (egsId) => {
    const created = await vault.createKey(`zatca-${egsId}`)
    return { ref: created.keyId, publicKey: created.publicKey }
  },
  publicKey: (ref) => vault.publicKey(ref),
  sign: (ref, message) => vault.signRaw(ref, message)
})

// await using zatca = await Zatca.create({ env: "production", store: ..., signer: vaultSigner(vault) })
```

The callbacks only ever see key ids. A store holding a record with a local PEM key while a Ref-only signer is configured fails `CryptoError` ("holds key ids only"): do not mix. Switching an existing EGS to a vault means creating a new EGS (new key, CSR, onboarding).
