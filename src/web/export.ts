import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { replayScenario, scenarioSchema } from "../replay/replay.js";
import { evaluateRisk, type RiskReport } from "../risk/engine.js";
import type { RiskPolicy } from "../risk/policy.js";
import { SnapshotStore, validateSolanaAddress } from "../store/snapshot-store.js";

interface EvidenceReference {
  endpoint: string;
  params: Record<string, string>;
  timestamp: string;
  metric: string;
  value: number | string | null;
}

interface EvidenceMeasurement {
  metric: string;
  value: number | string | null;
  evidence: Array<{ endpoint: string; paramsWithoutKey: Record<string, string>; fetchedAt: string }>;
}

function evidenceReferences(
  ...collections: Array<EvidenceMeasurement[]>
): EvidenceReference[] {
  const found = new Map<string, EvidenceReference>();
  for (const collection of collections) {
    for (const measured of collection) {
      for (const item of measured.evidence) {
        const reference = {
          endpoint: item.endpoint,
          params: item.paramsWithoutKey,
          timestamp: item.fetchedAt,
          metric: measured.metric,
          value: measured.value,
        };
        found.set(JSON.stringify(reference), reference);
      }
    }
  }
  return [...found.values()];
}

function projectReport(report: RiskReport) {
  const holder = report.holderTrend;
  const concentration = report.concentrationDrift;
  const liquidity = report.liquidityDecay;
  return {
    tokenAddress: report.tokenAddress,
    evaluatedAt: report.evaluatedAt,
    verdict: report.verdict,
    coverageHours: {
      holderTrend: report.coverage.factors.holderTrend.hours.value,
      concentrationDrift: report.coverage.factors.concentrationDrift.hours.value,
      liquidityDecay: report.coverage.factors.liquidityDecay.hours.value,
    },
    coverage: {
      reasons: report.coverage.reasons,
      factors: {
        holderTrend: {
          hours: report.coverage.factors.holderTrend.hours.value,
          minimumHours: report.coverage.factors.holderTrend.minimumHours.value,
          sufficient: report.coverage.factors.holderTrend.sufficient,
        },
        concentrationDrift: {
          hours: report.coverage.factors.concentrationDrift.hours.value,
          minimumHours: report.coverage.factors.concentrationDrift.minimumHours.value,
          sufficient: report.coverage.factors.concentrationDrift.sufficient,
        },
        liquidityDecay: {
          hours: report.coverage.factors.liquidityDecay.hours.value,
          minimumHours: report.coverage.factors.liquidityDecay.minimumHours.value,
          sufficient: report.coverage.factors.liquidityDecay.sufficient,
        },
      },
    },
    factors: {
      holderTrend: {
        change24hPct: holder.change24hPct?.value ?? null,
        change72hPct: holder.change72hPct?.value ?? null,
        slopePerHour: holder.slopePerHour?.value ?? null,
        thresholds: {
          change24hPct: holder.threshold24hPct.value,
          change72hPct: holder.threshold72hPct.value,
        },
        breached: holder.breached,
        evidence: evidenceReferences(
          [
            { metric: "24h holder change (%)", value: holder.change24hPct?.value ?? null, evidence: holder.change24hPct?.evidence ?? [] },
            { metric: "72h holder change (%)", value: holder.change72hPct?.value ?? null, evidence: holder.change72hPct?.evidence ?? [] },
            { metric: "holder slope per hour", value: holder.slopePerHour?.value ?? null, evidence: holder.slopePerHour?.evidence ?? [] },
            { metric: "24h decline threshold (%)", value: holder.threshold24hPct.value, evidence: holder.threshold24hPct.evidence },
            { metric: "72h decline threshold (%)", value: holder.threshold72hPct.value, evidence: holder.threshold72hPct.evidence },
            { metric: "holder history coverage (hours)", value: report.coverage.factors.holderTrend.hours.value, evidence: report.coverage.factors.holderTrend.hours.evidence },
          ],
        ),
      },
      concentrationDrift: {
        changeTop10PctPoints: concentration.changeTop10PctPoints?.value ?? null,
        thresholdPctPoints: concentration.thresholdPctPoints.value,
        breached: concentration.breached,
        evidence: evidenceReferences(
          [
            { metric: "top-10 concentration change (percentage points)", value: concentration.changeTop10PctPoints?.value ?? null, evidence: concentration.changeTop10PctPoints?.evidence ?? [] },
            { metric: "concentration threshold (percentage points)", value: concentration.thresholdPctPoints.value, evidence: concentration.thresholdPctPoints.evidence },
            { metric: "concentration history coverage (hours)", value: report.coverage.factors.concentrationDrift.hours.value, evidence: report.coverage.factors.concentrationDrift.hours.evidence },
          ],
        ),
      },
      liquidityDecay: {
        changeReservePct: liquidity.changeReservePct?.value ?? null,
        thresholdPct: liquidity.thresholdPct.value,
        breached: liquidity.breached,
        evidence: evidenceReferences(
          [
            ...(liquidity.poolAddress
              ? [{
                metric: "pinned pool address",
                value: liquidity.poolAddress.value,
                evidence: liquidity.poolAddress.evidence,
              }]
              : []),
            { metric: "pool reserve change (%)", value: liquidity.changeReservePct?.value ?? null, evidence: liquidity.changeReservePct?.evidence ?? [] },
            { metric: "liquidity threshold (%)", value: liquidity.thresholdPct.value, evidence: liquidity.thresholdPct.evidence },
            { metric: "liquidity history coverage (hours)", value: report.coverage.factors.liquidityDecay.hours.value, evidence: report.coverage.factors.liquidityDecay.hours.evidence },
          ],
        ),
      },
    },
  };
}

export interface WebExportOptions {
  watchlistPath: string;
  snapshotRoot: string;
  scenarioDirectory: string;
  outputDirectory: string;
  policy: RiskPolicy;
  evaluatedAt?: string;
}

export async function exportWebData(options: WebExportOptions): Promise<void> {
  const watchlist = (await readFile(options.watchlistPath, "utf8"))
    .split(/\r?\n/)
    .map((address) => address.trim())
    .filter(Boolean);
  const uniqueWatchlist = [...new Set(watchlist)];
  const snapshotStore = new SnapshotStore(options.snapshotRoot);
  const evaluatedAt = options.evaluatedAt ?? new Date().toISOString();
  const liveTokens = [];
  let hasAnySnapshot = false;

  for (const tokenAddress of uniqueWatchlist) {
    validateSolanaAddress(tokenAddress);
    const [holderSnapshots, concentrationSnapshots, liquiditySnapshots] = await Promise.all([
      snapshotStore.readHolderHistory(tokenAddress),
      snapshotStore.readConcentration(tokenAddress),
      snapshotStore.readLiquidity(tokenAddress),
    ]);
    if (
      holderSnapshots.length > 0 ||
      concentrationSnapshots.length > 0 ||
      liquiditySnapshots.length > 0
    ) {
      hasAnySnapshot = true;
    }
    const report = evaluateRisk({
      tokenAddress,
      holderSnapshots,
      concentrationSnapshots,
      liquiditySnapshots,
    }, options.policy, evaluatedAt);
    liveTokens.push(projectReport(report));
  }
  const liveSummary = hasAnySnapshot
    ? {
      status: "live-data",
      exportedAt: new Date().toISOString(),
      tokens: liveTokens,
    }
    : {
      status: "no-live-data",
      exportedAt: new Date().toISOString(),
      tokens: [],
      message: "No poll snapshot cache is available yet.",
    };

  const replayData: Record<string, unknown> = {};
  for (const scenarioId of ["slow-rug", "price-crash"]) {
    const contents = await readFile(resolve(options.scenarioDirectory, `${scenarioId}.json`), "utf8");
    const scenario = scenarioSchema.parse(JSON.parse(contents) as unknown);
    const timeline = replayScenario(scenario, options.policy).map((event) => {
      const projected = projectReport(event.report);
      return {
        timestamp: event.ts,
        verdict: event.verdict,
        coverageHours: projected.coverageHours,
        factors: projected.factors,
      };
    });
    replayData[scenarioId] = {
      label: "SYNTHETIC",
      id: scenario.id,
      description: scenario.id === "slow-rug"
        ? "Synthetic time-compressed structural deterioration."
        : "Synthetic price shock without structural deterioration.",
      timeline,
    };
  }

  await mkdir(options.outputDirectory, { recursive: true });
  const summaryPath = resolve(options.outputDirectory, "live-summary.json");
  await writeFile(summaryPath, `${JSON.stringify(liveSummary, null, 2)}\n`, "utf8");
  const exportedFiles: Record<string, unknown> = { liveSummary, replays: replayData };
  for (const [scenarioId, data] of Object.entries(replayData)) {
    await writeFile(
      resolve(options.outputDirectory, `replay-${scenarioId}.json`),
      `${JSON.stringify(data, null, 2)}\n`,
      "utf8",
    );
  }
  await writeFile(
    resolve(options.outputDirectory, "../data.js"),
    `window.EXITGUARD_DATA = ${JSON.stringify(exportedFiles)};\n`,
    "utf8",
  );
}
