import {
  evidenceFor,
  evidenced,
  type Evidence,
  type Evidenced,
} from "../evidence/evidence.js";
import type {
  ConcentrationSnapshot,
  HolderSnapshot,
  LiquiditySnapshot,
  PriceSnapshot,
} from "../data/types.js";
import type { RiskPolicy } from "./policy.js";

export type RiskVerdict = "SAFE" | "WATCH" | "EXIT" | "INSUFFICIENT_DATA";

export interface RiskReport {
  tokenAddress: string;
  evaluatedAt: string;
  verdict: RiskVerdict;
  score: Evidenced<number>;
  coverage: {
    sufficient: boolean;
    reasons: string[];
    factors: {
      holderTrend: FactorCoverage;
      concentrationDrift: FactorCoverage;
      liquidityDecay: FactorCoverage;
    };
    holderHistoryHours: Evidenced<number>;
    pointHistoryHours: Evidenced<number>;
    pointSnapshotCount: Evidenced<number>;
    comparisonWindowHours: Evidenced<number>;
    maximumHolderAnchorGapHours: Evidenced<number>;
    minimumHolderHistoryHours: Evidenced<number>;
    minimumPointHistoryHours: Evidenced<number>;
    minimumPointSnapshots: Evidenced<number>;
  };
  holderTrend: {
    firstPoint: RiskPoint | null;
    lastPoint: RiskPoint | null;
    slopePerHour: Evidenced<number> | null;
    change24hPct: Evidenced<number> | null;
    change72hPct: Evidenced<number> | null;
    threshold24hPct: Evidenced<number>;
    threshold72hPct: Evidenced<number>;
    weight: Evidenced<number>;
    breached: boolean;
  };
  concentrationDrift: {
    firstPoint: RiskPoint | null;
    lastPoint: RiskPoint | null;
    changeTop10PctPoints: Evidenced<number> | null;
    thresholdPctPoints: Evidenced<number>;
    weight: Evidenced<number>;
    breached: boolean;
  };
  liquidityDecay: {
    firstPoint: RiskPoint | null;
    lastPoint: RiskPoint | null;
    changeReservePct: Evidenced<number> | null;
    thresholdPct: Evidenced<number>;
    weight: Evidenced<number>;
    breached: boolean;
  };
  priceUsd?: Evidenced<number>;
  evidence: Evidence[];
}

export interface RiskInput {
  tokenAddress: string;
  holderSnapshots: HolderSnapshot[];
  concentrationSnapshots: ConcentrationSnapshot[];
  liquiditySnapshots: LiquiditySnapshot[];
  priceSnapshot?: PriceSnapshot;
}

interface TimedValue {
  time: number;
  value: number;
  evidence: Evidence[];
}

export interface RiskPoint {
  ts: Evidenced<string>;
  value: Evidenced<number>;
}

export interface FactorCoverage {
  hours: Evidenced<number>;
  minimumHours: Evidenced<number>;
  sufficient: boolean;
}

const HOUR_MS = 60 * 60 * 1000;

function measured<T>(value: T, sources: Evidence[]): Evidenced<T> {
  return { value, evidence: sources };
}

function finiteChange(current: number, baseline: number): number | undefined {
  if (baseline <= 0) return undefined;
  return ((current / baseline) - 1) * 100;
}

function dedupeEvidence(items: Evidence[]): Evidence[] {
  const found = new Map<string, Evidence>();
  for (const item of items) {
    const key = `${item.endpoint}|${item.fetchedAt}|${item.jsonPointer}|${JSON.stringify(item.paramsWithoutKey)}`;
    found.set(key, item);
  }
  return [...found.values()];
}

function valuesForHolders(snapshots: HolderSnapshot[]): TimedValue[] {
  return snapshots
    .map((snapshot) => ({
      time: Date.parse(snapshot.ts.value),
      value: snapshot.holderCount.value,
      evidence: [...snapshot.ts.evidence, ...snapshot.holderCount.evidence],
    }))
    .filter((point) => Number.isFinite(point.time) && point.value > 0)
    .sort((left, right) => left.time - right.time);
}

function valuesForConcentrations(snapshots: ConcentrationSnapshot[]): TimedValue[] {
  return snapshots
    .map((snapshot) => ({
      time: Date.parse(snapshot.ts.value),
      value: snapshot.top10Pct.value,
      evidence: [...snapshot.ts.evidence, ...snapshot.top10Pct.evidence],
    }))
    .filter((point) => Number.isFinite(point.time) && point.value >= 0)
    .sort((left, right) => left.time - right.time);
}

function valuesForLiquidities(snapshots: LiquiditySnapshot[]): TimedValue[] {
  return snapshots
    .map((snapshot) => ({
      time: Date.parse(snapshot.ts.value),
      value: snapshot.reserveUsd.value,
      evidence: [...snapshot.ts.evidence, ...snapshot.reserveUsd.evidence],
    }))
    .filter((point) => Number.isFinite(point.time) && point.value >= 0)
    .sort((left, right) => left.time - right.time);
}

function atOrBefore(points: TimedValue[], time: number, maximumGapMs: number): TimedValue | undefined {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const point = points[index];
    if (point && point.time <= time && time - point.time <= maximumGapMs) return point;
  }
  return undefined;
}

function linearSlopePerHour(points: TimedValue[]): number | undefined {
  if (points.length < 2) return undefined;
  const origin = points[0]?.time;
  if (origin === undefined) return undefined;
  const xs = points.map((point) => (point.time - origin) / HOUR_MS);
  const meanX = xs.reduce((sum, item) => sum + item, 0) / xs.length;
  const meanY = points.reduce((sum, point) => sum + point.value, 0) / points.length;
  const denominator = xs.reduce((sum, item) => sum + (item - meanX) ** 2, 0);
  if (denominator === 0) return undefined;
  return xs.reduce(
    (sum, item, index) => sum + (item - meanX) * ((points[index]?.value ?? 0) - meanY),
    0,
  ) / denominator;
}

function policyMetric(
  value: number,
  pointer: string,
  evaluatedAt: string,
): Evidenced<number> {
  return evidenced(
    value,
    {
      endpoint: "config/policy.json",
      paramsWithoutKey: {},
      fetchedAt: evaluatedAt,
    },
    value,
    pointer,
  );
}

export function evaluateRisk(
  input: RiskInput,
  policy: RiskPolicy,
  evaluatedAt = new Date().toISOString(),
): RiskReport {
  const holders = valuesForHolders(input.holderSnapshots);
  const concentrations = valuesForConcentrations(input.concentrationSnapshots);
  const liquidities = valuesForLiquidities(input.liquiditySnapshots);
  const latestHolder = holders.at(-1);
  const latestConcentration = concentrations.at(-1);
  const latestLiquidity = liquidities.at(-1);
  const firstHolder = holders[0];
  const firstConcentration = concentrations[0];
  const firstLiquidity = liquidities[0];
  const windowStart = (latestHolder?.time ?? Date.parse(evaluatedAt)) -
    policy.comparisonWindowHours * HOUR_MS;
  const holderWindow = holders.filter((point) => point.time >= windowStart);
  const pointWindowStart = (latestConcentration?.time ?? Date.parse(evaluatedAt)) -
    policy.comparisonWindowHours * HOUR_MS;
  const concentrationWindow = concentrations.filter((point) => point.time >= pointWindowStart);
  const liquidityWindowStart = (latestLiquidity?.time ?? Date.parse(evaluatedAt)) -
    policy.comparisonWindowHours * HOUR_MS;
  const liquidityWindow = liquidities.filter((point) => point.time >= liquidityWindowStart);
  const oldestConcentration = concentrationWindow[0];
  const oldestLiquidity = liquidityWindow[0];

  const asOf24 = latestHolder && atOrBefore(
    holders,
    latestHolder.time - 24 * HOUR_MS,
    policy.maximumHolderAnchorGapHours * HOUR_MS,
  );
  const asOf72 = latestHolder && atOrBefore(
    holders,
    latestHolder.time - 72 * HOUR_MS,
    policy.maximumHolderAnchorGapHours * HOUR_MS,
  );

  const change24h = latestHolder && asOf24
    ? finiteChange(latestHolder.value, asOf24.value)
    : undefined;
  const change72h = latestHolder && asOf72
    ? finiteChange(latestHolder.value, asOf72.value)
    : undefined;
  const slope = linearSlopePerHour(holderWindow);
  const concentrationChange = latestConcentration && oldestConcentration
    ? latestConcentration.value - oldestConcentration.value
    : undefined;
  const liquidityChange = latestLiquidity && oldestLiquidity
    ? finiteChange(latestLiquidity.value, oldestLiquidity.value)
    : undefined;

  const holderSpanHours = holders.length > 1
    ? ((latestHolder?.time ?? 0) - (firstHolder?.time ?? 0)) / HOUR_MS
    : 0;
  const concentrationSpanHours = concentrations.length > 1
    ? ((latestConcentration?.time ?? 0) - (firstConcentration?.time ?? 0)) / HOUR_MS
    : 0;
  const liquiditySpanHours = liquidities.length > 1
    ? ((latestLiquidity?.time ?? 0) - (firstLiquidity?.time ?? 0)) / HOUR_MS
    : 0;
  const pointSpanHours = Math.min(concentrationSpanHours, liquiditySpanHours);
  const holderHistoryHours = Math.max(0, holderSpanHours);
  const concentrationHistoryHours = Math.max(0, concentrationSpanHours);
  const liquidityHistoryHours = Math.max(0, liquiditySpanHours);

  const coverageEvidence = dedupeEvidence([
    ...(firstHolder?.evidence ?? []),
    ...(latestHolder?.evidence ?? []),
    ...(asOf24?.evidence ?? []),
    ...(asOf72?.evidence ?? []),
    ...(firstConcentration?.evidence ?? []),
    ...(latestConcentration?.evidence ?? []),
    ...(firstLiquidity?.evidence ?? []),
    ...(latestLiquidity?.evidence ?? []),
    ...(holders.length === 0
      ? [evidenceFor(
        { endpoint: "internal:risk-engine", paramsWithoutKey: {}, fetchedAt: evaluatedAt },
        [],
        "/input/holderSnapshots",
      )]
      : []),
    ...(concentrations.length === 0
      ? [evidenceFor(
        { endpoint: "internal:risk-engine", paramsWithoutKey: {}, fetchedAt: evaluatedAt },
        [],
        "/input/concentrationSnapshots",
      )]
      : []),
    ...(liquidities.length === 0
      ? [evidenceFor(
        { endpoint: "internal:risk-engine", paramsWithoutKey: {}, fetchedAt: evaluatedAt },
        [],
        "/input/liquiditySnapshots",
      )]
      : []),
  ]);
  const policySource = {
    comparisonWindowHours: policyMetric(
      policy.comparisonWindowHours,
      "/comparisonWindowHours",
      evaluatedAt,
    ),
    maximumHolderAnchorGapHours: policyMetric(
      policy.maximumHolderAnchorGapHours,
      "/maximumHolderAnchorGapHours",
      evaluatedAt,
    ),
    minimumHolderHistoryHours: policyMetric(
      policy.minimumHolderHistoryHours,
      "/minimumHolderHistoryHours",
      evaluatedAt,
    ),
    minimumPointHistoryHours: policyMetric(
      policy.minimumPointHistoryHours,
      "/minimumPointHistoryHours",
      evaluatedAt,
    ),
    minimumPointSnapshots: policyMetric(
      policy.minimumPointSnapshots,
      "/minimumPointSnapshots",
      evaluatedAt,
    ),
  };
  const coverage = {
    sufficient: false,
    reasons: [] as string[],
    factors: {
      holderTrend: {
        hours: measured(holderHistoryHours, coverageEvidence),
        minimumHours: policySource.minimumHolderHistoryHours,
        sufficient: holders.length >= 2 &&
          holderHistoryHours >= policy.minimumHolderHistoryHours &&
          Boolean(asOf24 && change24h !== undefined && asOf72 && change72h !== undefined),
      },
      concentrationDrift: {
        hours: measured(concentrationHistoryHours, coverageEvidence),
        minimumHours: policyMetric(
          policy.minimumPointHistoryHours,
          "/minimumPointHistoryHours",
          evaluatedAt,
        ),
        sufficient: concentrations.length >= policy.minimumPointSnapshots &&
          concentrationHistoryHours >= policy.minimumPointHistoryHours,
      },
      liquidityDecay: {
        hours: measured(liquidityHistoryHours, coverageEvidence),
        minimumHours: policyMetric(
          policy.minimumPointHistoryHours,
          "/minimumPointHistoryHours",
          evaluatedAt,
        ),
        sufficient: liquidities.length >= policy.minimumPointSnapshots &&
          liquidityHistoryHours >= policy.minimumPointHistoryHours,
      },
    },
    holderHistoryHours: measured(holderSpanHours, coverageEvidence),
    pointHistoryHours: measured(pointSpanHours, coverageEvidence),
    pointSnapshotCount: measured(
      Math.min(concentrations.length, liquidities.length),
      dedupeEvidence([
        ...concentrations.flatMap((point) => point.evidence),
        ...liquidities.flatMap((point) => point.evidence),
        ...coverageEvidence.filter((item) => item.endpoint === "internal:risk-engine"),
      ]),
    ),
    ...policySource,
  };

  if (holders.length < 2 || holderSpanHours < policy.minimumHolderHistoryHours) {
    coverage.reasons.push("Holder chart does not cover the required history");
  }
  if (!asOf24 || change24h === undefined) {
    coverage.reasons.push("No holder-count sample within the configured 24-hour anchor gap");
  }
  if (!asOf72 || change72h === undefined) {
    coverage.reasons.push("No holder-count sample within the configured 72-hour anchor gap");
  }
  if (
    concentrations.length < policy.minimumPointSnapshots ||
    liquidities.length < policy.minimumPointSnapshots ||
    pointSpanHours < policy.minimumPointHistoryHours
  ) {
    coverage.reasons.push("Concentration and liquidity snapshots lack the required history");
  }
  coverage.sufficient = coverage.reasons.length === 0 &&
    concentrationChange !== undefined && liquidityChange !== undefined && slope !== undefined;

  const holderEvidence = dedupeEvidence([
    ...(latestHolder?.evidence ?? []),
    ...(asOf24?.evidence ?? []),
    ...(asOf72?.evidence ?? []),
    ...holderWindow.flatMap((point) => point.evidence),
  ]);
  const concentrationEvidence = dedupeEvidence([
    ...(oldestConcentration?.evidence ?? []),
    ...(latestConcentration?.evidence ?? []),
  ]);
  const liquidityEvidence = dedupeEvidence([
    ...(oldestLiquidity?.evidence ?? []),
    ...(latestLiquidity?.evidence ?? []),
  ]);

  const toRiskPoint = (point: TimedValue | undefined): RiskPoint | null => point
    ? {
      ts: measured(new Date(point.time).toISOString(), point.evidence),
      value: measured(point.value, point.evidence),
    }
    : null;

  const holderTrend = {
    firstPoint: toRiskPoint(holderWindow[0]),
    lastPoint: toRiskPoint(latestHolder),
    slopePerHour: slope === undefined ? null : measured(slope, holderEvidence),
    change24hPct: change24h === undefined ? null : measured(change24h, holderEvidence),
    change72hPct: change72h === undefined ? null : measured(change72h, holderEvidence),
    threshold24hPct: policyMetric(
      policy.thresholds.holderDecline24hPct,
      "/thresholds/holderDecline24hPct",
      evaluatedAt,
    ),
    threshold72hPct: policyMetric(
      policy.thresholds.holderDecline72hPct,
      "/thresholds/holderDecline72hPct",
      evaluatedAt,
    ),
    weight: policyMetric(policy.weights.holderTrend, "/weights/holderTrend", evaluatedAt),
    breached: (change24h !== undefined &&
      change24h <= policy.thresholds.holderDecline24hPct) ||
      (change72h !== undefined && change72h <= policy.thresholds.holderDecline72hPct),
  };
  const concentrationDrift = {
    firstPoint: toRiskPoint(oldestConcentration),
    lastPoint: toRiskPoint(latestConcentration),
    changeTop10PctPoints: concentrationChange === undefined
      ? null
      : measured(concentrationChange, concentrationEvidence),
    thresholdPctPoints: policyMetric(
      policy.thresholds.concentrationIncreasePctPoints,
      "/thresholds/concentrationIncreasePctPoints",
      evaluatedAt,
    ),
    weight: policyMetric(
      policy.weights.concentrationDrift,
      "/weights/concentrationDrift",
      evaluatedAt,
    ),
    breached: concentrationChange !== undefined &&
      concentrationChange >= policy.thresholds.concentrationIncreasePctPoints,
  };
  const liquidityDecay = {
    firstPoint: toRiskPoint(oldestLiquidity),
    lastPoint: toRiskPoint(latestLiquidity),
    changeReservePct: liquidityChange === undefined
      ? null
      : measured(liquidityChange, liquidityEvidence),
    thresholdPct: policyMetric(
      policy.thresholds.liquidityDecayPct,
      "/thresholds/liquidityDecayPct",
      evaluatedAt,
    ),
    weight: policyMetric(
      policy.weights.liquidityDecay,
      "/weights/liquidityDecay",
      evaluatedAt,
    ),
    breached: liquidityChange !== undefined &&
      liquidityChange <= policy.thresholds.liquidityDecayPct,
  };

  const knownBreaches = [
    holderTrend.breached,
    concentrationDrift.breached,
    liquidityDecay.breached,
  ];
  const score = knownBreaches.reduce((total, breached, index) => {
    if (!breached) return total;
    return total + [
      policy.weights.holderTrend,
      policy.weights.concentrationDrift,
      policy.weights.liquidityDecay,
    ][index]!;
  }, 0);
  const verdict: RiskVerdict = !coverage.sufficient
    ? "INSUFFICIENT_DATA"
    : knownBreaches.filter(Boolean).length >= 2
      ? "EXIT"
      : knownBreaches.some(Boolean)
        ? "WATCH"
        : "SAFE";

  const evidence = dedupeEvidence([
    ...coverageEvidence,
    ...holderEvidence,
    ...concentrationEvidence,
    ...liquidityEvidence,
    ...holderTrend.threshold24hPct.evidence,
    ...holderTrend.threshold72hPct.evidence,
    ...holderTrend.weight.evidence,
    ...concentrationDrift.thresholdPctPoints.evidence,
    ...concentrationDrift.weight.evidence,
    ...liquidityDecay.thresholdPct.evidence,
    ...liquidityDecay.weight.evidence,
    ...coverage.comparisonWindowHours.evidence,
    ...coverage.maximumHolderAnchorGapHours.evidence,
    ...coverage.minimumHolderHistoryHours.evidence,
    ...coverage.minimumPointHistoryHours.evidence,
    ...coverage.minimumPointSnapshots.evidence,
    ...coverage.factors.holderTrend.minimumHours.evidence,
    ...coverage.factors.concentrationDrift.minimumHours.evidence,
    ...coverage.factors.liquidityDecay.minimumHours.evidence,
    ...(input.priceSnapshot?.priceUsd.evidence ?? []),
  ]);

  return {
    tokenAddress: input.tokenAddress,
    evaluatedAt,
    verdict,
    score: measured(score, evidence),
    coverage,
    holderTrend,
    concentrationDrift,
    liquidityDecay,
    ...(input.priceSnapshot ? { priceUsd: input.priceSnapshot.priceUsd } : {}),
    evidence,
  };
}
