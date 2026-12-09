import { secp256k1 } from "@noble/curves/secp256k1.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { describe, expect, it } from "vitest"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Zatca, ZatcaError, conformance } from "../../src/promise.js"
import type { CallbackSigner, CallbackStore, RecordJson } from "../../src/promise.js"
import { fatoora as fakeFatoora, layer as testLayer } from "../../src/Testing/index.js"
import { egsInput, seller } from "../e2e/helpers.js"

const lines = [{ name: "Latte", quantity: 2, unitPrice: "14.00" }] as const

const create = (test: Parameters<typeof testLayer>[0] = {}) => Zatca.create({ env: "sandbox", layer: testLayer(test) })

describe("fatoora-kit/promise", () => {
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
const callbackStore = (options: { readonly bumpOnAdvance?: boolean } = {}): CallbackStore & { readonly rows: Map<string, RecordJson> } => {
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
    list: async (filter) =>
      [...rows.values()].filter((r) =>
        (filter?.vatNumber === undefined || r.seller.vatNumber === filter.vatNumber) && (filter?.env === undefined || r.env === filter.env)
      ),
    remove: async (id) => void rows.delete(id),
    advance: (id, sign) => {
      const run = chain.then(async () => {
        const row = rows.get(id)!
        const { value, head } = await sign(row.chain)
        rows.set(id, { ...row, chain: head, version: options.bumpOnAdvance === false ? row.version : row.version + 1 })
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

describe("zatca.validate without an EGS", () => {
  it("checks the PIH only when previousHash is given", async () => {
    await using zatca = await Zatca.create({ env: "sandbox", fatoora: fakeFatoora() })
    const egs = await zatca.egs.make(egsInput("egs-1"))
    await egs.onboard({ otp: "123345" })
    const first = await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines }))
    const second = await egs.sign(await zatca.invoice.simplified({ number: "INV-2", lines }))
    const pihCodes = (report: { readonly errors: ReadonlyArray<{ readonly category: string; readonly code: string }> }) =>
      report.errors.filter((e) => e.category === "PIH").map((e) => e.code)
    // No chain context: PIH is not checked.
    expect(pihCodes(await zatca.validate(second.xml))).toEqual([])
    // The hash of the invoice before it: valid.
    const chained = await zatca.validate(second.xml, { previousHash: first.hash })
    expect(pihCodes(chained)).toEqual([])
    expect(chained.valid).toBe(true)
    // Any other hash: KSA-13.
    const broken = await zatca.validate(second.xml, { previousHash: second.hash })
    expect(pihCodes(broken)).toEqual(["KSA-13"])
    expect(broken.valid).toBe(false)
  })
})

describe("the layer option of Zatca.create", () => {
  it("accepts ZatcaTest.layer() without an Outbox: submit works, the outbox methods fail", async () => {
    await using zatca = await Zatca.create({ env: "sandbox", layer: testLayer({ fatoora: ["reported"] }) })
    const egs = await zatca.egs.make(egsInput("egs-1"))
    await egs.onboard({ otp: "123345" })
    const signed = await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines }))
    expect((await egs.submit(signed)).status).toBe("REPORTED")
    await expect(zatca.outbox.pending()).rejects.toBeInstanceOf(ZatcaError)
  })
})

describe("the outbox option of Zatca.create", () => {
  const dirs = () => ({ store: mkdtempSync(join(tmpdir(), "zatca-store-")), outbox: mkdtempSync(join(tmpdir(), "zatca-outbox-")) })

  it("outbox: true with a persistent store is refused at create, with the durable alternative", async () => {
    const { store } = dirs()
    for (const persistent of [{ path: store }, callbackStore()]) {
      const failure = (await Zatca.create({ env: "sandbox", store: persistent, outbox: true, fatoora: fakeFatoora() }).catch((e: unknown) => e)) as ZatcaError
      expect(failure).toBeInstanceOf(ZatcaError)
      expect(failure._tag).toBe("InvalidInput")
      expect(failure.message).toMatch(/memory/)
      expect(failure.fix).toContain("outbox: { path")
    }
  })

  it("outbox: { path } survives a restart: the queued invoice is a file and the next instance sees it", async () => {
    const { store, outbox } = dirs()
    let queuedId: string
    {
      await using zatca = await Zatca.create({ env: "sandbox", store: { path: store }, outbox: { path: outbox }, fatoora: fakeFatoora({ fatoora: ["unavailable"] }) })
      const egs = await zatca.egs.make(egsInput("egs-1"))
      await egs.onboard({ otp: "123345" })
      const signed = await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines }))
      expect((await egs.submit(signed)).status).toBe("QUEUED")
      queuedId = signed.invoice.uuid
    }
    expect(readdirSync(outbox).filter((name) => name.endsWith(".json"))).toEqual([`${queuedId}.json`])
    await using again = await Zatca.create({ env: "sandbox", store: { path: store }, outbox: { path: outbox }, fatoora: fakeFatoora() })
    expect(await again.outbox.pending()).toMatchObject([{ id: queuedId, egsId: "egs-1", status: "pending" }])
  })

  it("outbox: true with the in-memory store still works", async () => {
    await using zatca = await Zatca.create({ env: "sandbox", outbox: true, fatoora: fakeFatoora({ fatoora: ["unavailable"] }) })
    const egs = await zatca.egs.make(egsInput("egs-1"))
    await egs.onboard({ otp: "123345" })
    const queued = await egs.submit(await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines })))
    expect(queued.status).toBe("QUEUED")
    expect(await zatca.outbox.pending()).toHaveLength(1)
  })
})

describe("callback stores and the ICV/PIH chain", () => {
  const raced = { icv: 1, hash: "raced-by-a-sign" }
  /** Another process signs: moves the head of the row behind the caller's back. */
  const signBehindTheBack = (store: CallbackStore, id: string) => store.advance(id, async () => ({ value: undefined, head: raced }))

  it("conformance accepts a store that bumps the version on save and on advance", async () => {
    await expect(conformance(callbackStore())).resolves.toBeUndefined()
  })

  it("conformance rejects a store whose advance does not bump the version (a stale save would roll the chain back)", async () => {
    const failure = (await conformance(callbackStore({ bumpOnAdvance: false })).catch((e: unknown) => e)) as ZatcaError
    expect(failure).toBeInstanceOf(ZatcaError)
    expect(failure._tag).toBe("ConformanceError")
    expect(failure.message).toMatch(/^save after advance: /)
  })

  it("a renew that races a sign is retried against the new version and keeps the chain", async () => {
    const base = callbackStore()
    let armed = false
    // The first save after arming is the renewal's; a sign lands right before it, so its version is stale.
    const store: CallbackStore = {
      ...base,
      save: async (record) => {
        if (armed) {
          armed = false
          await signBehindTheBack(base, record.id)
        }
        return base.save(record)
      }
    }
    await using zatca = await Zatca.create({ env: "sandbox", store, fatoora: fakeFatoora() })
    const egs = await zatca.egs.make(egsInput("egs-1"))
    await egs.onboard({ otp: "123345" })
    armed = true
    const status = await egs.renew({ otp: "123345" })
    expect(status.chain).toEqual(raced)
    expect(base.rows.get("egs-1")!.chain).toEqual(raced)
    expect((await egs.sign(await zatca.invoice.simplified({ number: "INV-1", lines }))).invoice.icv).toBe(2)
  })

  it("even a store that never bumps the version on advance does not get its chain rolled back by a renew", async () => {
    const base = callbackStore({ bumpOnAdvance: false })
    let reads = -1
    // Inside the renewal: get 1 is `renew` looking at the record, get 2 the first read of its update. A sign lands after it.
    const store: CallbackStore = {
      ...base,
      get: async (id) => {
        const row = await base.get(id)
        if (reads >= 0 && ++reads === 2) await signBehindTheBack(base, id)
        return row
      }
    }
    await using zatca = await Zatca.create({ env: "sandbox", store, fatoora: fakeFatoora() })
    const egs = await zatca.egs.make(egsInput("egs-1"))
    await egs.onboard({ otp: "123345" })
    reads = 0
    await egs.renew({ otp: "123345" })
    expect(base.rows.get("egs-1")!.chain).toEqual(raced)
  })
})

describe("sandbox signer", () => {
  it("signer: { sandboxKey } makes EGS keys from the SDK key, and create refuses it outside the sandbox", async () => {
    const { SDK_KEY } = await import("../crypto/samples.js")
    await using sandbox = await Zatca.create({ env: "sandbox", signer: { sandboxKey: SDK_KEY() } })
    const egs = await sandbox.egs.make(egsInput("egs-sbx"))
    expect(egs.id).toBe("egs-sbx")
    await expect(Zatca.create({ env: "simulation", signer: { sandboxKey: SDK_KEY() } })).rejects.toThrow(/sandbox only/)
  })
})
