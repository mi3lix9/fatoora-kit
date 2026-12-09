/**
 * Record <-> JSON text, with optional AES-256-GCM encryption of the secrets.
 *
 * Encrypted fields (when an `encryptionKey` is configured): the local private
 * key PEM and the compliance / production CSID secrets. Each becomes
 * `enc:v1:<base64(iv || ciphertext+tag)>`, authenticated with the record id and
 * the field name as additional data, so a ciphertext cannot be moved to another
 * record or field. Everything else is stored as plain JSON.
 */
import { Effect, Predicate, Redacted, Schema } from "effect"
import { Base64 } from "effect/encoding"
import { Record } from "../Egs/Record.js"
import { EgsStoreError } from "../Errors.js"

const PREFIX = "enc:v1:"
const IV_BYTES = 12
const KEY_BYTES = 32

/** Seals and opens individual secret strings. */
export interface Cipher {
  readonly seal: (input: { readonly aad: string; readonly plain: string }) => Effect.Effect<string, EgsStoreError>
  readonly open: (input: { readonly aad: string; readonly sealed: string }) => Effect.Effect<string, EgsStoreError>
}

const fail = (message: string, cause?: unknown) =>
  new EgsStoreError({ message, ...(cause === undefined ? {} : { cause }) })

const hex = /^[0-9a-fA-F]{64}$/

const keyBytes = (key: Redacted.Redacted<string>): Uint8Array | undefined => {
  const text = Redacted.value(key).trim()
  if (hex.test(text)) return Uint8Array.from(text.match(/../g)!.map((byte) => parseInt(byte, 16)))
  const decoded = Base64.decode(text)
  return decoded._tag === "Success" && decoded.success.length === KEY_BYTES ? decoded.success : undefined
}

/** A fresh random 256-bit key, base64 encoded, for `encryptionKey`. Keep it in your secret manager. */
export const generateEncryptionKey: Effect.Effect<Redacted.Redacted<string>> = Effect.sync(() =>
  Redacted.make(Base64.encode(crypto.getRandomValues(new Uint8Array(KEY_BYTES))))
)

/** Build a cipher from a 32-byte key given as 64 hex characters or base64. */
export const makeCipher = (key: Redacted.Redacted<string>): Effect.Effect<Cipher, EgsStoreError> =>
  Effect.gen(function*() {
    const raw = keyBytes(key)
    if (raw === undefined) {
      return yield* fail("encryptionKey must be 32 bytes, given as 64 hex characters or base64 (see EgsStore.generateEncryptionKey)")
    }
    const cryptoKey = yield* Effect.tryPromise({
      try: () => crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]),
      catch: (cause) => fail("could not import encryptionKey", cause)
    })
    const encoder = new TextEncoder()
    return {
      seal: ({ aad, plain }) =>
        Effect.tryPromise({
          try: async () => {
            const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
            const sealed = new Uint8Array(
              await crypto.subtle.encrypt(
                { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
                cryptoKey,
                encoder.encode(plain)
              )
            )
            const out = new Uint8Array(IV_BYTES + sealed.length)
            out.set(iv, 0)
            out.set(sealed, IV_BYTES)
            return PREFIX + Base64.encode(out)
          },
          catch: (cause) => fail("could not encrypt a secret", cause)
        }),
      open: ({ aad, sealed }) =>
        Effect.tryPromise({
          try: async () => {
            const decoded = Base64.decode(sealed.slice(PREFIX.length))
            if (decoded._tag !== "Success" || decoded.success.length <= IV_BYTES) throw new Error("malformed ciphertext")
            const bytes = decoded.success
            const plain = await crypto.subtle.decrypt(
              { name: "AES-GCM", iv: bytes.slice(0, IV_BYTES), additionalData: encoder.encode(aad) },
              cryptoKey,
              bytes.slice(IV_BYTES)
            )
            return new TextDecoder().decode(plain)
          },
          catch: (cause) =>
            fail("could not decrypt a secret: wrong encryptionKey, or the stored record was modified", cause)
        })
    }
  })

const recordCodec = Schema.toCodecJson(Record)
const toJson = Schema.encodeSync(recordCodec)
const fromJson = Schema.decodeUnknownEffect(recordCodec)

type Json = { [k: string]: unknown }

/** The secret strings inside an encoded record: [field name, container, key]. */
const secretSlots = (json: Json): ReadonlyArray<readonly [string, Json, string]> => {
  const slots: Array<readonly [string, Json, string]> = []
  if (Predicate.isObject(json.key) && json.key._tag === "Local") slots.push(["key", json.key, "privateKeyPem"])
  for (const name of ["compliance", "production"] as const) {
    const credentials = json[name]
    if (Predicate.isObject(credentials)) slots.push([`${name}.secret`, credentials, "secret"])
  }
  return slots
}

/** Encode a record as JSON text, sealing its secrets when a cipher is given. */
export const encodeRecord = (record: Record, cipher: Cipher | undefined): Effect.Effect<string, EgsStoreError> =>
  Effect.gen(function*() {
    const json = yield* Effect.try({
      try: () => toJson(record) as Json,
      catch: (cause) => fail(`could not encode record "${record.id}"`, cause)
    })
    if (cipher !== undefined) {
      for (const [field, holder, name] of secretSlots(json)) {
        holder[name] = yield* cipher.seal({ aad: `${record.id}|${field}`, plain: holder[name] as string })
      }
    }
    return JSON.stringify(json)
  })

/** Parse JSON text into a validated `Record`, opening sealed secrets. */
export const decodeRecord = (text: string, cipher: Cipher | undefined): Effect.Effect<Record, EgsStoreError> =>
  Effect.gen(function*() {
    const parsed = yield* Effect.try({
      try: (): unknown => JSON.parse(text),
      catch: (cause) => fail("stored record is not valid JSON", cause)
    })
    if (!Predicate.isObject(parsed)) return yield* fail("stored record is not a JSON object")
    const json: Json = parsed
    const id = Predicate.isString(json.id) ? json.id : "?"
    for (const [field, holder, name] of secretSlots(json)) {
      const value = holder[name]
      if (Predicate.isString(value) && value.startsWith(PREFIX)) {
        if (cipher === undefined) {
          return yield* fail(`record "${id}" is encrypted but no encryptionKey was configured`)
        }
        holder[name] = yield* cipher.open({ aad: `${id}|${field}`, sealed: value })
      }
    }
    return yield* fromJson(json).pipe(
      // The schema error is dropped on purpose: it could echo secret values.
      Effect.mapError(() => fail(`stored record "${id}" does not match the Record schema`))
    )
  })
