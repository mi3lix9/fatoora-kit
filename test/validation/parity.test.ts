import { describe, expect, it } from "vitest"
import { enRules } from "../../src/Validation/rules/en.generated.js"
import { ksaRules } from "../../src/Validation/rules/ksa.generated.js"
import type { RuleSet } from "../../src/Validation/rules/types.js"
import { mutationCases, oracleSignature, ourSignature, sampleCases } from "./corpus.js"

const ruleIds = (set: RuleSet): Set<string> =>
  new Set(set.modes.flatMap((m) => m.rules.flatMap((r) => r.asserts.map((a) => a.id))))

describe("parity with the official SDK (R3.4.8)", () => {
  describe("official samples", () => {
    for (const c of sampleCases) {
      it(c.name, () => expect(ourSignature(c.xml)).toEqual(oracleSignature(c.oracle)))
    }
  })

  describe("mutations", () => {
    for (const c of mutationCases) {
      it(c.name, () => expect(ourSignature(c.xml)).toEqual(oracleSignature(c.oracle)))
    }
  })

  it("every rule the SDK can raise on the corpus is raised, and the untriggered ones are known", () => {
    const triggered = new Set<string>()
    for (const c of [...sampleCases, ...mutationCases]) {
      const s = oracleSignature(c.oracle)
      for (const stage of [s.EN, s.KSA]) [...stage.errors, ...stage.warnings].forEach((id) => triggered.add(id))
    }
    const untriggered = (set: RuleSet) => [...ruleIds(set)].filter((id) => !triggered.has(id)).sort()
    // Reasons live in test/fixtures/validation/untriggered.md; extend both together.
    expect({ EN: untriggered(enRules), KSA: untriggered(ksaRules) }).toEqual({
      EN: ["BR-41", "BR-DEC-24", "BR-DEC-25"],
      KSA: ["BR-KSA-F-02"]
    })
  })
})
