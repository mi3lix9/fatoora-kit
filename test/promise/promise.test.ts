import { secp256k1 } from "@noble/curves/secp256k1.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { describe, expect, it } from "vitest"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Zatca, ZatcaError } from "../../src/promise.js"
import type { CallbackSigner, CallbackStore, RecordJson } from "../../src/promise.js"
import { fatoora as fakeFatoora, layer as testLayer } from "../../src/Testing/index.js"
import { egsInput, seller } from "../e2e/helpers.js"

const lines = [{ name: "Latte", quantity: 2, unitPrice: "14.00" }] as const

const create = (test: Parameters<typeof testLayer>[0] = {}) => Zatca.create({ env: "sandbox", layer: testLayer(test) })

describe("zatca-effect/promise", () => {
  it("the happy path: onboard, sign, report, clear, check, pdf, qr", async () => {
    await using zatca = await create()
    const egs = await zatca.egs.make(egsInput("egs-1"))
    expect((await egs.status()).stage).toBe("created")
    expect((await egs.onboard({ otp: "123345" })).stage).toBe("production")

    const signed = await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines }))
    expect(signed.invoice.icv).toBe(1)
    expect((await egs.check(signed)).errors).toEqual([])
    expect((await egs.submit(signed)).status).toBe("REPORTED")

    const standard = await egs.sign(
      await zatca.invoice.standard({ number: "INV-2", buyer: { ...seller, vatNumber: "399999999800003" }, supplyDate: "2026-12-09", lines })
    )
    const cleared = await egs.clear(standard)
    expect(cleared.status).toBe("CLEARED")
    expect(standard.invoice.pih).toBe(signed.hash)

    expect(zatca.qr.png(signed.qr)[0]).toBe(0x89)
    expect(zatca.qr.svg(signed.qr)).toMatch(/^<svg/)
    expect(new TextDecoder().decode((await zatca.pdf(signed)).subarray(0, 5))).toBe("%PDF-")
    expect(await zatca.pdf({ signed: standard, submitted: cleared })).toBeInstanceOf(Uint8Array)
    expect((await zatca.validate(signed.xml)).valid).toBe(true)
    expect((await zatca.egs.list()).map((h) => h.id)).toEqual(["egs-1"])
    expect((await zatca.egs.load("egs-1")).id).toBe("egs-1")
  })

  it("errors are ZatcaError with _tag, code, issues and retryable", async () => {
    await using zatca = await create({ fatoora: ["rejected:BR-KSA-17", "unavailable"] })
    const egs = await zatca.egs.make(egsInput("egs-1"))
    await egs.onboard({ otp: "123345" })

    const rejected = await egs.submit(await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines }))).catch((e: unknown) => e)
    expect(rejected).toBeInstanceOf(ZatcaError)
    const error = rejected as ZatcaError
    expect(error._tag).toBe("InvoiceRejected")
    expect(error.code).toBe("BR-KSA-17")
    expect(error.issues[0]?.code).toBe("BR-KSA-17")
    expect(error.retryable).toBe(false)
    expect(error.status).toBe(400)

    const down = (await egs.submit(await egs.sign(await zatca.invoice.simplified({ number: "INV-2", lines }))).catch((e: unknown) => e)) as ZatcaError
    expect(down._tag).toBe("FatooraUnavailable")
    expect(down.retryable).toBe(true)

    const bad = (await zatca.invoice.simplified({ number: "INV-3", lines: [] as never }).catch((e: unknown) => e)) as ZatcaError
    expect(bad._tag).toBe("InvalidInput")
    expect(bad.issues.length).toBeGreaterThan(0)

    const missing = (await zatca.egs.load("nope").catch((e: unknown) => e)) as ZatcaError
    expect(missing._tag).toBe("EgsNotFound")
  })

  it("ValidationFailed carries the report errors and nothing is sent", async () => {
    await using zatca = await create()
    const egs = await zatca.egs.make(egsInput("egs-1"))
    await egs.onboard({ otp: "123345" })
    const signed = await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines }))
    const tampered = { ...signed, xml: signed.xml.replace("<cbc:IssueTime>", "<cbc:IssueTime> ") }
    const failure = (await egs.submit(tampered as never).catch((e: unknown) => e)) as ZatcaError
    expect(failure._tag).toBe("ValidationFailed")
    expect(failure.issues.length).toBeGreaterThan(0)
  })

  it("`await using` disposes the runtime; dispose is idempotent", async () => {
    let instance: Awaited<ReturnType<typeof create>>
    {
      await using zatca = await create()
      instance = zatca
      await zatca.egs.make(egsInput("egs-1"))
    }
    await expect(instance.egs.list()).rejects.toBeInstanceOf(ZatcaError)
    await instance.dispose()
    await instance[Symbol.asyncDispose]()
  })

  it("the outbox queues on an outage and drains through each invoice's EGS", async () => {
    await using zatca = await create({ fatoora: ["unavailable"], outbox: true })
    const egs = await zatca.egs.make(egsInput("egs-1"))
    await egs.onboard({ otp: "123345" })
    const queued = await egs.submit(await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines })))
    expect(queued.status).toBe("QUEUED")
    expect(await zatca.outbox.pending()).toHaveLength(1)
    expect(await zatca.outbox.drain()).toMatchObject({ submitted: 1, remaining: 0, stoppedEarly: false })
    expect(await zatca.outbox.pending()).toHaveLength(0)
  })

  it("store: { path, encryptionKey } keeps encrypted records in a directory and a new instance continues the chain", async () => {
    const path = mkdtempSync(join(tmpdir(), "zatca-promise-"))
    const store = { path, encryptionKey: "ab".repeat(32) }
    let hash: string
    {
      await using zatca = await Zatca.create({ env: "sandbox", store, fatoora: fakeFatoora() })
      const egs = await zatca.egs.make(egsInput("egs-1"))
      await egs.onboard({ otp: "123345" })
      hash = (await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines }))).hash
    }
    const [file] = readdirSync(path).filter((name) => name.endsWith(".json"))
    const text = readFileSync(join(path, file!), "utf8")
    expect(text).not.toContain("BEGIN EC PRIVATE KEY")
    expect(text).toContain("enc:v1:")
    await using again = await Zatca.create({ env: "sandbox", store, fatoora: fakeFatoora() })
    const egs = await again.egs.load("egs-1")
    const next = await egs.sign(await again.invoice.simplified({ number: "INV-2", lines }))
    expect(next.invoice.icv).toBe(2)
    expect(next.invoice.pih).toBe(hash)
  })
})

/** A KMS-like signer: the app only ever sees key ids. */
const kms = (): CallbackSigner & { readonly used: Array<string> } => {
  const keys = new Map<string, Uint8Array>()
  const used: Array<string> = []
  return {
    used,
    generate: async (egsId) => {
      const secret = sha256(new TextEncoder().encode(`kms/${egsId}`))
      const ref = `kms-key-${egsId}`
      keys.set(ref, secret)
      return { ref, publicKey: secp256k1.getPublicKey(secret, false) }
    },
    publicKey: async (ref) => secp256k1.getPublicKey(keys.get(ref)!, false),
    sign: async (ref, message) => {
      used.push(ref)
      return secp256k1.sign(message, keys.get(ref)!, { format: "der", prehash: true })
    }
  }
}

/** Your own tables: a Map with async functions and a promise-chain lock standing in for `SELECT ... FOR UPDATE`. */
const callbackStore = (): CallbackStore & { readonly rows: Map<string, RecordJson> } => {
  const rows = new Map<string, RecordJson>()
  let chain: Promise<unknown> = Promise.resolve()
  return {
    rows,
    get: async (id) => rows.get(id) ?? null,
    save: async (record) => {
      const stored = rows.get(record.id)
      if (stored !== undefined && stored.version !== record.version) throw new Error("stale version")
      rows.set(record.id, { ...record, version: record.version + 1 })
    },
    list: async (filter) => [...rows.values()].filter((r) => filter?.vatNumber === undefined || r.seller.vatNumber === filter.vatNumber),
    remove: async (id) => void rows.delete(id),
    advance: (id, sign) => {
      const run = chain.then(async () => {
        const row = rows.get(id)!
        const { value, head } = await sign(row.chain)
        rows.set(id, { ...row, chain: head, version: row.version + 1 })
        return value
      })
      chain = run.catch(() => undefined)
      return run as never
    }
  }
}

describe("your own store and signer as callbacks", () => {
  it("20 concurrent signs get distinct ICVs; the key stays in the KMS; rows are plain JSON", async () => {
    const store = callbackStore()
    const signer = kms()
    await using zatca = await Zatca.create({ env: "sandbox", store, signer, fatoora: fakeFatoora() })
    const egs = await zatca.egs.make(egsInput("egs-1"))
    await egs.onboard({ otp: "123345" })
    const infos = await Promise.all(Array.from({ length: 20 }, (_, n) => zatca.invoice.simplified({ number: `C-${n}`, lines })))
    const signed = await Promise.all(infos.map((info) => egs.sign(info)))
    expect(signed.map((s) => s.invoice.icv).sort((a, b) => a! - b!)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
    expect((await egs.status()).chain.icv).toBe(20)
    const row = store.rows.get("egs-1")!
    expect(row.key).toEqual({ _tag: "Ref", ref: "kms-key-egs-1" })
    expect(JSON.stringify(row)).not.toContain("PRIVATE KEY")
    expect(signer.used.length).toBeGreaterThan(20)
    expect((await egs.submit(signed[0]!)).status).toMatch(/REPORTED|ALREADY/)
  })

  it("a failing sign inside advance keeps its original error and leaves the head alone", async () => {
    const store = callbackStore()
    await using zatca = await Zatca.create({ env: "sandbox", store, signer: kms(), fatoora: fakeFatoora() })
    const egs = await zatca.egs.make(egsInput("egs-1", ["simplified"]))
    await egs.onboard({ otp: "123345" })
    const standardInfo = await zatca.invoice.standard({ number: "INV-S", buyer: { ...seller, vatNumber: "399999999800003" }, supplyDate: "2026-12-09", lines })
    const failure = (await egs.sign(standardInfo).catch((e: unknown) => e)) as ZatcaError
    expect(failure._tag).toBe("EgsNotReady")
    expect(store.rows.get("egs-1")!.chain.icv).toBe(0)
  })
})
