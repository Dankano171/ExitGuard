import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ConcentrationSnapshot,
  HolderSnapshot,
  LiquiditySnapshot,
} from "../src/data/types.js";
import { evidenced, type EvidenceContext } from "../src/evidence/evidence.js";
import { IncidentLedger } from "../src/incident-ledger.js";
import { replayArchivedIncident } from "../src/replay/incident-replay.js";
import { evaluateRisk, type RiskReport } from "../src/risk/engine.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { exportWebData } from "../src/web/export.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const policy = parseRiskPolicy(
  JSON.parse(await readFile(new URL("../config/policy.json", import.meta.url), "utf8")) as unknown,
);
const baseTime = Date.parse("2026-12-01T00:00:00.000Z");
const hour = 60 * 60 * 1000;
let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

function measured<T>(value: T, endpoint: string, fetchedAt: string, pointer: string) {
  const context: EvidenceContext = {
    endpoint,
    paramsWithoutKey: endpoint.endsWith("holders_chart") ? { days: "7" } : {},
    fetchedAt,
  };
  return evidenced(value, context, value, pointer);
}

function series(
  values: { holders: number[]; concentration: number[]; liquidity: number[] },
  offsetHours = 0,
  fetchedAt = new Date(baseTime).toISOString(),
): {
  holders: HolderSnapshot[];
  concentrations: ConcentrationSnapshot[];
  liquidities: LiquiditySnapshot[];
} {
  const times = [-96, -72, -48, -24, 0].map((offset) =>
    baseTime + (offset + offsetHours) * hour
  );
  return {
    holders: values.holders.map((count, index) => {
      const timestamp = new Date(times[index]!).toISOString();
      const endpoint = `/onchain/networks/solana/tokens/${mint}/holders_chart`;
      return {
        ts: measured(timestamp, endpoint, fetchedAt, `/chart/${index}/ts`),
        holderCount: measured(count, endpoint, fetchedAt, `/chart/${index}/holders`),
      };
    }),
    concentrations: values.concentration.map((top10Pct, index) => {
      const timestamp = new Date(times[index]!).toISOString();
      const endpoint = `/onchain/networks/solana/tokens/${mint}/top_holders`;
      return {
        ts: measured(timestamp, endpoint, fetchedAt, `/concentration/${index}/ts`),
        top10Pct: measured(top10Pct, endpoint, fetchedAt, `/concentration/${index}/top10`),
        top1Pct: measured(top10Pct / 2, endpoint, fetchedAt, `/concentration/${index}/top1`),
        excludedLabels: measured([], endpoint, fetchedAt, `/concentration/${index}/excluded`),
      };
    }),
    liquidities: values.liquidity.map((reserveUsd, index) => {
      const timestamp = new Date(times[index]!).toISOString();
      const endpoint = "/onchain/networks/solana/pools/pinned-pool";
      return {
        ts: measured(timestamp, endpoint, fetchedAt, `/liquidity/${index}/ts`),
        poolAddress: measured("pinned-pool", endpoint, fetchedAt, `/liquidity/${index}/pool`),
        reserveUsd: measured(reserveUsd, endpoint, fetchedAt, `/liquidity/${index}/reserve`),
        baseLiqUsd: measured(reserveUsd / 2, endpoint, fetchedAt, `/liquidity/${index}/base`),
        quoteLiqUsd: measured(reserveUsd / 2, endpoint, fetchedAt, `/liquidity/${index}/quote`),
      };
    }),
  };
}

function makeReport(
  observations: ReturnType<typeof series>,
  evaluatedAt: string,
): RiskReport {
  return evaluateRisk({
    tokenAddress: mint,
    holderSnapshots: observations.holders,
    concentrationSnapshots: observations.concentrations,
    liquiditySnapshots: observations.liquidities,
  }, policy, evaluatedAt);
}

describe("IncidentLedger", () => {
  it("preserves detection and EXIT evidence through recovery after rolling snapshots expire", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-incidents-"));
    const ledger = new IncidentLedger(join(directory, "incidents.json"));
    const detectedAt = new Date(baseTime).toISOString();
    const detectedSeries = series({
      holders: [10_000, 10_000, 10_000, 10_000, 10_000],
      concentration: [40, 40, 40, 40, 47],
      liquidity: [1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000],
    });
    const detectedReport = makeReport(detectedSeries, detectedAt);
    expect(detectedReport.verdict).toBe("WATCH");

    await ledger.recordEvaluation({
      tokenMint: mint,
      symbol: "EXIT",
      report: detectedReport,
      policy,
      holderSnapshots: detectedSeries.holders,
      concentrationSnapshots: detectedSeries.concentrations,
      liquiditySnapshots: detectedSeries.liquidities,
    });
    await ledger.recordEvaluation({
      tokenMint: mint,
      symbol: "EXIT",
      report: detectedReport,
      policy,
      holderSnapshots: detectedSeries.holders,
      concentrationSnapshots: detectedSeries.concentrations,
      liquiditySnapshots: detectedSeries.liquidities,
    });

    const confirmedAt = new Date(baseTime + hour).toISOString();
    const confirmedSeries = series({
      holders: [10_000, 9_950, 9_900, 9_850, 7_600],
      concentration: [40, 40, 40, 40, 40],
      liquidity: [1_000_000, 1_000_000, 1_000_000, 1_000_000, 700_000],
    }, 0, confirmedAt);
    const confirmedReport = makeReport(confirmedSeries, confirmedAt);
    expect(confirmedReport.verdict).toBe("EXIT");
    await ledger.recordEvaluation({
      tokenMint: mint,
      symbol: "EXIT",
      report: confirmedReport,
      policy,
      holderSnapshots: confirmedSeries.holders,
      concentrationSnapshots: confirmedSeries.concentrations,
      liquiditySnapshots: confirmedSeries.liquidities,
    });
    await ledger.recordEvaluation({
      tokenMint: mint,
      symbol: "EXIT",
      report: confirmedReport,
      policy,
      holderSnapshots: confirmedSeries.holders,
      concentrationSnapshots: confirmedSeries.concentrations,
      liquiditySnapshots: confirmedSeries.liquidities,
    });

    const recoveredAt = new Date(baseTime + 100 * hour).toISOString();
    const recoveredSeries = series({
      holders: [10_000, 10_000, 10_000, 10_000, 10_000],
      concentration: [40, 40, 40, 40, 40],
      liquidity: [1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000],
    }, 100, recoveredAt);
    const recoveredReport = makeReport(recoveredSeries, recoveredAt);
    expect(recoveredReport.verdict).toBe("SAFE");
    await ledger.recordEvaluation({
      tokenMint: mint,
      report: recoveredReport,
      policy,
      holderSnapshots: recoveredSeries.holders,
      concentrationSnapshots: recoveredSeries.concentrations,
      liquiditySnapshots: recoveredSeries.liquidities,
    });

    const incidents = await ledger.read();
    expect(incidents).toHaveLength(1);
    expect(incidents[0]).toMatchObject({
      tokenMint: mint,
      symbol: "EXIT",
      status: "RECOVERED",
      detectedAt,
      confirmedAt,
      resolvedAt: recoveredAt,
      peakVerdict: "EXIT",
      thresholdsAtDetection: policy.thresholds,
      thresholdsAtConfirmation: policy.thresholds,
    });
    expect(incidents[0]?.triggeringFactors).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: "DETECTION", key: "concentrationDrift.changeTop10PctPoints" }),
      expect.objectContaining({ phase: "CONFIRMATION", key: "holderTrend.change72hPct" }),
      expect.objectContaining({ phase: "CONFIRMATION", key: "liquidityDecay.changeReservePct" }),
    ]));
    expect(incidents[0]?.evidenceRefs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        endpoint: expect.stringContaining("/holders_chart"),
        params: { days: "7" },
        timestamp: expect.any(String),
        observationId: expect.any(String),
      }),
    ]));
    expect(incidents[0]?.archivedSeries.length).toBeGreaterThan(0);
    expect(incidents[0]?.archivedSeries.some((point) =>
      point.metric === "top10Pct" && point.value === 47
    )).toBe(true);
    expect(incidents[0]?.archivedSeries.some((point) =>
      point.metric === "reserveUsd" &&
      point.value === 700_000 &&
      point.evidenceRefs.some((reference) => reference.timestamp === confirmedAt)
    )).toBe(true);
    const replay = replayArchivedIncident(incidents[0]!, policy);
    expect(replay.find((event) => event.timestamp === detectedAt)?.verdict).toBe("WATCH");
    expect(replay.find((event) => event.timestamp === confirmedAt)?.verdict).toBe("EXIT");
    expect(replay.find((event) => event.timestamp === recoveredAt)?.verdict).toBe("SAFE");

    const persisted = JSON.parse(await readFile(join(directory, "incidents.json"), "utf8")) as {
      incidents: Array<{ incidentId: string; archivedSeries: unknown[] }>;
    };
    expect(persisted.incidents).toHaveLength(1);
    expect(persisted.incidents[0]?.archivedSeries).toHaveLength(incidents[0]!.archivedSeries.length);
  });

  it("keeps duplicate polls idempotent and uses a deterministic incident ID", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-incident-idempotency-"));
    const path = join(directory, "incidents.json");
    const report = makeReport(series({
      holders: [10_000, 10_000, 10_000, 10_000, 10_000],
      concentration: [40, 40, 40, 40, 47],
      liquidity: [1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000],
    }), new Date(baseTime).toISOString());
    const observations = series({
      holders: [10_000, 10_000, 10_000, 10_000, 10_000],
      concentration: [40, 40, 40, 40, 47],
      liquidity: [1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000],
    });
    const options = {
      tokenMint: mint,
      report,
      policy,
      holderSnapshots: observations.holders,
      concentrationSnapshots: observations.concentrations,
      liquiditySnapshots: observations.liquidities,
    };
    const ledger = new IncidentLedger(path);
    const [first, second] = await Promise.all([
      ledger.recordEvaluation(options),
      ledger.recordEvaluation(options),
    ]);

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(second[0]?.incidentId).toBe(first[0]?.incidentId);
    expect(second[0]?.archivedSeries).toHaveLength(12);
    expect(new Set(second[0]?.archivedSeries.map((observation) => observation.observationId)).size)
      .toBe(12);
  });

  it("exports the complete incident ledger deterministically to both web data files", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-incident-export-"));
    const incidentLedgerPath = join(directory, "incidents.json");
    const watchlistPath = join(directory, "watchlist.txt");
    const outputDirectory = join(directory, "web", "data");
    await writeFile(watchlistPath, "", "utf8");

    const observations = series({
      holders: [10_000, 9_950, 9_900, 9_850, 7_600],
      concentration: [40, 40, 40, 40, 40],
      liquidity: [1_000_000, 1_000_000, 1_000_000, 1_000_000, 700_000],
    });
    const report = makeReport(observations, new Date(baseTime).toISOString());
    expect(report.verdict).toBe("EXIT");
    await new IncidentLedger(incidentLedgerPath).recordEvaluation({
      tokenMint: mint,
      report,
      policy,
      holderSnapshots: observations.holders,
      concentrationSnapshots: observations.concentrations,
      liquiditySnapshots: observations.liquidities,
    });

    const options = {
      watchlistPath,
      trackedUniversePath: join(directory, "missing-tracked-universe.json"),
      snapshotRoot: join(directory, "snapshots"),
      incidentLedgerPath,
      scenarioDirectory: join(process.cwd(), "scenarios"),
      outputDirectory,
      pollerStatePath: join(directory, "missing-poller-state.json"),
      pollResultsPath: join(directory, "missing-poll-results.json"),
      simulationPath: join(directory, "missing-simulation.json"),
      simulationsDirectoryPath: join(directory, "missing-simulations"),
      policy,
      evaluatedAt: new Date(baseTime).toISOString(),
      exportedAt: new Date(baseTime).toISOString(),
    };
    await exportWebData(options);
    const firstSummaryContents = await readFile(join(outputDirectory, "live-summary.json"), "utf8");
    const firstSummary = JSON.parse(
      firstSummaryContents,
    ) as { incidentLedger: { activeConfirmedCount: number; recoveredCount: number; incidents: unknown[] } };
    const firstDataJs = await readFile(join(directory, "web", "data.js"), "utf8");
    await exportWebData(options);
    const secondSummaryContents = await readFile(join(outputDirectory, "live-summary.json"), "utf8");
    const secondSummary = JSON.parse(
      secondSummaryContents,
    ) as { incidentLedger: { activeConfirmedCount: number; recoveredCount: number; incidents: unknown[] } };
    const secondDataJs = await readFile(join(directory, "web", "data.js"), "utf8");
    const dataPrefix = "window.EXITGUARD_DATA = ";
    const firstData = JSON.parse(firstDataJs.slice(dataPrefix.length, -2)) as {
      liveSummary: { incidentLedger: unknown };
    };
    const secondData = JSON.parse(secondDataJs.slice(dataPrefix.length, -2)) as {
      liveSummary: { incidentLedger: unknown };
    };

    expect(firstSummary.incidentLedger).toMatchObject({
      activeConfirmedCount: 1,
      recoveredCount: 0,
    });
    expect(firstSummary.incidentLedger.incidents).toHaveLength(1);
    expect(firstSummary.incidentLedger.incidents[0]).toMatchObject({
      status: "CONFIRMED",
      archivedSeries: expect.any(Array),
      evidenceRefs: expect.any(Array),
    });
    expect(secondSummary.incidentLedger).toEqual(firstSummary.incidentLedger);
    expect(secondSummaryContents).toBe(firstSummaryContents);
    expect(secondDataJs).toBe(firstDataJs);
    expect(firstData.liveSummary.incidentLedger).toEqual(firstSummary.incidentLedger);
    expect(secondData.liveSummary.incidentLedger).toEqual(firstSummary.incidentLedger);
  });
});
