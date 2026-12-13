import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { replayScenario, scenarioSchema } from "../replay/replay.js";
import { evaluateRisk, type RiskReport } from "../risk/engine.js";
import type { RiskPolicy } from "../risk/policy.js";
import type { ConcentrationSnapshot, Evidence, HolderSnapshot, LiquiditySnapshot } from "../data/types.js";
import {
  parseTrackedUniverse,
  type TrackedMint,
} from "../candidates/universe.js";
import { SnapshotStore, validateSolanaAddress } from "../store/snapshot-store.js";
import { IncidentLedger, type IncidentRecord } from "../incident-ledger.js";

interface EvidenceReference {
  endpoint: string;
  params: Record<string, string>;
  timestamp: string;
  metric: string;
  parsedValue: number | string | null;
  derivation: string;
}

interface EvidenceMeasurement {
  metric: string;
  value: number | string | null;
  evidence: Evidence[];
  sampleCount?: number | undefined;
}

interface SeriesPoint {
  timestamp: string;
  value: number;
  evidence: EvidenceReference;
}

interface SeriesStats {
  sampleCount: number;
  largestGapMinutes: number;
  evidence: EvidenceReference[];
}

function formatEvidenceReference(
  point: SeriesPoint,
  metric: string,
  derivation: string,
  parsedValue = point.value,
): EvidenceReference {
  return {
    ...point.evidence,
    metric,
    parsedValue,
    derivation,
  };
}

function windowSeriesStats(
  points: SeriesPoint[],
  sampleMetric: string,
  gapMetric: string,
): SeriesStats {
  let largestGapMilliseconds = 0;
  let gapEvidence: SeriesPoint | null = null;
  for (let index = 1; index < points.length; index += 1) {
    const gap = Date.parse(points[index]!.timestamp) - Date.parse(points[index - 1]!.timestamp);
    if (Number.isFinite(gap) && gap > largestGapMilliseconds) {
      largestGapMilliseconds = gap;
      gapEvidence = points[index]!;
    }
  }
  const countEvidence = points.slice(0, 1).map((point) => formatEvidenceReference(
    point,
    sampleMetric,
    "Count of samples in the 72-hour factor window.",
    points.length,
  ));
  return {
    sampleCount: points.length,
    largestGapMinutes: points.length > 1
      ? Number((largestGapMilliseconds / 60_000).toFixed(3))
      : 0,
    evidence: [
      ...countEvidence,
      ...(gapEvidence
        ? [formatEvidenceReference(
          gapEvidence,
          gapMetric,
          "Largest timestamp gap between consecutive samples in the 72-hour factor window, measured in minutes.",
          Number((largestGapMilliseconds / 60_000).toFixed(3)),
        )]
        : []),
    ],
  };
}

function evidenceReferences(
  tokenAddress: string,
  poolAddresses: string[],
  ...collections: Array<EvidenceMeasurement[]>
): EvidenceReference[] {
  const found = new Map<string, EvidenceReference>();
  for (const collection of collections) {
    for (const measured of collection) {
      const item = measured.evidence.reduce<Evidence | undefined>(
        (latest, candidate) => !latest ||
          Date.parse(candidate.fetchedAt) >= Date.parse(latest.fetchedAt)
          ? candidate
          : latest,
        undefined,
      );
      if (!item) continue;
      const { derivation: sourceDerivation, ...params } = item.paramsWithoutKey;
      const reference: EvidenceReference = {
        endpoint: endpointTemplate(item.endpoint, tokenAddress, poolAddresses),
        params,
        timestamp: item.fetchedAt,
        metric: measured.metric,
        parsedValue: measured.value,
        derivation: [
          sourceDerivation ?? derivationFor(measured.metric),
          ...(measured.sampleCount === undefined
            ? []
            : [`Sample count: ${measured.sampleCount}.`]),
        ].join(" "),
      };
      const key = JSON.stringify([
        reference.metric,
        reference.endpoint,
        Object.entries(reference.params).sort(([left], [right]) => left.localeCompare(right)),
        reference.parsedValue,
      ]);
      found.set(key, reference);
    }
  }
  return [...found.values()];
}

function latestEvidenceForEndpoint(evidence: Evidence[], endpointPart: string): Evidence[] {
  const latest = evidence
    .filter((item) => item.endpoint.includes(endpointPart))
    .reduce<Evidence | undefined>(
      (selected, candidate) => !selected ||
        Date.parse(candidate.fetchedAt) >= Date.parse(selected.fetchedAt)
        ? candidate
        : selected,
      undefined,
    );
  return latest ? [latest] : [];
}

function deduplicateFactorEvidence<T extends {
  factors: Record<string, { evidence: EvidenceReference[] }>;
}>(projection: T): T {
  const seen = new Set<string>();
  for (const factor of Object.values(projection.factors)) {
    factor.evidence = factor.evidence.filter((reference) => {
      const key = JSON.stringify([
        reference.metric,
        reference.endpoint,
        Object.entries(reference.params).sort(([left], [right]) => left.localeCompare(right)),
        reference.parsedValue,
      ]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return projection;
}

function endpointTemplate(endpoint: string, tokenAddress: string, poolAddresses: string[]): string {
  let path = endpoint;
  if (/^https?:\/\//i.test(path)) {
    path = new URL(path).pathname;
  }
  path = path.split(tokenAddress).join("{token_address}");
  for (const address of poolAddresses) {
    path = path.split(address).join("{pool_address}");
  }
  return path;
}

function derivationFor(metric: string): string {
  if (metric.includes("24h holder change")) return "Latest count versus the holder-chart sample nearest 24 hours earlier; percent change.";
  if (metric.includes("72h holder change")) return "Latest count versus the holder-chart sample nearest 72 hours earlier; percent change.";
  if (metric.includes("holder slope")) return "Linear-regression slope across holder-chart samples in the comparison window.";
  if (metric.includes("holder history")) return "Latest holder-chart timestamp minus earliest holder-chart timestamp.";
  if (metric.includes("top-10 concentration change")) return "Difference between sums for the same ten eligible wallet addresses at both endpoints.";
  if (metric.includes("pool reserve change")) return "Latest reserve minus the earliest reserve for the pinned pool, divided by the earliest reserve.";
  if (metric.includes("liquidity history")) return "Latest pinned-pool snapshot timestamp minus earliest pinned-pool snapshot timestamp.";
  if (metric.includes("pinned pool")) return "Pool selected at first sight and held constant for this token's liquidity history.";
  if (metric.includes("threshold")) return "Configured deterministic policy threshold.";
  if (metric.includes("coverage")) return "Elapsed time between comparable stored observations.";
  return "Parsed or computed value used by the deterministic risk report.";
}

function referenceFor(
  evidence: Evidence[],
  tokenAddress: string,
  poolAddresses: string[],
  metric: string,
  parsedValue: number,
  derivation: string,
): EvidenceReference {
  const source = evidence[0];
  return {
    endpoint: endpointTemplate(source?.endpoint ?? "unavailable", tokenAddress, poolAddresses),
    params: source?.paramsWithoutKey ?? {},
    timestamp: source?.fetchedAt ?? "unavailable",
    metric,
    parsedValue,
    derivation,
  };
}

function downsample(points: SeriesPoint[], maximum = 48): SeriesPoint[] {
  if (points.length <= maximum) return points;
  return Array.from({ length: maximum }, (_, index) =>
    points[Math.round(index * (points.length - 1) / (maximum - 1))]!,
  );
}

function holderSeries(
  snapshots: HolderSnapshot[],
  tokenAddress: string,
  poolAddresses: string[],
): { points: SeriesPoint[]; stats: SeriesStats } {
  const ordered = snapshots
    .filter((snapshot) => Number.isFinite(Date.parse(snapshot.ts.value)))
    .sort((left, right) => Date.parse(left.ts.value) - Date.parse(right.ts.value));
  const latestTime = Date.parse(ordered.at(-1)?.ts.value ?? "");
  const windowStart = latestTime - 72 * 60 * 60 * 1000;
  const windowPoints = ordered
    .filter((snapshot) => Date.parse(snapshot.ts.value) >= windowStart)
    .map((snapshot) => ({
      timestamp: snapshot.ts.value,
      value: snapshot.holderCount.value,
      evidence: referenceFor(
        snapshot.holderCount.evidence,
        tokenAddress,
        poolAddresses,
        "Holder count",
        snapshot.holderCount.value,
        "Parsed holder count from the holders-chart sample; no further transformation.",
      ),
    }));
  return {
    points: downsample(windowPoints),
    stats: windowSeriesStats(
      windowPoints,
      "Holder sample count",
      "Holder largest sample gap (minutes)",
    ),
  };
}

function liquiditySeries(
  snapshots: LiquiditySnapshot[],
  tokenAddress: string,
  poolAddresses: string[],
): { points: SeriesPoint[]; stats: SeriesStats } {
  const ordered = snapshots
    .filter((snapshot) => Number.isFinite(Date.parse(snapshot.ts.value)))
    .sort((left, right) => Date.parse(left.ts.value) - Date.parse(right.ts.value));
  const pinnedPool = ordered.at(-1)?.poolAddress.value;
  if (!pinnedPool) {
    return {
      points: [],
      stats: windowSeriesStats(
        [],
        "Pinned-pool sample count",
        "Pinned-pool largest sample gap (minutes)",
      ),
    };
  }
  const latestTime = Date.parse(ordered.at(-1)?.ts.value ?? "");
  const windowStart = latestTime - 72 * 60 * 60 * 1000;
  const windowPoints = ordered
    .filter((snapshot) => snapshot.poolAddress.value === pinnedPool)
    .filter((snapshot) => Date.parse(snapshot.ts.value) >= windowStart)
    .map((snapshot) => ({
      timestamp: snapshot.ts.value,
      value: snapshot.reserveUsd.value,
      evidence: referenceFor(
        snapshot.reserveUsd.evidence,
        tokenAddress,
        poolAddresses,
        "Pinned-pool reserve (USD)",
        snapshot.reserveUsd.value,
        "Parsed USD reserve for the pinned pool; no further transformation.",
      ),
    }));
  return {
    points: downsample(windowPoints),
    stats: windowSeriesStats(
      windowPoints,
      "Pinned-pool sample count",
      "Pinned-pool largest sample gap (minutes)",
    ),
  };
}

function comparableTop10Series(
  snapshots: ConcentrationSnapshot[],
  tokenAddress: string,
  poolAddresses: string[],
): { points: SeriesPoint[]; stats: SeriesStats } {
  const ordered = snapshots
    .filter((snapshot) => Number.isFinite(Date.parse(snapshot.ts.value)))
    .sort((left, right) => Date.parse(left.ts.value) - Date.parse(right.ts.value));
  const cohortSnapshot = ordered.find((snapshot) => (snapshot.members?.value.length ?? 0) >= 10);
  if (!cohortSnapshot?.members) {
    return {
      points: [],
      stats: windowSeriesStats(
        [],
        "Comparable top-10 sample count",
        "Comparable top-10 largest sample gap (minutes)",
      ),
    };
  }
  const cohort = cohortSnapshot.members.value.slice(0, 10).map((member) => member.address);
  const latestTime = Date.parse(ordered.at(-1)?.ts.value ?? "");
  const windowStart = latestTime - 72 * 60 * 60 * 1000;
  const windowPoints = ordered
    .filter((snapshot) => Date.parse(snapshot.ts.value) >= windowStart)
    .flatMap((snapshot) => {
    if (!snapshot.members) return [];
    const byAddress = new Map(snapshot.members.value.map((member) => [member.address, member]));
    const cohortMembers = cohort.map((address) => byAddress.get(address));
    if (cohortMembers.some((member) => member === undefined)) return [];
    const share = cohortMembers.reduce((total, member) => total + (member?.percentage ?? 0), 0);
    return [{
      timestamp: snapshot.ts.value,
      value: share,
      evidence: referenceFor(
        snapshot.members.evidence,
        tokenAddress,
        poolAddresses,
        "Comparable top-10 share (%)",
        share,
        "Sum of the same ten eligible wallet addresses; snapshots missing any cohort member are omitted.",
      ),
    }];
  });
  return {
    points: downsample(windowPoints),
    stats: windowSeriesStats(
      windowPoints,
      "Comparable top-10 sample count",
      "Comparable top-10 largest sample gap (minutes)",
    ),
  };
}

function projectReport(
  report: RiskReport,
  poolAddresses: string[],
  historySampleCounts?: { holder: number; concentration: number; liquidity: number },
) {
  const holder = report.holderTrend;
  const concentration = report.concentrationDrift;
  const liquidity = report.liquidityDecay;
  const tokenAddress = report.tokenAddress;
  return deduplicateFactorEvidence({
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
          status: report.coverage.factors.holderTrend.status,
          unavailableReason: report.coverage.factors.holderTrend.unavailableReason,
        },
        concentrationDrift: {
          hours: report.coverage.factors.concentrationDrift.hours.value,
          minimumHours: report.coverage.factors.concentrationDrift.minimumHours.value,
          sufficient: report.coverage.factors.concentrationDrift.sufficient,
          status: report.coverage.factors.concentrationDrift.status,
          unavailableReason: report.coverage.factors.concentrationDrift.unavailableReason,
        },
        liquidityDecay: {
          hours: report.coverage.factors.liquidityDecay.hours.value,
          minimumHours: report.coverage.factors.liquidityDecay.minimumHours.value,
          sufficient: report.coverage.factors.liquidityDecay.sufficient,
          status: report.coverage.factors.liquidityDecay.status,
          unavailableReason: report.coverage.factors.liquidityDecay.unavailableReason,
        },
      },
    },
    factors: {
      holderTrend: {
        status: holder.status,
        unavailableReason: holder.unavailableReason,
        change24hPct: holder.change24hPct?.value ?? null,
        change72hPct: holder.change72hPct?.value ?? null,
        slopePerHour: holder.slopePerHour?.value ?? null,
        thresholds: {
          change24hPct: holder.threshold24hPct.value,
          change72hPct: holder.threshold72hPct.value,
        },
        breached: holder.breached,
        evidence: evidenceReferences(tokenAddress, poolAddresses,
          [
            { metric: "24h holder change (%)", value: holder.change24hPct?.value ?? null, evidence: holder.change24hPct?.evidence ?? [], sampleCount: historySampleCounts?.holder },
            { metric: "72h holder change (%)", value: holder.change72hPct?.value ?? null, evidence: holder.change72hPct?.evidence ?? [], sampleCount: historySampleCounts?.holder },
            { metric: "holder slope per hour", value: holder.slopePerHour?.value ?? null, evidence: holder.slopePerHour?.evidence ?? [], sampleCount: historySampleCounts?.holder },
            { metric: "24h decline threshold (%)", value: holder.threshold24hPct.value, evidence: holder.threshold24hPct.evidence },
            { metric: "72h decline threshold (%)", value: holder.threshold72hPct.value, evidence: holder.threshold72hPct.evidence },
            { metric: "holder history coverage (hours)", value: report.coverage.factors.holderTrend.hours.value, evidence: latestEvidenceForEndpoint(report.coverage.factors.holderTrend.hours.evidence, "holders_chart"), sampleCount: historySampleCounts?.holder },
          ],
        ),
      },
      concentrationDrift: {
        status: concentration.status,
        unavailableReason: concentration.unavailableReason,
        reason: concentration.reason,
        cohortTurnover: {
          departedCount: report.cohortTurnover.departedWalletCount.value,
          netShareLeavingPp:
            report.cohortTurnover.netShareLeavingTop10PctPoints.value,
        },
        changeTop10PctPoints: concentration.changeTop10PctPoints?.value ?? null,
        thresholdPctPoints: concentration.thresholdPctPoints.value,
        breached: concentration.breached,
        evidence: evidenceReferences(tokenAddress, poolAddresses,
          [
            { metric: "top-10 concentration change (percentage points)", value: concentration.changeTop10PctPoints?.value ?? null, evidence: concentration.changeTop10PctPoints?.evidence ?? [], sampleCount: historySampleCounts?.concentration },
            { metric: "concentration threshold (percentage points)", value: concentration.thresholdPctPoints.value, evidence: concentration.thresholdPctPoints.evidence },
            { metric: "concentration history coverage (hours)", value: report.coverage.factors.concentrationDrift.hours.value, evidence: latestEvidenceForEndpoint(report.coverage.factors.concentrationDrift.hours.evidence, "top_holders"), sampleCount: historySampleCounts?.concentration },
            { metric: "departed wallet count", value: report.cohortTurnover.departedWalletCount.value, evidence: report.cohortTurnover.departedWalletCount.evidence },
            { metric: "entrant wallet count", value: report.cohortTurnover.entrantWalletCount.value, evidence: report.cohortTurnover.entrantWalletCount.evidence },
            { metric: "departed supply share (%)", value: report.cohortTurnover.departedSupplySharePct.value, evidence: report.cohortTurnover.departedSupplySharePct.evidence },
            { metric: "entrant supply share (%)", value: report.cohortTurnover.newEntrantSupplySharePct.value, evidence: report.cohortTurnover.newEntrantSupplySharePct.evidence },
            { metric: "net share leaving top 10 (percentage points)", value: report.cohortTurnover.netShareLeavingTop10PctPoints.value, evidence: report.cohortTurnover.netShareLeavingTop10PctPoints.evidence },
            { metric: "cohort comparison start timestamp", value: report.cohortTurnover.comparisonStartTimestamp.value, evidence: report.cohortTurnover.comparisonStartTimestamp.evidence },
            { metric: "cohort comparison end timestamp", value: report.cohortTurnover.comparisonEndTimestamp.value, evidence: report.cohortTurnover.comparisonEndTimestamp.evidence },
            { metric: "turnover minimum wallets threshold", value: report.cohortTurnover.turnoverMinWallets.value, evidence: report.cohortTurnover.turnoverMinWallets.evidence },
            { metric: "turnover minimum net share threshold (percentage points)", value: report.cohortTurnover.turnoverMinNetSharePp.value, evidence: report.cohortTurnover.turnoverMinNetSharePp.evidence },
          ],
        ),
      },
      liquidityDecay: {
        status: liquidity.status,
        unavailableReason: liquidity.unavailableReason,
        changeReservePct: liquidity.changeReservePct?.value ?? null,
        thresholdPct: liquidity.thresholdPct.value,
        breached: liquidity.breached,
        evidence: evidenceReferences(tokenAddress, poolAddresses,
          [
            ...(liquidity.poolAddress
              ? [{
                metric: "pinned pool address",
                value: liquidity.poolAddress.value,
                evidence: liquidity.poolAddress.evidence,
              }]
              : []),
            { metric: "pool reserve change (%)", value: liquidity.changeReservePct?.value ?? null, evidence: liquidity.changeReservePct?.evidence ?? [], sampleCount: historySampleCounts?.liquidity },
            { metric: "liquidity threshold (%)", value: liquidity.thresholdPct.value, evidence: liquidity.thresholdPct.evidence },
            { metric: "liquidity history coverage (hours)", value: report.coverage.factors.liquidityDecay.hours.value, evidence: latestEvidenceForEndpoint(report.coverage.factors.liquidityDecay.hours.evidence, "/pools/"), sampleCount: historySampleCounts?.liquidity },
          ],
        ),
      },
    },
  });
}

function notScorableBlockers(
  projected: ReturnType<typeof projectReport>,
  stats: {
    holderTrend: SeriesStats;
    concentrationDrift: SeriesStats;
    liquidityDecay: SeriesStats;
  },
): string[] {
  if (projected.verdict !== "INSUFFICIENT_DATA") return [];
  const blockers: string[] = [];
  const factors = projected.coverage.factors;
  if (factors.liquidityDecay.status === "UNAVAILABLE") {
    blockers.push(stats.liquidityDecay.sampleCount === 0 ? "pool data missing" : "pool history building");
  }
  if (factors.holderTrend.status === "UNAVAILABLE") {
    blockers.push(stats.holderTrend.sampleCount === 0 ? "holder history missing" : "holder history building");
  }
  if (factors.concentrationDrift.status === "UNAVAILABLE") {
    blockers.push(
      stats.concentrationDrift.sampleCount === 0
        ? "comparable top-10 samples missing"
        : "top-10 history building",
    );
  }
  return blockers;
}

export interface WebExportOptions {
  watchlistPath: string;
  trackedUniversePath?: string;
  snapshotRoot: string;
  scenarioDirectory: string;
  outputDirectory: string;
  snapshotHtmlPath?: string;
  pollHealthPath?: string;
  pollerStatePath?: string;
  pollResultsPath?: string;
  simulationPath?: string;
  simulationsDirectoryPath?: string;
  incidentLedgerPath?: string;
  policy: RiskPolicy;
  evaluatedAt?: string;
  exportedAt?: string;
}

async function readTrackedMints(path: string): Promise<TrackedMint[] | null> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    return parseTrackedUniverse(value).trackedMints;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function inferredTrackingSince(
  holders: HolderSnapshot[],
  concentration: ConcentrationSnapshot[],
  liquidity: LiquiditySnapshot[],
  fallback: string,
): string {
  const fetchTimes = [
    ...holders.flatMap((snapshot) => snapshot.ts.evidence.map((item) => item.fetchedAt)),
    ...concentration.flatMap((snapshot) => snapshot.ts.evidence.map((item) => item.fetchedAt)),
    ...liquidity.flatMap((snapshot) => snapshot.ts.evidence.map((item) => item.fetchedAt)),
  ].filter((timestamp) => Number.isFinite(Date.parse(timestamp)))
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  return fetchTimes[0] ?? fallback;
}

function trackedSnapshots<T extends { ts: { value: string } }>(
  snapshots: T[],
  trackingSince: string,
  evaluatedAt: string,
): T[] {
  const start = Date.parse(trackingSince);
  const end = Date.parse(evaluatedAt);
  return snapshots.filter((snapshot) => {
    const timestamp = Date.parse(snapshot.ts.value);
    return timestamp >= start && timestamp <= end;
  });
}

interface ExecutorSimulationPreview {
  timestamp: string;
  ageMinutes: number;
  simulationVerdict: string;
  liveSendStatus: "ENABLED" | "LOCKED" | "BLOCKED";
  riskVerdictInformational: string;
  verdict: "PASS" | "FAIL";
  attemptsMade?: number;
  reason?: string | null;
  gateResults?: Array<{ name: string; passed: boolean }>;
  clampedAmountBaseUnits?: string | null;
  clampedUsdValue?: number | null;
  unitsConsumed?: number | null;
  serializedByteLength?: number | null;
  outUsdValue?: number | null;
  priceImpactPct?: string | null;
  logLines?: string[];
  takerAddress?: { first4: string; last4: string };
}

interface ExecutorPreview {
  tokenAddress: string;
  snapshotEvaluation: { timestamp: string; verdict: string };
  simulation: ExecutorSimulationPreview | null;
}

interface ExecutorSimulationRecord {
  mint: string;
  timestamp: string;
  simulationVerdict: "PASS" | "FAIL";
  liveSendStatus: "ENABLED" | "LOCKED" | "BLOCKED";
  riskVerdictInformational: string;
  attemptsMade?: number;
  reason?: string | null;
  gateResults?: Array<{ name: string; passed: boolean }>;
  clampedAmountBaseUnits?: string | null;
  clampedUsdValue?: number | null;
  unitsConsumed?: number | null;
  serializedByteLength?: number | null;
  outUsdValue?: number | null;
  priceImpactPct?: string | null;
  logLines?: string[];
  takerAddress?: { first4: string; last4: string };
}

function sanitizeSimulationText(value: string): string {
  return value
    .replace(/https?:\/\/\S+/gi, "[redacted URL]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[redacted]")
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, "[redacted]");
}

async function readExecutorSimulation(
  path: string,
): Promise<ExecutorSimulationRecord[]> {
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(contents);
  const values = Array.isArray(parsed) ? parsed : [parsed];
  return values.map((value) => parseExecutorSimulation(value));
}

function parseExecutorSimulation(value: unknown): ExecutorSimulationRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Live simulation summary has an invalid shape");
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.mint !== "string" ||
    typeof record.timestamp !== "string" ||
    !Number.isFinite(Date.parse(record.timestamp)) ||
    (record.simulationVerdict !== "PASS" && record.simulationVerdict !== "FAIL") ||
    (record.liveSendStatus !== "ENABLED" &&
      record.liveSendStatus !== "LOCKED" &&
      record.liveSendStatus !== "BLOCKED") ||
    typeof record.riskVerdictInformational !== "string"
  ) {
    throw new Error("Live simulation summary is missing required preview fields");
  }
  const finiteNumberOrNull = (field: string): number | null | undefined => {
    const item = record[field];
    if (item === undefined) return undefined;
    if (item === null) return null;
    if (typeof item !== "number" || !Number.isFinite(item)) {
      throw new Error(`Live simulation summary has invalid ${field}`);
    }
    return item;
  };
  if (
    record.attemptsMade !== undefined &&
    (!Number.isInteger(record.attemptsMade) || (record.attemptsMade as number) < 0)
  ) throw new Error("Live simulation summary has invalid attemptsMade");
  if (
    record.reason !== undefined &&
    record.reason !== null &&
    typeof record.reason !== "string"
  ) throw new Error("Live simulation summary has invalid reason");
  if (
    record.clampedAmountRaw !== undefined &&
    record.clampedAmountRaw !== null &&
    typeof record.clampedAmountRaw !== "string"
  ) throw new Error("Live simulation summary has invalid clamped amount base units");
  if (
    record.priceImpactPct !== undefined &&
    record.priceImpactPct !== null &&
    typeof record.priceImpactPct !== "string"
  ) throw new Error("Live simulation summary has invalid priceImpactPct");
  const gateResults = record.gateResults === undefined
    ? undefined
    : Array.isArray(record.gateResults) && record.gateResults.every((gate) =>
      typeof gate === "object" && gate !== null &&
      typeof (gate as Record<string, unknown>).name === "string" &&
      typeof (gate as Record<string, unknown>).passed === "boolean"
    )
      ? record.gateResults as Array<{ name: string; passed: boolean }>
      : undefined;
  if (record.gateResults !== undefined && gateResults === undefined) {
    throw new Error("Live simulation summary has invalid gateResults");
  }
  const takerAddress = record.takerAddress === undefined
    ? undefined
    : typeof record.takerAddress === "object" && record.takerAddress !== null &&
        typeof (record.takerAddress as Record<string, unknown>).first4 === "string" &&
        typeof (record.takerAddress as Record<string, unknown>).last4 === "string"
      ? record.takerAddress as { first4: string; last4: string }
      : undefined;
  if (record.takerAddress !== undefined && takerAddress === undefined) {
    throw new Error("Live simulation summary has invalid takerAddress");
  }
  const logLines = record.logLines === undefined
    ? undefined
    : Array.isArray(record.logLines) && record.logLines.every((line) => typeof line === "string")
      ? (record.logLines as string[]).map(sanitizeSimulationText)
      : undefined;
  if (record.logLines !== undefined && logLines === undefined) {
    throw new Error("Live simulation summary has invalid logLines");
  }
  const result: ExecutorSimulationRecord = {
    mint: record.mint as string,
    timestamp: record.timestamp as string,
    simulationVerdict: record.simulationVerdict as "PASS" | "FAIL",
    liveSendStatus: record.liveSendStatus as "ENABLED" | "LOCKED" | "BLOCKED",
    riskVerdictInformational: record.riskVerdictInformational as string,
  };
  if (record.attemptsMade !== undefined) result.attemptsMade = record.attemptsMade as number;
  if (record.reason !== undefined) result.reason = record.reason as string | null;
  if (gateResults !== undefined) result.gateResults = gateResults;
  if (record.clampedAmountRaw !== undefined) {
    result.clampedAmountBaseUnits = record.clampedAmountRaw as string | null;
  }
  const clampedUsdValue = finiteNumberOrNull("clampedUsdValue");
  if (clampedUsdValue !== undefined) result.clampedUsdValue = clampedUsdValue;
  const unitsConsumed = finiteNumberOrNull("unitsConsumed");
  if (unitsConsumed !== undefined) result.unitsConsumed = unitsConsumed;
  const serializedByteLength = finiteNumberOrNull("serializedByteLength");
  if (serializedByteLength !== undefined) result.serializedByteLength = serializedByteLength;
  const outUsdValue = finiteNumberOrNull("outUsdValue");
  if (outUsdValue !== undefined) result.outUsdValue = outUsdValue;
  if (record.priceImpactPct !== undefined) {
    result.priceImpactPct = record.priceImpactPct as string | null;
  }
  if (logLines !== undefined) result.logLines = logLines;
  if (takerAddress !== undefined) {
    result.takerAddress = {
      first4: takerAddress.first4.slice(0, 4),
      last4: takerAddress.last4.slice(-4),
    };
  }

  if (record.reason !== undefined) {
    result.reason = record.reason === null ? null : sanitizeSimulationText(record.reason);
  }
  if (gateResults !== undefined) {
    result.gateResults = gateResults.map((gate) => ({
      name: sanitizeSimulationText(gate.name),
      passed: gate.passed,
    }));
  }
  return result;
}

async function readCachedExecutorSimulations(
  directory: string,
): Promise<ExecutorSimulationRecord[]> {
  let names: string[];
  try {
    names = (await readdir(directory)).sort((left, right) => left.localeCompare(right));
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const records = await Promise.all(names
    .filter((name) => name.endsWith(".json"))
    .map(async (name) => {
      const contents = await readFile(resolve(directory, name), "utf8");
      return parseExecutorSimulation(JSON.parse(contents) as unknown);
    }));
  return records;
}

function projectExecutorPreview(
  tokenAddress: string,
  evaluatedAt: string,
  verdict: string,
  simulations: ExecutorSimulationRecord[],
  exportedAt: string,
): ExecutorPreview {
  const simulation = simulations.find((item) => item.mint === tokenAddress);
  const matchingSimulation = simulation
    ? {
      timestamp: simulation.timestamp,
      ageMinutes: Math.max(
        0,
        Math.floor((Date.parse(exportedAt) - Date.parse(simulation.timestamp)) / 60_000),
      ),
      simulationVerdict: simulation.simulationVerdict === "FAIL"
        ? `Simulation failed: ${simulation.reason ?? "No simulatable holder found"}`
        : "PASS",
      liveSendStatus: simulation.liveSendStatus,
      riskVerdictInformational: simulation.riskVerdictInformational,
      verdict: simulation.simulationVerdict,
      ...(simulation.attemptsMade === undefined ? {} : { attemptsMade: simulation.attemptsMade }),
      ...(simulation.reason === undefined ? {} : { reason: simulation.reason }),
      ...(simulation.gateResults === undefined ? {} : { gateResults: simulation.gateResults }),
      ...(simulation.clampedAmountBaseUnits === undefined
        ? {}
        : { clampedAmountBaseUnits: simulation.clampedAmountBaseUnits }),
      ...(simulation.clampedUsdValue === undefined ? {} : { clampedUsdValue: simulation.clampedUsdValue }),
      ...(simulation.unitsConsumed === undefined ? {} : { unitsConsumed: simulation.unitsConsumed }),
      ...(simulation.serializedByteLength === undefined ? {} : { serializedByteLength: simulation.serializedByteLength }),
      ...(simulation.outUsdValue === undefined ? {} : { outUsdValue: simulation.outUsdValue }),
      ...(simulation.priceImpactPct === undefined ? {} : { priceImpactPct: simulation.priceImpactPct }),
      ...(simulation.logLines === undefined ? {} : { logLines: simulation.logLines }),
      ...(simulation.takerAddress === undefined ? {} : { takerAddress: simulation.takerAddress }),
    }
    : null;
  return {
    tokenAddress,
    snapshotEvaluation: { timestamp: evaluatedAt, verdict },
    simulation: matchingSimulation,
  };
}

const snapshotStartMarker = "<!-- LATEST_SNAPSHOT_START -->";
const snapshotEndMarker = "<!-- LATEST_SNAPSHOT_END -->";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

function formatDataAge(ageMinutes: number | null): string {
  if (ageMinutes === null) return "Unavailable";
  const hours = Math.floor(ageMinutes / 60);
  const minutes = ageMinutes % 60;
  return `${hours}h ${minutes}m`;
}

interface LastPollStatus {
  status: "success" | "partial" | "failure" | "unknown";
  at: string | null;
  message?: string;
  polledCount?: number;
  failedCount?: number;
  totalWatchlist?: number;
  errorCategories?: string[];
}

interface WatchlistCounts {
  tracked: number;
  scored: number;
  warming: number;
  errored: number;
}

function watchlistCounts(
  tokens: Array<{
    verdict: string;
    pollErrorCount?: number | null;
    pollStatus?: string;
  }>,
  lastPoll: LastPollStatus,
): WatchlistCounts {
  const tracked = tokens.length;
  const warming = tokens.filter((token) =>
    token.verdict === "INSUFFICIENT_DATA"
  ).length;
  const scored = tracked - warming;
  const hasPerMintStatus = tokens.every((token) =>
    token.pollStatus === "ok" || token.pollStatus === "partial" ||
    token.pollStatus === "failed" || token.pollStatus === "warming_up"
  );
  if (hasPerMintStatus) {
    return {
      tracked,
      scored,
      warming,
      errored: tokens.filter((token) =>
        token.pollStatus === "partial" || token.pollStatus === "failed"
      ).length,
    };
  }
  const hasPerMintResults = tokens.every((token) =>
    Number.isSafeInteger(token.pollErrorCount) && (token.pollErrorCount ?? -1) >= 0
  );
  if (hasPerMintResults) {
    return {
      tracked,
      scored,
      warming,
      errored: tokens.filter((token) => (token.pollErrorCount ?? 0) > 0).length,
    };
  }

  const errorsMatch = lastPoll.message?.match(/\b(\d+)\s+of\s+\d+\s+mints errored\b/);
  const errored = lastPoll.status === "success"
    ? 0
    : Math.min(tracked, errorsMatch ? Number(errorsMatch[1]) : 0);
  return {
    tracked,
    scored,
    warming,
    errored,
  };
}

function dataAgeMilliseconds(
  exportedAt: string,
  dataAsOf: string | null,
): number | null {
  if (!dataAsOf) return null;
  const age = Date.parse(exportedAt) - Date.parse(dataAsOf);
  return Number.isFinite(age) ? Math.max(0, age) : null;
}

function statusBarContent(
  exportedAt: string,
  lastPoll: LastPollStatus,
  tokens: Array<{
    verdict: string;
    source?: string;
    pollErrorCount?: number | null;
    pollStatus?: string;
  }>,
  cumulativeRequests: number | null,
  dataAsOf: string | null,
): string {
  const ageMilliseconds = dataAgeMilliseconds(exportedAt, dataAsOf);
  const ageMinutes = ageMilliseconds === null ? null : Math.floor(ageMilliseconds / 60_000);
  const stale = ageMilliseconds !== null && ageMilliseconds > 90 * 60_000;
  const counts = watchlistCounts(tokens, lastPoll);
  const pollLabel = lastPoll.status === "unknown" || !lastPoll.at
    ? "unknown"
    : `${lastPoll.status}${lastPoll.message ? ` · ${escapeHtml(lastPoll.message)}` : ""} at ${escapeHtml(lastPoll.at)}`;
  const freshness = ageMinutes === null ? "UNKNOWN" : stale ? "STALE" : "FRESH";
  const freshnessClass = stale ? "stale-flag" : freshness === "FRESH" ? "badge safe" : "badge";
  return `<div class="status-item">
        <span class="status-label">DATA AGE</span>
        <span><span id="status-age" class="mono" title="Age of the latest exported observation" aria-label="Age of the latest exported observation">${escapeHtml(formatDataAge(ageMinutes))}</span> <span id="stale-flag" class="${freshnessClass}">${freshness}</span></span>
      </div>
      <div class="status-item"><span class="status-label">WATCHLIST</span><span id="status-watchlist" class="mono">${counts.tracked} tracked · ${counts.scored} scored · ${counts.warming} warming up · ${counts.errored} errored</span></div>
      <div class="status-item"><span class="status-label">API CALLS</span><span id="status-requests" class="mono">${cumulativeRequests === null ? "Unavailable" : cumulativeRequests}</span></div>
      <div class="status-item"><span class="status-label">LAST POLL</span><span id="status-last-poll" class="mono poll-health ${lastPoll.status}">${pollLabel}</span></div>`;
}

export function sortTokensByVerdict<T extends { verdict: string }>(tokens: T[]): T[] {
  const priority: Record<string, number> = {
    EXIT: 0,
    WATCH: 1,
    SAFE: 2,
    INSUFFICIENT_DATA: 3,
  };
  return [...tokens].sort((left, right) =>
    (priority[left.verdict] ?? 4) - (priority[right.verdict] ?? 4));
}

function portfolioRollupContent(
  tokens: Array<{ source?: string; verdict: string }>,
): string {
  const counts = { SAFE: 0, WATCH: 0, EXIT: 0, INSUFFICIENT_DATA: 0 };
  for (const token of tokens) {
    switch (token.verdict) {
      case "SAFE":
        counts.SAFE += 1;
        break;
      case "WATCH":
        counts.WATCH += 1;
        break;
      case "EXIT":
        counts.EXIT += 1;
        break;
      case "INSUFFICIENT_DATA":
        counts.INSUFFICIENT_DATA += 1;
        break;
    }
  }
  return `<div><dt>SAFE</dt><dd id="portfolio-safe">${counts.SAFE}</dd></div>
          <div><dt>WATCH</dt><dd id="portfolio-watch">${counts.WATCH}</dd></div>
          <div><dt>EXIT</dt><dd id="portfolio-exit">${counts.EXIT}</dd></div>
          <div><dt>INSUFFICIENT_DATA</dt><dd id="portfolio-insufficient">${counts.INSUFFICIENT_DATA}</dd></div>`;
}

function snapshotTable(
  tokens: Array<{
    tokenAddress: string;
    verdict: string;
    dataAsOf: string | null;
    dataAgeMinutes: number | null;
    factors: {
      holderTrend: { status: string };
      concentrationDrift: { status: string };
      liquidityDecay: { status: string };
    };
  }>,
  exportedAt: string,
): string {
  const factorRows = [
    ["Holders", "holderTrend"],
    ["Concentration", "concentrationDrift"],
    ["Liquidity", "liquidityDecay"],
  ] as const;
  const exportLabel = escapeHtml(exportedAt);
  const rows = tokens.length
    ? sortTokensByVerdict(tokens).map((token) => {
      const used = factorRows
        .filter(([, key]) => token.factors[key].status === "AVAILABLE")
        .map(([label]) => label);
      const unavailable = factorRows
        .filter(([, key]) => token.factors[key].status === "UNAVAILABLE")
        .map(([label]) => label);
      const address = `${escapeHtml(token.tokenAddress.slice(0, 4))}&hellip;${escapeHtml(token.tokenAddress.slice(-4))}`;
      const age = escapeHtml(formatDataAge(token.dataAgeMinutes));
      const verdict = token.verdict === "INSUFFICIENT_DATA"
        ? `<span>${escapeHtml(token.verdict)}</span><small class="warming-label">Warming up</small><br><span class="warming-copy">Collecting 24h-72h of history; fail-closed, never guessed</span>`
        : escapeHtml(token.verdict);
      return `<tr>
        <th scope="row" class="snapshot-address">${address}</th>
        <td>${verdict}</td>
        <td>${escapeHtml(used.join(", ") || "None")}</td>
        <td>${escapeHtml(unavailable.join(", ") || "None")}</td>
        <td><time datetime="${exportLabel}">${exportLabel}</time></td>
        <td>${age}</td>
      </tr>`;
    }).join("")
    : '<tr><td colspan="6">No watched mints.</td></tr>';
  return `<div class="snapshot-fallback">
      <h3>Latest snapshot</h3>
      <div class="snapshot-table-wrap">
        <table class="snapshot-table">
          <thead><tr><th scope="col">Mint</th><th scope="col">Verdict</th><th scope="col">Factors used</th><th scope="col">Unavailable</th><th scope="col">Last export</th><th scope="col">Data age</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
}

async function writeSnapshotHtml(
  path: string,
  tokens: Parameters<typeof snapshotTable>[0],
  exportedAt: string,
  lastPoll: LastPollStatus,
  cumulativeRequests: number | null,
  dataAsOf: string | null,
): Promise<void> {
  const html = await readFile(path, "utf8");
  const statusStartMarker = "<!-- EXPORT_STATUS_START -->";
  const statusEndMarker = "<!-- EXPORT_STATUS_END -->";
  const portfolioStartMarker = "<!-- PORTFOLIO_COUNTS_START -->";
  const portfolioEndMarker = "<!-- PORTFOLIO_COUNTS_END -->";
  const statusStart = html.indexOf(statusStartMarker);
  const statusEnd = html.indexOf(statusEndMarker);
  const portfolioStart = html.indexOf(portfolioStartMarker);
  const portfolioEnd = html.indexOf(portfolioEndMarker);
  const start = html.indexOf(snapshotStartMarker);
  const end = html.indexOf(snapshotEndMarker);
  if (
    statusStart < 0 || statusEnd < 0 || statusEnd < statusStart ||
    html.indexOf(statusStartMarker, statusStart + 1) >= 0 ||
    portfolioStart < 0 || portfolioEnd < 0 || portfolioEnd < portfolioStart ||
    html.indexOf(portfolioStartMarker, portfolioStart + 1) >= 0 ||
    start < 0 || end < 0 || end < start ||
    html.indexOf(snapshotStartMarker, start + 1) >= 0
  ) {
    throw new Error("Web index is missing a unique export status or latest-snapshot marker region");
  }
  const statusContentStart = statusStart + statusStartMarker.length;
  const statusContent = statusBarContent(exportedAt, lastPoll, tokens, cumulativeRequests, dataAsOf);
  const existingStatusIds = [...html.slice(statusContentStart, statusEnd).matchAll(/\bid="(status-[^"]+)"/g)]
    .map((match) => match[1]!);
  const renderedStatusIds = new Set(
    [...statusContent.matchAll(/\bid="(status-[^"]+)"/g)].map((match) => match[1]!),
  );
  const missingStatusIds = existingStatusIds.filter((id) => !renderedStatusIds.has(id));
  if (missingStatusIds.length > 0) {
    throw new Error(`Web export status is missing existing IDs: ${missingStatusIds.join(", ")}`);
  }
  const withStatus = `${html.slice(0, statusContentStart)}\n${statusContent}\n${html.slice(statusEnd)}`;
  const adjustedEnd = withStatus.indexOf(snapshotEndMarker);
  const adjustedStart = withStatus.indexOf(snapshotStartMarker);
  const contentStart = adjustedStart + snapshotStartMarker.length;
  const rendered = snapshotTable(tokens, exportedAt);
  const withSnapshot = `${withStatus.slice(0, contentStart)}\n${rendered}\n${withStatus.slice(adjustedEnd)}`;
  const adjustedPortfolioStart = withSnapshot.indexOf(portfolioStartMarker);
  const adjustedPortfolioEnd = withSnapshot.indexOf(portfolioEndMarker);
  const portfolioContentStart = adjustedPortfolioStart + portfolioStartMarker.length;
  const rollup = portfolioRollupContent(tokens);
  await writeFile(
    path,
    `${withSnapshot.slice(0, portfolioContentStart)}\n${rollup}\n${withSnapshot.slice(adjustedPortfolioEnd)}`,
    "utf8",
  );
}

async function readCumulativeRequestCount(path: string): Promise<number | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (
      typeof parsed !== "object" || parsed === null ||
      !("requestsUsed" in parsed) ||
      typeof parsed.requestsUsed !== "number" ||
      !Number.isSafeInteger(parsed.requestsUsed) ||
      parsed.requestsUsed < 0
    ) {
      throw new Error("Persisted poller state has no valid cumulative request count");
    }
    return parsed.requestsUsed;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

interface PollErrorCounts {
  byMint: Map<string, {
    errorCount: number;
    status?: "ok" | "partial" | "failed" | "warming_up";
    errorCategories: string[];
    requestsUsed?: number;
  }>;
  complete: boolean;
}

async function readPollErrorCounts(path: string): Promise<PollErrorCounts> {
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return { byMint: new Map(), complete: false };
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(contents);
  if (!Array.isArray(parsed)) {
    throw new Error("Persisted poll results are invalid");
  }
  const byMint = new Map<string, {
    errorCount: number;
    status?: "ok" | "partial" | "failed" | "warming_up";
    errorCategories: string[];
    requestsUsed?: number;
  }>();
  let complete = parsed.length > 0;
  for (const value of parsed) {
    if (
      typeof value !== "object" || value === null || Array.isArray(value) ||
      !("mint" in value) || typeof value.mint !== "string"
    ) {
      throw new Error("Persisted poll result has an invalid shape");
    }
    if (!("errorCount" in value)) {
      complete = false;
      continue;
    }
    if (
      typeof value.errorCount !== "number" ||
      !Number.isSafeInteger(value.errorCount) ||
      value.errorCount < 0 ||
      byMint.has(value.mint)
    ) {
      throw new Error("Persisted poll error count is invalid");
    }
    let status: "ok" | "partial" | "failed" | "warming_up" | undefined;
    if ("status" in value) {
      const statusValue = value.status;
      if (
        statusValue !== "ok" && statusValue !== "partial" &&
        statusValue !== "failed" && statusValue !== "warming_up"
      ) {
        throw new Error("Persisted poll status is invalid");
      }
      status = statusValue;
    }
    const errorCategories = "errorCategories" in value
      ? value.errorCategories
      : [];
    if (
      !Array.isArray(errorCategories) ||
      !errorCategories.every((category) => typeof category === "string")
    ) {
      throw new Error("Persisted poll error categories are invalid");
    }
    let requestsUsed: number | undefined;
    if ("requestsUsed" in value) {
      if (
        typeof value.requestsUsed !== "number" ||
        !Number.isSafeInteger(value.requestsUsed) ||
        value.requestsUsed < 0
      ) {
        throw new Error("Persisted poll request count is invalid");
      }
      requestsUsed = value.requestsUsed;
    }
    byMint.set(value.mint, {
      errorCount: value.errorCount,
      ...(status ? { status } : {}),
      errorCategories,
      ...(requestsUsed === undefined ? {} : { requestsUsed }),
    });
  }
  return { byMint, complete };
}

async function readLastPoll(
  path: string,
  healthPath?: string,
): Promise<LastPollStatus> {
  if (healthPath) {
    try {
      const health: unknown = JSON.parse(await readFile(healthPath, "utf8"));
      if (
        typeof health === "object" && health !== null &&
        "status" in health && (
          health.status === "success" || health.status === "partial" || health.status === "failure"
        ) &&
        "at" in health && typeof health.at === "string" &&
        Number.isFinite(Date.parse(health.at))
      ) {
        if ("message" in health && typeof health.message !== "string") {
          throw new Error("Persisted poll health message is invalid");
        }
        const message = "message" in health && typeof health.message === "string"
          ? health.message
          : undefined;
        const validCount = (value: unknown, name: string): number | undefined => {
          if (value === undefined) return undefined;
          if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
            throw new Error(`Persisted poll health ${name} is invalid`);
          }
          return value;
        };
        const polledCount = validCount(
          "polledCount" in health ? health.polledCount : undefined,
          "polledCount",
        );
        const failedCount = validCount(
          "failedCount" in health ? health.failedCount : undefined,
          "failedCount",
        );
        const totalWatchlist = validCount(
          "totalWatchlist" in health ? health.totalWatchlist : undefined,
          "totalWatchlist",
        );
        let errorCategories: string[] | undefined;
        if ("errorCategories" in health) {
          if (!Array.isArray(health.errorCategories)) {
            throw new Error("Persisted poll health error categories are invalid");
          }
          errorCategories = [];
          for (const category of health.errorCategories) {
            if (typeof category !== "string") {
              throw new Error("Persisted poll health error categories are invalid");
            }
            errorCategories.push(category);
          }
        }
        return {
          status: health.status,
          at: health.at,
          ...(message ? { message } : {}),
          ...(polledCount === undefined ? {} : { polledCount }),
          ...(failedCount === undefined ? {} : { failedCount }),
          ...(totalWatchlist === undefined ? {} : { totalWatchlist }),
          ...(errorCategories ? { errorCategories } : {}),
        };
      }
      throw new Error("Persisted poll health is invalid");
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
        return { status: "unknown", at: null };
      }
      throw error;
    }
  }
  try {
    const [contents, fileStat] = await Promise.all([
      readFile(path, "utf8"),
      stat(path),
    ]);
    const parsed: unknown = JSON.parse(contents);
    if (typeof parsed === "object" && parsed !== null && "status" in parsed) {
      const status = parsed.status;
      if (status === "success" || status === "partial" || status === "failure") {
        const at = "at" in parsed && typeof parsed.at === "string"
          ? parsed.at
          : fileStat.mtime.toISOString();
        const message = "message" in parsed && typeof parsed.message === "string"
          ? parsed.message
          : undefined;
        return { status, at, ...(message ? { message } : {}) };
      }
    }
    if (Array.isArray(parsed) && parsed.length > 0) {
      return { status: "success", at: fileStat.mtime.toISOString() };
    }
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return { status: "unknown", at: null };
    }
  }
  return { status: "unknown", at: null };
}

function orderIncidentsForExport(incidents: IncidentRecord[]): IncidentRecord[] {
  return [...incidents].sort((left, right) => {
    const leftActive = left.status === "RECOVERED" ? 0 : 1;
    const rightActive = right.status === "RECOVERED" ? 0 : 1;
    return rightActive - leftActive ||
      Date.parse(right.detectedAt) - Date.parse(left.detectedAt) ||
      left.incidentId.localeCompare(right.incidentId);
  });
}

export async function exportWebData(options: WebExportOptions): Promise<void> {
  const watchlist = (await readFile(options.watchlistPath, "utf8"))
    .split(/\r?\n/)
    .map((address) => address.trim())
    .filter(Boolean);
  const uniqueWatchlist = [...new Set(watchlist)];
  const storedTrackedMints = await readTrackedMints(
    options.trackedUniversePath ?? resolve(process.cwd(), ".exitguard", "tracked-universe.json"),
  );
  const trackedByMint = new Map<string, {
    mintAddress: string;
    source: "watchlist" | "megafilter";
    trackingSince?: string;
  }>((storedTrackedMints ?? []).map((entry) => [entry.mintAddress, entry]));
  for (const mint of uniqueWatchlist) {
    if (!trackedByMint.has(mint)) {
      trackedByMint.set(mint, {
        mintAddress: mint,
        source: "watchlist",
      });
    }
  }
  const trackedMints = [...trackedByMint.values()];
  const snapshotStore = new SnapshotStore(options.snapshotRoot);
  const incidents = await new IncidentLedger(
    options.incidentLedgerPath ?? resolve(process.cwd(), ".exitguard", "incidents.json"),
  ).read();
  const orderedIncidents = orderIncidentsForExport(incidents);
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const evaluatedAt = options.evaluatedAt ?? exportedAt;
  const simulations = await readExecutorSimulation(
    options.simulationPath ?? resolve(process.cwd(), "docs", "live-simulation.json"),
  );
  const cachedSimulations = await readCachedExecutorSimulations(
    options.simulationsDirectoryPath ?? resolve(process.cwd(), ".exitguard", "simulations"),
  );
  const simulationsByMint = new Map<string, ExecutorSimulationRecord>();
  for (const simulation of simulations) {
    simulationsByMint.set(simulation.mint, simulation);
  }
  for (const simulation of cachedSimulations) {
    simulationsByMint.set(simulation.mint, simulation);
  }
  const simulationRecords = [...simulationsByMint.values()];
  const cumulativeRequests = await readCumulativeRequestCount(
    options.pollerStatePath ?? resolve(process.cwd(), ".exitguard", "poller-state.json"),
  );
  const lastPoll = await readLastPoll(
    options.pollResultsPath ?? resolve(process.cwd(), ".exitguard", "poll-once-results.json"),
    options.pollHealthPath,
  );
  const pollErrorCounts = await readPollErrorCounts(
    options.pollResultsPath ?? resolve(process.cwd(), ".exitguard", "poll-once-results.json"),
  );
  const exportedIncidents = orderedIncidents.map((incident) => ({
    ...incident,
    triggeringFactors: incident.triggeringFactors.map(({ key, ...factor }) => ({
      ...factor,
      factor: key,
    })),
  }));
  const liveTokens = [];
  const executorPreviews: ExecutorPreview[] = [];
  let latestDataAt: string | null = null;
  let hasAnySnapshot = false;

  for (const trackedMint of trackedMints) {
    const tokenAddress = trackedMint.mintAddress;
    validateSolanaAddress(tokenAddress);
    const [storedHolders, storedConcentrations, storedLiquidities] = await Promise.all([
      snapshotStore.readHolderHistory(tokenAddress),
      snapshotStore.readConcentration(tokenAddress),
      snapshotStore.readLiquidity(tokenAddress),
    ]);
    const trackingSince = trackedMint.trackingSince ?? inferredTrackingSince(
        storedHolders,
        storedConcentrations,
        storedLiquidities,
        evaluatedAt,
      );
    if (!Number.isFinite(Date.parse(trackingSince))) {
      throw new Error(`Tracking start time is invalid for ${tokenAddress}`);
    }
    const holderSnapshots = trackedSnapshots(storedHolders, trackingSince, evaluatedAt);
    const concentrationSnapshots = trackedSnapshots(storedConcentrations, trackingSince, evaluatedAt);
    const liquiditySnapshots = trackedSnapshots(storedLiquidities, trackingSince, evaluatedAt);
    if (
      holderSnapshots.length > 0 ||
      concentrationSnapshots.length > 0 ||
      liquiditySnapshots.length > 0
    ) {
      hasAnySnapshot = true;
    }
    const snapshotTimes = [
      ...holderSnapshots.map((snapshot) => snapshot.ts.value),
      ...concentrationSnapshots.map((snapshot) => snapshot.ts.value),
      ...liquiditySnapshots.map((snapshot) => snapshot.ts.value),
    ].filter((timestamp) => Number.isFinite(Date.parse(timestamp)));
    const tokenLatest = snapshotTimes.sort((left, right) => Date.parse(left) - Date.parse(right)).at(-1);
    if (tokenLatest && (!latestDataAt || Date.parse(tokenLatest) > Date.parse(latestDataAt))) {
      latestDataAt = tokenLatest;
    }
    const poolAddresses = [...new Set(liquiditySnapshots.map((snapshot) => snapshot.poolAddress.value))];
    const report = evaluateRisk({
      tokenAddress,
      holderSnapshots,
      concentrationSnapshots,
      liquiditySnapshots,
    }, options.policy, evaluatedAt);
    executorPreviews.push(projectExecutorPreview(
      tokenAddress,
      report.evaluatedAt,
      report.verdict,
      simulationRecords,
      exportedAt,
    ));
    const dataAsOf = tokenLatest ?? null;
    const dataAgeMinutes = dataAsOf
      ? Math.max(0, Math.floor((Date.parse(exportedAt) - Date.parse(dataAsOf)) / 60_000))
      : null;
    const holderSeriesResult = holderSeries(holderSnapshots, tokenAddress, poolAddresses);
    const liquiditySeriesResult = liquiditySeries(liquiditySnapshots, tokenAddress, poolAddresses);
    const concentrationSeriesResult = comparableTop10Series(concentrationSnapshots, tokenAddress, poolAddresses);
    const projected = projectReport(report, poolAddresses, {
      holder: holderSeriesResult.stats.sampleCount,
      concentration: concentrationSeriesResult.stats.sampleCount,
      liquidity: liquiditySeriesResult.stats.sampleCount,
    });
    liveTokens.push({
      ...projected,
      source: trackedMint.source,
      trackingSince,
      pollErrorCount: pollErrorCounts.byMint.get(tokenAddress)?.errorCount ?? null,
      pollStatus: pollErrorCounts.byMint.get(tokenAddress)?.status ??
        (pollErrorCounts.byMint.has(tokenAddress)
          ? (pollErrorCounts.byMint.get(tokenAddress)?.errorCount ?? 0) > 0
            ? "partial"
            : projected.verdict === "INSUFFICIENT_DATA" ? "warming_up" : "ok"
          : "failed"),
      pollErrorCategories: pollErrorCounts.byMint.get(tokenAddress)?.errorCategories ??
        (pollErrorCounts.byMint.has(tokenAddress) ? [] : ["poll_status_unavailable"]),
      dataAsOf,
      dataAgeMinutes,
      factorSeriesStats: {
        holderTrend: holderSeriesResult.stats,
        concentrationDrift: concentrationSeriesResult.stats,
        liquidityDecay: liquiditySeriesResult.stats,
      },
      notScorableBlockers: notScorableBlockers(projected, {
        holderTrend: holderSeriesResult.stats,
        concentrationDrift: concentrationSeriesResult.stats,
        liquidityDecay: liquiditySeriesResult.stats,
      }),
      series: {
        holders: holderSeriesResult.points,
        liquidity: liquiditySeriesResult.points,
        top10Share: concentrationSeriesResult.points,
      },
    });
  }
  const liveSummary = {
    status: hasAnySnapshot ? "live-data" : "no-live-data",
    exportedAt,
    dataAsOf: latestDataAt,
    tokensWatched: trackedMints.length,
    lastPoll,
    watchlistCounts: watchlistCounts(liveTokens, lastPoll),
    pollHealth: {
      status: lastPoll.status,
      polledCount: lastPoll.polledCount ??
        [...pollErrorCounts.byMint.values()].filter((row) => (row.requestsUsed ?? 0) > 0).length,
      failedCount: lastPoll.failedCount ??
        liveTokens.filter((token) =>
          token.pollStatus === "partial" || token.pollStatus === "failed"
        ).length,
      totalWatchlist: trackedMints.length,
      errorCategories: lastPoll.errorCategories ??
        [...new Set(liveTokens.flatMap((token) => token.pollErrorCategories))],
    },
    ...(cumulativeRequests === null ? {} : { cumulativeRequests }),
    executorPreviews,
    incidentLedger: {
      activeConfirmedCount: orderedIncidents.filter((incident) =>
        incident.status === "CONFIRMED"
      ).length,
      recoveredCount: orderedIncidents.filter((incident) =>
        incident.status === "RECOVERED"
      ).length,
      incidents: exportedIncidents,
    },
    tokens: liveTokens,
    ...(hasAnySnapshot ? {} : { message: "No poll snapshot cache is available yet." }),
  };

  const replayData: Record<string, unknown> = {};
  for (const scenarioId of ["slow-rug", "price-crash"]) {
    const contents = await readFile(resolve(options.scenarioDirectory, `${scenarioId}.json`), "utf8");
    const scenario = scenarioSchema.parse(JSON.parse(contents) as unknown);
    const timeline = replayScenario(scenario, options.policy).map((event) => {
      const projected = projectReport(event.report, []);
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
  if (options.snapshotHtmlPath) {
    await writeSnapshotHtml(
      options.snapshotHtmlPath,
      liveTokens,
      exportedAt,
      lastPoll,
      cumulativeRequests,
      latestDataAt,
    );
  }
}
