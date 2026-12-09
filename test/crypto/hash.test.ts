import { it } from "@effect/vitest"
import { Effect } from "effect"
import { expect } from "vitest"
import * as Hash from "../../src/Hash.js"
import { XmlError } from "../../src/Errors.js"
import { canonicalize, parse } from "../../src/Xml/index.js"
import { readGolden, readSample, sampleFiles } from "./samples.js"

const golden = readGolden<Record<string, string>>("hashes.json")

// Proves: our parse + strip + C14N 1.1 + SHA-256 is byte-identical to `fatoora -generateHash`
// (whitespace left around the removed nodes included).
for (const rel of sampleFiles()) {
  it.effect(`Hash.invoice equals the SDK on ${rel}`, () =>
    Effect.gen(function*() {
      expect(yield* Hash.invoice(readSample(rel))).toBe(golden[rel])
    }))
}

it.effect("parse rejects malformed XML with XmlError", () =>
  Effect.gen(function*() {
    const error = yield* Effect.flip(parse("<a><b></a>"))
    expect(error).toBeInstanceOf(XmlError)
  }))

it.effect("canonicalize follows C14N 1.1: sorted namespaces and attributes, expanded empty elements, escaped text", () =>
  Effect.gen(function*() {
    const doc = yield* parse(`<?xml version="1.0"?><r xmlns:b="urn:b" xmlns:a="urn:a" z="1" a="2"><b:x a:q="v&amp;&quot;" /><t>1 &lt; 2 &amp; 3</t></r>`)
    expect(canonicalize(doc)).toBe(
      `<r xmlns:a="urn:a" xmlns:b="urn:b" a="2" z="1"><b:x a:q="v&amp;&quot;"></b:x><t>1 &lt; 2 &amp; 3</t></r>`
    )
  }))
