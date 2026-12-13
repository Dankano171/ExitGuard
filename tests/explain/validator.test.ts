import { describe, expect, it } from "vitest";
import { buildMintExplainFacts } from "../../src/explain/facts.js";
import {
  substitutePlaceholders,
  validateNarrative,
} from "../../src/explain/validator.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const facts = buildMintExplainFacts({
  tokenAddress: mint,
  verdict: "EXIT",
  coverageHours: { holderTrend: 72, concentrationDrift: 48, liquidityDecay: 48 },
  factorSeriesStats: {
    holderTrend: { sampleCount: 73, largestGapMinutes: 155.2 },
    concentrationDrift: { sampleCount: 49, largestGapMinutes: 55 },
    liquidityDecay: { sampleCount: 49, largestGapMinutes: 60 },
  },
  factors: {
    holderTrend: {
      status: "AVAILABLE",
      change24hPct: -16.25,
      change72hPct: -30,
      thresholds: { change24hPct: -10, change72hPct: -30 },
    },
    concentrationDrift: {
      status: "AVAILABLE",
      changeTop10PctPoints: 8.25,
      thresholdPctPoints: 8,
      cohortTurnover: { departedCount: 3, netShareLeavingPp: 9.5 },
      evidence: [],
    },
    liquidityDecay: {
      status: "AVAILABLE",
      changeReservePct: -31.24,
      thresholdPct: -25,
      evidence: [{ metric: "pinned pool address" }],
    },
  },
});

const good = {
  summary: "Verdict [[F1.value]]. Holders changed by [[F2.value]].",
  unknowns: "Data gap [[F2.largestGapMinutes]]; cohort flow [[F7.netShareLeavingPp]].",
  nearThresholds: "Holder threshold headroom [[F3.headroom]].",
};

function serialized(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({ ...good, ...overrides });
}

describe("evidence narrative validation", () => {
  it("accepts a fully grounded exact-shape narrative", () => {
    const result = validateNarrative(JSON.stringify(good), facts);
    expect(result.passed).toBe(true);
    expect(result.factsUsed).toEqual(["F1", "F2", "F7", "F3"]);
  });

  it.each([
    ["digits outside placeholders", { summary: "Verdict [[F1.value]] after 7 checks." }],
    ["unknown fact ids", { unknowns: "Unknown [[F99.value]]." }],
    ["forbidden language", { summary: "You should note [[F1.value]]." }],
    ["missing verdict", { summary: "The result is recorded." }],
    ["contradictory verdict wording", { summary: "Verdict SAFE [[F1.value]]." }],
    ["causal wording", { summary: "Verdict [[F1.value]] because conditions changed." }],
    ["over-length fields", { unknowns: "x".repeat(241) }],
    ["unanchored factor statements", { summary: "Verdict [[F1.value]]. Liquidity changed." }],
  ])("rejects %s", (_name, overrides) => {
    expect(validateNarrative(serialized(overrides), facts).passed).toBe(false);
  });

  it("rejects extra object keys and malformed JSON", () => {
    expect(validateNarrative(serialized({ extra: "not allowed" }), facts).passed).toBe(false);
    expect(validateNarrative("{not json}", facts).passed).toBe(false);
    expect(
      validateNarrative(
        `{"summary":"${good.summary}","summary":"${good.summary}","unknowns":"","nearThresholds":""}`,
        facts,
      ).passed,
    ).toBe(false);
    expect(
      validateNarrative(serialized({ unknowns: "No further facts were available." }), facts).passed,
    ).toBe(false);
  });

  it("substitutes validated placeholders with code-formatted values and units", () => {
    const validation = validateNarrative(JSON.stringify({
      summary: "Verdict [[F1.value]]. Holders changed [[F2.value]].",
      unknowns: "Data gap [[F2.largestGapMinutes]].",
      nearThresholds: "Headroom [[F3.headroom]].",
    }), facts);
    expect(validation.passed).toBe(true);
    expect(substitutePlaceholders(validation.template!, facts)).toEqual({
      summary: "Verdict EXIT. Holders changed -16.3%.",
      unknowns: "Data gap 155.2 minutes.",
      nearThresholds: "Headroom 0%.",
    });
  });
});
