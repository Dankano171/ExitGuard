import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  ConcentrationSnapshot,
  HolderSnapshot,
  LiquiditySnapshot,
  PriceSnapshot,
} from "../src/data/types.js";
import { normalizeHoldersChart, normalizeTopHolders } from "../src/data/normalizers.js";
import { evidenced, type EvidenceContext, type Evidenced } from "../src/evidence/evidence.js";
import { evaluateRisk, type RiskReport } from "../src/risk/engine.js";
import { renderCheckOutput } from "../src/risk/format.js";
import { parseRiskPolicy, type RiskPolicy } from "../src/risk/policy.js";

const policy = parseRiskPolicy(
  JSON.parse(readFileSync(new URL("../config/policy.json", import.meta.url), "utf8")) as unknown,
);
const tokenAddress = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const baseTime = Date.parse("2026-12-05T00:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;

function source(_pointer: string, fetchedAt = new Date(baseTime).toISOString()): EvidenceContext {
  return {
    endpoint: "synthetic:test",
    paramsWithoutKey: {},
    fetchedAt,
  };
}

function numberValue(value: number, pointer: string, fetchedAt: string): Evidenced<number> {
  return evidenced(value, source(pointer, fetchedAt), value, pointer);
}

function stringValue(value: string, pointer: string, fetchedAt: string): Evidenced<string> {
  return evidenced(value, source(pointer, fetchedAt), value, pointer);
}

function syntheticInput(
  options: {
    holderCounts?: number[];
    concentrationValues?: number[];
    liquidityValues?: number[];
    price?: number;
  } = {},
): {
  holders: HolderSnapshot[];
  concentrations: ConcentrationSnapshot[];
  liquidities: LiquiditySnapshot[];
  price: PriceSnapshot;
} {
  const holderCounts = options.holderCounts ?? [10_000, 9_950, 9_900, 9_850, 9_800];
  const concentrationValues = options.concentrationValues ?? [40, 40, 40, 40, 40];
  const liquidityValues = options.liquidityValues ?? [1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000];
  const times = [-96, -72, -48, -24, 0].map((hours) => baseTime + hours * 3_600_000);
  const holders = times.map((time, index) => {
    const ts = new Date(time).toISOString();
    const count = holderCounts[index]!;
    return {
      ts: stringValue(ts, `/chart/${index}/0`, ts),
      holderCount: numberValue(count, `/chart/${index}/1`, ts),
    };
  });
  const concentrations = times.slice(0, concentrationValues.length).map((time, index) => {
    const ts = new Date(time).toISOString();
    const value = concentrationValues[index]!;
    return {
      ts: stringValue(ts, `/holders/${index}/ts`, ts),
      top10Pct: numberValue(value, `/holders/${index}/top10Pct`, ts),
      top1Pct: numberValue(value / 2, `/holders/${index}/top1Pct`, ts),
      excludedLabels: evidenced([], source(`/holders/${index}/excluded`, ts), [], `/holders/${index}/excluded`),
    };
  });
  const liquidities = times.slice(0, liquidityValues.length).map((time, index) => {
    const ts = new Date(time).toISOString();
    const value = liquidityValues[index]!;
    return {
      ts: stringValue(ts, `/liquidity/${index}/ts`, ts),
      poolAddress: stringValue("pool", `/liquidity/${index}/pool`, ts),
      reserveUsd: numberValue(value, `/liquidity/${index}/reserveUsd`, ts),
      baseLiqUsd: numberValue(value / 2, `/liquidity/${index}/base`, ts),
      quoteLiqUsd: numberValue(value / 2, `/liquidity/${index}/quote`, ts),
    };
  });
  const priceTime = new Date(baseTime).toISOString();
  const price: PriceSnapshot = {
    ts: stringValue(priceTime, "/price/ts", priceTime),
    tokenAddress: stringValue(tokenAddress, "/price/token", priceTime),
    priceUsd: numberValue(options.price ?? 1, "/price/value", priceTime),
  };
  return { holders, concentrations, liquidities, price };
}

function makeReport(
  policyArg: RiskPolicy = policy,
  options: Parameters<typeof syntheticInput>[0] = {},
): RiskReport {
  const series = syntheticInput(options);
  return evaluateRisk({
    tokenAddress,
    holderSnapshots: series.holders,
    concentrationSnapshots: series.concentrations,
    liquiditySnapshots: series.liquidities,
    priceSnapshot: series.price,
  }, policyArg, new Date(baseTime).toISOString());
}

function expectMeasuredNumbersHaveEvidence(report: RiskReport): void {
  expect(report.score.evidence.length).toBeGreaterThan(0);
  for (const measured of [
    report.coverage.holderHistoryHours,
    report.coverage.pointHistoryHours,
    report.coverage.pointSnapshotCount,
    report.coverage.comparisonWindowHours,
    report.coverage.maximumHolderAnchorGapHours,
    report.coverage.minimumHolderHistoryHours,
    report.coverage.minimumPointHistoryHours,
    report.coverage.minimumPointSnapshots,
    report.holderTrend.slopePerHour,
    report.holderTrend.change24hPct,
    report.holderTrend.change72hPct,
    report.holderTrend.threshold24hPct,
    report.holderTrend.threshold72hPct,
    report.holderTrend.weight,
    report.concentrationDrift.changeTop10PctPoints,
    report.concentrationDrift.thresholdPctPoints,
    report.concentrationDrift.weight,
    report.liquidityDecay.changeReservePct,
    report.liquidityDecay.thresholdPct,
    report.liquidityDecay.weight,
    report.priceUsd ?? null,
  ]) {
    if (measured !== null) {
      expect(measured.evidence.length).toBeGreaterThan(0);
      expect(measured.evidence[0]?.rawValue).toBeDefined();
      expect(measured.evidence[0]?.jsonPointer).toBeDefined();
    }
  }
  for (const evidence of report.evidence) {
    expect(evidence.endpoint).toBeTruthy();
    expect(evidence.paramsWithoutKey).toEqual(expect.any(Object));
    expect(evidence.fetchedAt).toBeTruthy();
    expect(evidence).toHaveProperty("rawValue");
    expect(evidence.jsonPointer).toBeDefined();
  }
}

describe("deterministic risk engine", () => {
  it("normalizes fixture chart data and scores a healthy synthetic history SAFE", () => {
    const fixture = JSON.parse(readFileSync(new URL("../fixtures/holders-chart.json", import.meta.url), "utf8")) as unknown;
    const chart = normalizeHoldersChart(fixture, {
      endpoint: "/onchain/networks/solana/tokens/{token_address}/holders_chart",
      paramsWithoutKey: { days: "7" },
      fetchedAt: new Date(baseTime).toISOString(),
    });
    expect(chart.length).toBe(404);

    const report = makeReport();
    expect(report.verdict).toBe("SAFE");
    expect(report.score.value).toBe(0);
    expectMeasuredNumbersHaveEvidence(report);
  });

  it("returns WATCH when exactly one factor breaches", () => {
    const report = makeReport(policy, {
      concentrationValues: [40, 40, 40, 40, 47],
    });
    expect(report.verdict).toBe("WATCH");
    expect(report.concentrationDrift.breached).toBe(true);
    expect(report.holderTrend.breached).toBe(false);
    expect(report.liquidityDecay.breached).toBe(false);
    expect(report.concentrationDrift.status).toBe("AVAILABLE");
    expectMeasuredNumbersHaveEvidence(report);
  });

  it("returns EXIT when holders and liquidity breach while concentration is unavailable", () => {
    const series = syntheticInput({
      holderCounts: [10_000, 9_950, 9_900, 9_850, 8_000],
      liquidityValues: [1_000_000, 1_000_000, 1_000_000, 1_000_000, 700_000],
    });
    const concentrations = series.concentrations.map((snapshot, index) => {
      const members = Array.from(
        { length: index === series.concentrations.length - 1 ? 9 : 10 },
        (_, memberIndex) => ({
          address: `wallet-${memberIndex + 1}`,
          rank: memberIndex + 1,
          percentage: 5,
        }),
      );
      return {
        ...snapshot,
        members: evidenced(
          members,
          source(`/holders/${index}/members`, snapshot.ts.value),
          members,
          `/holders/${index}/members`,
        ),
      };
    });
    const report = evaluateRisk({
      tokenAddress,
      holderSnapshots: series.holders,
      concentrationSnapshots: concentrations,
      liquiditySnapshots: series.liquidities,
    }, policy, new Date(baseTime).toISOString());

    expect(report.verdict).toBe("EXIT");
    expect(report.holderTrend.status).toBe("AVAILABLE");
    expect(report.liquidityDecay.status).toBe("AVAILABLE");
    expect(report.concentrationDrift.status).toBe("UNAVAILABLE");
    expect(report.concentrationDrift.unavailableReason).toContain("missing one or more holders");
    expectMeasuredNumbersHaveEvidence(report);
  });

  it("returns INSUFFICIENT_DATA when only one factor is available", () => {
    const report = makeReport(policy, {
      holderCounts: [10_000, 9_950, 9_900, 9_850, 8_000],
      concentrationValues: [],
      liquidityValues: [],
    });

    expect(report.verdict).toBe("INSUFFICIENT_DATA");
    expect(report.holderTrend.status).toBe("AVAILABLE");
    expect(report.concentrationDrift.status).toBe("UNAVAILABLE");
    expect(report.liquidityDecay.status).toBe("UNAVAILABLE");
    expect(report.coverage.minimumAvailableFactors.value).toBe(2);
    expectMeasuredNumbersHaveEvidence(report);
  });

  it.each([
    ["two factors", [10_000, 9_950, 9_900, 9_850, 8_000], [40, 40, 40, 40, 47], [1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000]],
    ["three factors", [10_000, 9_950, 9_900, 9_850, 8_000], [40, 40, 40, 40, 47], [1_000_000, 1_000_000, 1_000_000, 1_000_000, 700_000]],
  ])("returns EXIT when %s breach", (_label, holderCounts, concentrationValues, liquidityValues) => {
    const report = makeReport(policy, {
      holderCounts,
      concentrationValues,
      liquidityValues,
    });
    expect(report.verdict).toBe("EXIT");
    expectMeasuredNumbersHaveEvidence(report);
  });

  it("does not trigger EXIT on a price crash alone", () => {
    const report = makeReport(policy, { price: 0.000001 });
    expect(report.verdict).toBe("SAFE");
    expect(report.priceUsd?.value).toBe(0.000001);
    expect(report.holderTrend.status).toBe("AVAILABLE");
    expect(report.concentrationDrift.status).toBe("AVAILABLE");
    expect(report.liquidityDecay.status).toBe("AVAILABLE");
    expectMeasuredNumbersHaveEvidence(report);
  });

  it("measures concentration against the same ten eligible wallet addresses despite rank and LP changes", () => {
    const series = syntheticInput();
    const rowsAt = (time: string, reordered: boolean) => {
      const holders: Array<{
        rank: number;
        address: string;
        label: string | null;
        amount: string;
        percentage: string;
        value: string;
      }> = Array.from({ length: 11 }, (_, index) => {
        const address = `holder-${index + 1}`;
        const rank = reordered
          ? index < 9 ? index + 2 : index === 9 ? 12 : 11
          : index + 1;
        const percentage = index === 9 && reordered ? "0.5" : index === 10 ? "0.1" : "1.5";
        return {
          rank,
          address,
          label: null,
          amount: "100",
          percentage,
          value: "1",
        };
      });
      holders.push({
        rank: reordered ? 1 : 12,
        address: "liquidity-pool-holder",
        label: "LP",
        amount: "1000",
        percentage: "12",
        value: "12",
      });
      return normalizeTopHolders({
        data: { attributes: { last_updated_at: time, holders } },
      }, {
        endpoint: "/onchain/networks/solana/tokens/{token}/top_holders",
        paramsWithoutKey: { holders: "40" },
        fetchedAt: time,
      }, ["lp"]);
    };
    const timestamps = [-96, -72, -48, -24, 0].map(
      (hours) => new Date(baseTime + hours * HOUR_MS).toISOString(),
    );
    const concentrations = timestamps.map((time, index) => rowsAt(time, index === timestamps.length - 1));
    const report = evaluateRisk({
      tokenAddress,
      holderSnapshots: series.holders,
      concentrationSnapshots: concentrations,
      liquiditySnapshots: series.liquidities,
    }, policy, new Date(baseTime).toISOString());

    expect(concentrations[1]?.excludedLabels.value).toEqual(["LP"]);
    expect(concentrations[1]?.members?.value).toHaveLength(11);
    expect(concentrations[1]?.top10Pct.value).toBeCloseTo(15);
    expect(concentrations.at(-1)?.top10Pct.value).toBeCloseTo(13.6);
    expect(report.concentrationDrift.changeTop10PctPoints?.value).toBeCloseTo(-1);
    expect(report.concentrationDrift.firstPoint?.value.value).toBeCloseTo(15);
    expect(report.concentrationDrift.lastPoint?.value.value).toBeCloseTo(14);

    const legacyReport = evaluateRisk({
      tokenAddress,
      holderSnapshots: series.holders,
      concentrationSnapshots: concentrations.map((snapshot) => ({
        ...snapshot,
        members: undefined,
      })),
      liquiditySnapshots: series.liquidities,
    }, policy, new Date(baseTime).toISOString());
    expect(legacyReport.concentrationDrift.changeTop10PctPoints?.value).toBeCloseTo(-1);
  });

  it("computes liquidity decay only across snapshots for the latest pinned pool and evidences its address", () => {
    const series = syntheticInput();
    const pools = ["pool-a", "pool-b", "pool-a", "pool-b", "pool-b"];
    const reserves = [1_000_000, 100_000, 1_000_000, 100_000, 100_000];
    const liquidities = series.liquidities.map((snapshot, index) => {
      const ts = snapshot.ts.value;
      const poolAddress = pools[index]!;
      return {
        ...snapshot,
        poolAddress: stringValue(poolAddress, `/liquidity/${index}/pool`, ts),
        reserveUsd: numberValue(reserves[index]!, `/liquidity/${index}/reserveUsd`, ts),
      };
    });
    const report = evaluateRisk({
      tokenAddress,
      holderSnapshots: series.holders,
      concentrationSnapshots: series.concentrations,
      liquiditySnapshots: liquidities,
    }, policy, new Date(baseTime).toISOString());

    expect(report.liquidityDecay.poolAddress?.value).toBe("pool-b");
    expect(report.liquidityDecay.changeReservePct?.value).toBe(0);
    expect(report.liquidityDecay.breached).toBe(false);
    expect(report.liquidityDecay.firstPoint?.value.evidence)
      .toContainEqual(expect.objectContaining({ rawValue: "pool-b", jsonPointer: "/liquidity/1/pool" }));
    expect(report.verdict).toBe("SAFE");
  });

  it("rejects insufficient history before assigning a risk verdict", () => {
    const series = syntheticInput();
    const report = evaluateRisk({
      tokenAddress,
      holderSnapshots: series.holders.slice(-2),
      concentrationSnapshots: series.concentrations.slice(-1),
      liquiditySnapshots: series.liquidities.slice(-1),
      priceSnapshot: series.price,
    }, policy, new Date(baseTime).toISOString());
    expect(report.verdict).toBe("INSUFFICIENT_DATA");
    expect(report.coverage.sufficient).toBe(false);
    expect(report.coverage.reasons.length).toBeGreaterThan(0);
    expect(report.coverage.factors.holderTrend.sufficient).toBe(false);
    expect(report.coverage.factors.concentrationDrift.sufficient).toBe(false);
    expect(report.coverage.factors.liquidityDecay.sufficient).toBe(false);
    expectMeasuredNumbersHaveEvidence(report);
  });

  it("attaches explicit evidence even when no history has been collected", () => {
    const report = evaluateRisk({
      tokenAddress,
      holderSnapshots: [],
      concentrationSnapshots: [],
      liquiditySnapshots: [],
    }, policy, new Date(baseTime).toISOString());

    expect(report.verdict).toBe("INSUFFICIENT_DATA");
    expectMeasuredNumbersHaveEvidence(report);
    expect(report.coverage.pointSnapshotCount.evidence[0]?.rawValue).toEqual([]);
  });

  it("keeps the default single-token CLI report under 40 lines", () => {
    const report = makeReport();
    const requestEvidence = evidenced(
      5,
      source("/requests", new Date(baseTime).toISOString()),
      5,
      "/requestsMade",
    );
    const output = renderCheckOutput(report, requestEvidence);

    expect(output.split("\n").length).toBeGreaterThan(0);
    expect(output.split("\n").length).toBeLessThan(40);
    expect(output).toContain("Holder trend");
    expect(output).toContain("first=");
    expect(output).toContain("threshold=");
  });

  it("rejects policy configurations whose breach weights do not total 100", () => {
    expect(() => parseRiskPolicy({
      ...policy,
      weights: { holderTrend: 50, concentrationDrift: 30, liquidityDecay: 30 },
    })).toThrow("weights must sum to 100");
  });
});
