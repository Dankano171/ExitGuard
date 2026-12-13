import { describe, expect, it } from "vitest";
import { buildMintExplainFacts, inputHash } from "../../src/explain/facts.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";

function exportedToken(overrides: Record<string, unknown> = {}) {
  return {
    tokenAddress: mint,
    symbol: "PRIVATE-NAME-MUST-NOT-BE-PASSED",
    verdict: "EXIT",
    coverageHours: {
      holderTrend: 72,
      concentrationDrift: 48,
      liquidityDecay: 48,
    },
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
        evidence: [{ metric: "pinned pool address", parsedValue: "ignored" }],
      },
    },
    ...overrides,
  };
}

describe("evidence explainer facts", () => {
  it("projects deterministic grounded factors, thresholds, quality, and cohort facts only", () => {
    const facts = buildMintExplainFacts(exportedToken());
    const byId = new Map(facts.facts.map((fact) => [fact.id, fact]));

    expect(facts.mint).toBe("Dfh5...pump");
    expect(facts.mintAddress).toBe(mint);
    expect(facts.verdict).toBe("EXIT");
    expect(byId.get("F2")?.fields).toMatchObject({
      state: "breached",
      value: -16.25,
      threshold: -10,
      headroom: -6.25,
      sampleCount: 73,
      coverageHours: 72,
      largestGapMinutes: 155.2,
    });
    expect(byId.get("F3")?.fields.state).toBe("breached");
    expect(byId.get("F4")?.fields.state).toBe("breached");
    expect(byId.get("F5")?.fields.state).toBe("breached");
    expect(byId.get("F6")?.fields.missingPool).toBe(false);
    expect(byId.get("F7")?.fields).toEqual({
      departedCount: 3,
      netShareLeavingPp: 9.5,
    });
    expect(JSON.stringify(facts)).not.toContain("PRIVATE-NAME-MUST-NOT-BE-PASSED");
    expect(JSON.stringify(facts)).not.toContain("ignored");
  });

  it("marks absent measurements and missing pool as unavailable without inferring values", () => {
    const token = exportedToken({
      factors: {
        ...exportedToken().factors,
        liquidityDecay: {
          status: "UNAVAILABLE",
          changeReservePct: null,
          thresholdPct: -25,
          evidence: [],
        },
      },
      factorSeriesStats: {
        ...exportedToken().factorSeriesStats,
        liquidityDecay: { sampleCount: 0, largestGapMinutes: 0 },
      },
    });
    const facts = buildMintExplainFacts(token);
    expect(facts.facts.find((fact) => fact.id === "F5")?.fields).toMatchObject({
      state: "unavailable",
      value: null,
      headroom: null,
      sampleCount: 0,
    });
    expect(facts.facts.find((fact) => fact.id === "F6")?.fields.missingPool).toBe(true);
  });

  it("preserves an exported concentration breach caused by cohort turnover", () => {
    const source = exportedToken();
    const token = exportedToken({
      factors: {
        ...source.factors,
        concentrationDrift: {
          ...source.factors.concentrationDrift,
          changeTop10PctPoints: 2,
          breached: true,
        },
      },
    });
    const facts = buildMintExplainFacts(token);

    expect(facts.facts.find((fact) => fact.id === "F4")?.fields).toMatchObject({
      value: 2,
      threshold: 8,
      state: "breached",
    });
  });

  it("hashes only stable exported figures rounded to one decimal place", () => {
    const first = buildMintExplainFacts(exportedToken());
    const withinRounding = buildMintExplainFacts(exportedToken({
      factors: {
        ...exportedToken().factors,
        holderTrend: {
          ...exportedToken().factors.holderTrend,
          change24hPct: -16.21,
        },
      },
    }));
    const changed = buildMintExplainFacts(exportedToken({
      factors: {
        ...exportedToken().factors,
        holderTrend: {
          ...exportedToken().factors.holderTrend,
          change24hPct: -16.26,
        },
      },
    }));

    expect(inputHash(first)).toBe(inputHash(withinRounding));
    expect(inputHash(first)).not.toBe(inputHash(changed));
  });
});
