import { describe, expect, it } from "vitest";
import {
  generateGeminiNarrative,
  type GeminiRequestOptions,
} from "../../src/explain/gemini.js";
import type { MintExplainFacts } from "../../src/explain/facts.js";
import {
  NARRATIVE_VALIDATION_CHECKS,
  validateNarrative,
} from "../../src/explain/validator.js";

const scoredFacts: MintExplainFacts = {
  mint: "Mint...abcd",
  mintAddress: "MintAddress",
  verdict: "WATCH",
  facts: [
    { id: "F1", kind: "verdict", fields: { value: "WATCH" }, units: {} },
    {
      id: "F2",
      kind: "factor",
      factor: "holderTrend",
      fields: {
        state: "breached",
        value: -12,
        threshold: -10,
        headroom: -2,
        sampleCount: 40,
        coverageHours: 36,
        largestGapMinutes: 80,
      },
      units: {},
    },
    {
      id: "F3",
      kind: "factor",
      factor: "holderTrend",
      fields: {
        state: "not breached",
        value: -20,
        threshold: -30,
        headroom: 10,
        sampleCount: 40,
        coverageHours: 36,
        largestGapMinutes: 80,
      },
      units: {},
    },
    {
      id: "F4",
      kind: "factor",
      factor: "concentrationDrift",
      fields: {
        state: "not breached",
        value: 3,
        threshold: 8,
        headroom: 5,
        sampleCount: 12,
        coverageHours: 36,
        largestGapMinutes: 120,
      },
      units: {},
    },
    {
      id: "F5",
      kind: "factor",
      factor: "liquidityDecay",
      fields: {
        state: "not breached",
        value: -6,
        threshold: -25,
        headroom: 19,
        sampleCount: 12,
        coverageHours: 36,
        largestGapMinutes: 120,
      },
      units: {},
    },
    { id: "F6", kind: "data-quality", fields: { missingPool: false }, units: {} },
    {
      id: "F7",
      kind: "cohort-turnover",
      factor: "concentrationDrift",
      fields: { departedCount: 2 },
      units: {},
    },
  ],
};

const unavailableFacts: MintExplainFacts = {
  ...scoredFacts,
  verdict: "INSUFFICIENT_DATA",
  facts: scoredFacts.facts.map((fact) =>
    fact.kind === "factor"
      ? {
        ...fact,
        fields: {
          ...fact.fields,
          state: "unavailable",
          value: null,
          threshold: null,
          headroom: null,
          sampleCount: 0,
          coverageHours: 0,
          largestGapMinutes: 0,
        },
      }
      : fact.id === "F1"
        ? { ...fact, fields: { value: "INSUFFICIENT_DATA" } }
        : fact
  ),
};

async function readSystemInstruction(facts: MintExplainFacts): Promise<string> {
  let requestBody: Record<string, unknown> | undefined;
  const options: GeminiRequestOptions = {
    model: "test-model",
    apiKey: "test-key",
    facts: { mint: facts.mint, verdict: facts.verdict, facts: facts.facts },
    beforeRequest: () => undefined,
    fetchImpl: async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: "{}" }] } }],
      }), { status: 200 });
    },
  };
  await generateGeminiNarrative(options);

  const systemInstruction = requestBody?.systemInstruction as {
    parts: Array<{ text: string }>;
  };
  return systemInstruction.parts[0]!.text;
}

function extractExamples(prompt: string): [string, string] {
  const matches =
    /Scored mint:\s*(\{"summary".*?\})\s+All factors unavailable:\s*(\{"summary".*?\})/
      .exec(prompt);
  if (!matches) throw new Error("Prompt is missing one or both compact examples");
  return [matches[1]!, matches[2]!];
}

describe("Gemini evidence narrative prompt", () => {
  it("directly instructs strict verdict, sentence, factor, and digit constraints", async () => {
    const prompt = await readSystemInstruction(unavailableFacts);

    expect(prompt).toContain("Never write SAFE, WATCH, EXIT, INSUFFICIENT_DATA");
    expect(prompt).toContain('words "insufficient data"');
    expect(prompt).toContain("Every sentence in every field");
    expect(prompt).toContain("Never output numeric characters");
    expect(prompt).toContain("holder gaps");
    expect(prompt).toContain("concentration gaps");
    expect(prompt).toContain("liquidity gaps");
    expect(prompt).toContain("placeholder belonging to that exact factor");
  });

  it("includes two compact examples that pass every validator check", async () => {
    const prompt = await readSystemInstruction(scoredFacts);
    const [scoredExample, unavailableExample] = extractExamples(prompt);

    expect(scoredExample.length + unavailableExample.length).toBeLessThan(800);
    for (const [example, facts] of [
      [scoredExample, scoredFacts],
      [unavailableExample, unavailableFacts],
    ] as const) {
      const output = JSON.parse(example) as unknown;
      const validation = validateNarrative(example, facts);
      expect(validation.passed, JSON.stringify(validation.errors)).toBe(true);
      expect(validation.checks).toEqual([...NARRATIVE_VALIDATION_CHECKS]);
      expect(validation.checks).toHaveLength(9);

      const fields = output as Record<string, string>;
      for (const field of ["summary", "unknowns", "nearThresholds"]) {
        const plainText = fields[field]!.replace(
          /\[\[F[A-Z0-9]+\.[A-Za-z][A-Za-z0-9]*\]\]/g,
          "",
        );
        expect(plainText).not.toMatch(/[0-9]/);
      }
    }
  });
});
