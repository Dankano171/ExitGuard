import {
  evidenceFor,
  evidenced,
  type Evidence,
  type Evidenced,
} from "../evidence/evidence.js";
import type {
  ConcentrationSnapshot,
  ConcentrationMember,
  HolderSnapshot,
  LiquiditySnapshot,
  PriceSnapshot,
} from "../data/types.js";
import type { RiskPolicy } from "./policy.js";

export type RiskVerdict = "SAFE" | "WATCH" | "EXIT" | "INSUFFICIENT_DATA";
export type FactorStatus = "AVAILABLE" | "UNAVAILABLE";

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
    minimumAvailableFactors: Evidenced<number>;
  };
  holderTrend: {
    status: FactorStatus;
    unavailableReason: string | null;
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
    status: FactorStatus;
    unavailableReason: string | null;
    reason: string | null;
    firstPoint: RiskPoint | null;
    lastPoint: RiskPoint | null;
    changeTop10PctPoints: Evidenced<number> | null;
    thresholdPctPoints: Evidenced<number>;
    weight: Evidenced<number>;
    breached: boolean;
  };
  cohortTurnover: {
    departedWalletCount: Evidenced<number> | null;
    newEntrantSupplySharePct: Evidenced<number> | null;
    departedSupplySharePct: Evidenced<number> | null;
    minimumDepartedWallets: Evidenced<number>;
    policyEnabled: boolean;
  };
  liquidityDecay: {
    status: FactorStatus;
    unavailableReason: string | null;
    firstPoint: RiskPoint | null;
    lastPoint: RiskPoint | null;
    poolAddress: Evidenced<string> | null;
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
  status: FactorStatus;
  unavailableReason: string | null;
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

function valuesForLiquidities(snapshots: LiquiditySnapshot[]): TimedValue[] {
  const latest = [...snapshots]
    .sort((left, right) => Date.parse(left.ts.value) - Date.parse(right.ts.value))
    .at(-1);
  const pinnedPoolAddress = latest?.poolAddress.value;
  return snapshots
    .filter((snapshot) => snapshot.poolAddress.value === pinnedPoolAddress)
    .map((snapshot) => ({
      time: Date.parse(snapshot.ts.value),
      value: snapshot.reserveUsd.value,
      evidence: [
        ...snapshot.ts.evidence,
        ...snapshot.reserveUsd.evidence,
        ...snapshot.poolAddress.evidence,
      ],
    }))
    .filter((point) => Number.isFinite(point.time) && point.value >= 0)
    .sort((left, right) => left.time - right.time);
}

function membersFromSnapshot(snapshot: ConcentrationSnapshot): ConcentrationMember[] | undefined {
  if (snapshot.members) return snapshot.members.value;
  const raw = snapshot.top10Pct.evidence[0]?.rawValue;
  if (!Array.isArray(raw)) return undefined;
  const excludedLabels = new Set(snapshot.excludedLabels.value.map((label) => label.toLocaleLowerCase()));
  const members: ConcentrationMember[] = [];
  for (const candidate of raw) {
    if (typeof candidate !== "object" || candidate === null) continue;
    const record = candidate as Record<string, unknown>;
    const address = record.address;
    const rank = record.rank;
    const label = record.label;
    const percentage = Number(record.percentage);
    if (
      typeof address !== "string" ||
      typeof rank !== "number" ||
      !Number.isInteger(rank) ||
      typeof label !== "string" && label !== null ||
      !Number.isFinite(percentage)
    ) continue;
    if (typeof label === "string" && excludedLabels.has(label.toLocaleLowerCase())) continue;
    members.push({ address, rank, percentage });
  }
  return members.sort((left, right) => left.rank - right.rank);
}

interface ConcentrationSeries {
  points: TimedValue[];
  latestComplete: boolean;
}

function concentrationSeries(
  snapshots: ConcentrationSnapshot[],
  windowStart: number,
): ConcentrationSeries {
  const ordered = snapshots
    .map((snapshot) => ({ snapshot, time: Date.parse(snapshot.ts.value) }))
    .filter((item) => Number.isFinite(item.time))
    .sort((left, right) => left.time - right.time);
  const inWindow = ordered.filter((item) => item.time >= windowStart);
  const latest = inWindow.at(-1);
  if (inWindow.length === 0 || !latest) return { points: [], latestComplete: false };

  const members = inWindow.map((item) => membersFromSnapshot(item.snapshot));
  if (members.every((item) => item === undefined)) {
    return {
      points: inWindow.map(({ snapshot, time }) => ({
        time,
        value: snapshot.top10Pct.value,
        evidence: [
          ...snapshot.ts.evidence,
          ...snapshot.top10Pct.evidence,
        ],
      })),
      latestComplete: true,
    };
  }

  const cohort = (members[0] ?? []).slice(0, 10);
  if (cohort.length !== 10) return { points: [], latestComplete: false };
  const cohortAddresses = cohort.map((member) => member.address);
  const points: TimedValue[] = [];
  for (let index = 0; index < inWindow.length; index += 1) {
    const item = inWindow[index]!;
    const sampleMembers = members[index];
    if (!sampleMembers) continue;
    const byAddress = new Map(sampleMembers.map((member) => [member.address, member]));
    const cohortMembers = cohortAddresses.map((address) => byAddress.get(address));
    if (cohortMembers.some((member) => member === undefined)) continue;
    points.push({
      time: item.time,
      value: cohortMembers.reduce((sum, member) => sum + (member?.percentage ?? 0), 0),
      evidence: [
        ...item.snapshot.ts.evidence,
        ...(item.snapshot.members?.evidence ?? item.snapshot.top10Pct.evidence),
      ],
    });
  }
  return {
    points,
    latestComplete: points.at(-1)?.time === latest.time,
  };
}

function validTopTen(snapshot: ConcentrationSnapshot): ConcentrationMember[] | undefined {
  const members = membersFromSnapshot(snapshot);
  if (!members) return undefined;
  const topTen = [...members].sort((left, right) => left.rank - right.rank).slice(0, 10);
  const addresses = new Set<string>();
  let totalPercentage = 0;
  for (const member of topTen) {
    if (
      typeof member.address !== "string" ||
      member.address.length === 0 ||
      !Number.isInteger(member.rank) ||
      member.rank < 1 ||
      !Number.isFinite(member.percentage) ||
      member.percentage < 0 ||
      member.percentage > 100 ||
      addresses.has(member.address)
    ) return undefined;
    addresses.add(member.address);
    totalPercentage += member.percentage;
  }
  if (topTen.length !== 10 || !Number.isFinite(totalPercentage) || totalPercentage > 100) {
    return undefined;
  }
  return topTen;
}

interface CohortTurnover {
  departedWalletCount: Evidenced<number> | null;
  newEntrantSupplySharePct: Evidenced<number> | null;
  departedSupplySharePct: Evidenced<number> | null;
}

function cohortTurnover(
  snapshots: ConcentrationSnapshot[],
  windowStart: number,
  minimumHistoryHours: number,
): CohortTurnover {
  const ordered = snapshots
    .map((snapshot) => ({ snapshot, time: Date.parse(snapshot.ts.value) }))
    .filter((item) => Number.isFinite(item.time) && item.time >= windowStart)
    .sort((left, right) => left.time - right.time);
  const first = ordered[0];
  const last = ordered.at(-1);
  if (
    !first ||
    !last ||
    first === last ||
    (last.time - first.time) / HOUR_MS < minimumHistoryHours
  ) {
    return {
      departedWalletCount: null,
      newEntrantSupplySharePct: null,
      departedSupplySharePct: null,
    };
  }
  const firstTopTen = validTopTen(first.snapshot);
  const lastTopTen = validTopTen(last.snapshot);
  const sourceEvidence = (snapshot: ConcentrationSnapshot) =>
    snapshot.members?.evidence ?? snapshot.top10Pct.evidence;
  const firstEvidence = sourceEvidence(first.snapshot);
  const lastEvidence = sourceEvidence(last.snapshot);
  if (!firstTopTen || !lastTopTen || firstEvidence.length === 0 || lastEvidence.length === 0) {
    return {
      departedWalletCount: null,
      newEntrantSupplySharePct: null,
      departedSupplySharePct: null,
    };
  }

  const firstByAddress = new Map(firstTopTen.map((member) => [member.address, member]));
  const lastByAddress = new Map(lastTopTen.map((member) => [member.address, member]));
  const departed = firstTopTen.filter((member) => !lastByAddress.has(member.address));
  const entrants = lastTopTen.filter((member) => !firstByAddress.has(member.address));
  const newEntrantSupplySharePct = entrants.reduce((sum, member) => sum + member.percentage, 0);
  const departedSupplySharePct = departed.reduce((sum, member) => sum + member.percentage, 0);
  if (
    !Number.isFinite(newEntrantSupplySharePct) ||
    newEntrantSupplySharePct > 100 ||
    !Number.isFinite(departedSupplySharePct) ||
    departedSupplySharePct > 100
  ) {
    return {
      departedWalletCount: null,
      newEntrantSupplySharePct: null,
      departedSupplySharePct: null,
    };
  }

  const startTimestamp = first.snapshot.ts.value;
  const endTimestamp = last.snapshot.ts.value;
  const withEvidence = (value: number, metric: string): Evidenced<number> => ({
    value,
    evidence: [...firstEvidence, ...lastEvidence].map((source) => ({
      endpoint: source.endpoint,
      paramsWithoutKey: {
        ...source.paramsWithoutKey,
        comparisonStartTimestamp: startTimestamp,
        comparisonEndTimestamp: endTimestamp,
        derivation: metric === "departedWalletCount"
          ? "count of baseline top-10 addresses absent from current top-10"
          : metric === "newEntrantSupplySharePct"
            ? "sum of current percentage values for current top-10 addresses absent from baseline top-10"
            : "sum of baseline percentage values for baseline top-10 addresses absent from current top-10",
      },
      fetchedAt: source.fetchedAt,
      rawValue: value,
      jsonPointer: `/derived/cohortTurnover/${metric}`,
    })),
  });
  return {
    departedWalletCount: withEvidence(departed.length, "departedWalletCount"),
    newEntrantSupplySharePct: withEvidence(newEntrantSupplySharePct, "newEntrantSupplySharePct"),
    departedSupplySharePct: withEvidence(departedSupplySharePct, "departedSupplySharePct"),
  };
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
  const concentrationSnapshots = input.concentrationSnapshots
    .filter((snapshot) => Number.isFinite(Date.parse(snapshot.ts.value)))
    .sort((left, right) => Date.parse(left.ts.value) - Date.parse(right.ts.value));
  const liquidities = valuesForLiquidities(input.liquiditySnapshots);
  const latestLiquiditySnapshot = [...input.liquiditySnapshots]
    .sort((left, right) => Date.parse(left.ts.value) - Date.parse(right.ts.value))
    .at(-1);
  const latestHolder = holders.at(-1);
  const latestRawConcentration = concentrationSnapshots.at(-1);
  const latestLiquidity = liquidities.at(-1);
  const firstHolder = holders[0];
  const firstLiquidity = liquidities[0];
  const windowStart = (latestHolder?.time ?? Date.parse(evaluatedAt)) -
    policy.comparisonWindowHours * HOUR_MS;
  const holderWindow = holders.filter((point) => point.time >= windowStart);
  const pointWindowStart = (latestRawConcentration
    ? Date.parse(latestRawConcentration.ts.value)
    : Date.parse(evaluatedAt)) -
    policy.comparisonWindowHours * HOUR_MS;
  const concentrationResult = concentrationSeries(input.concentrationSnapshots, pointWindowStart);
  const concentrations = concentrationResult.points;
  const latestConcentration = concentrationResult.latestComplete
    ? concentrations.at(-1)
    : undefined;
  const firstConcentration = concentrations[0];
  const liquidityWindowStart = (latestLiquidity?.time ?? Date.parse(evaluatedAt)) -
    policy.comparisonWindowHours * HOUR_MS;
  const liquidityWindow = liquidities.filter((point) => point.time >= liquidityWindowStart);
  const oldestConcentration = concentrations[0];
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
  const turnover = cohortTurnover(
    concentrationSnapshots,
    pointWindowStart,
    policy.minimumPointHistoryHours,
  );

  const holderSpanHours = holders.length > 1
    ? ((latestHolder?.time ?? 0) - (firstHolder?.time ?? 0)) / HOUR_MS
    : 0;
  const concentrationSpanHours = concentrations.length > 1
    ? ((concentrations.at(-1)?.time ?? 0) - (concentrations[0]?.time ?? 0)) / HOUR_MS
    : 0;
  const concentrationHistoryHours = concentrationSnapshots.length > 1
    ? Math.max(0, (
      Date.parse(concentrationSnapshots.at(-1)!.ts.value) -
      Date.parse(concentrationSnapshots[0]!.ts.value)
    ) / HOUR_MS)
    : 0;
  const liquiditySpanHours = liquidities.length > 1
    ? ((latestLiquidity?.time ?? 0) - (firstLiquidity?.time ?? 0)) / HOUR_MS
    : 0;
  const pointSpanHours = Math.min(concentrationSpanHours, liquiditySpanHours);
  const holderHistoryHours = Math.max(0, holderSpanHours);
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
    ...(latestRawConcentration
      ? [
        ...latestRawConcentration.ts.evidence,
        ...latestRawConcentration.top10Pct.evidence,
        ...(latestRawConcentration.members?.evidence ?? []),
      ]
      : []),
    ...(holders.length === 0
      ? [evidenceFor(
        { endpoint: "internal:risk-engine", paramsWithoutKey: {}, fetchedAt: evaluatedAt },
        [],
        "/input/holderSnapshots",
      )]
      : []),
    ...(concentrationSnapshots.length === 0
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
    minimumAvailableFactors: policyMetric(
      policy.minimumAvailableFactors,
      "/minimumAvailableFactors",
      evaluatedAt,
    ),
  };
  const factorReasons = {
    holderTrend: [
      ...(holders.length < 2 || holderSpanHours < policy.minimumHolderHistoryHours
        ? [`Holder history is ${holderHistoryHours.toFixed(1)}h; ${policy.minimumHolderHistoryHours}h is required`]
        : []),
      ...(!asOf24 || change24h === undefined
        ? [`No holder sample within ${policy.maximumHolderAnchorGapHours}h of the 24-hour comparison point`]
        : []),
      ...(!asOf72 || change72h === undefined
        ? [`No holder sample within ${policy.maximumHolderAnchorGapHours}h of the 72-hour comparison point`]
        : []),
      ...(slope === undefined ? ["Holder trend slope is not computable"] : []),
    ],
    concentrationDrift: [
      ...(concentrationSnapshots.length < policy.minimumPointSnapshots
        ? [`Concentration needs ${policy.minimumPointSnapshots} snapshots; found ${concentrationSnapshots.length}`]
        : []),
      ...(concentrationHistoryHours < policy.minimumPointHistoryHours
        ? [`Concentration history is ${concentrationHistoryHours.toFixed(1)}h; ${policy.minimumPointHistoryHours}h is required`]
        : []),
      ...(concentrations.length < policy.minimumPointSnapshots
        ? [`Comparable concentration samples need the same 10 holders; found ${concentrations.length}`]
        : []),
      ...(concentrationSpanHours < policy.minimumPointHistoryHours
        ? [`Comparable concentration history is ${concentrationSpanHours.toFixed(1)}h; ${policy.minimumPointHistoryHours}h is required`]
        : []),
      ...(!concentrationResult.latestComplete && concentrationSnapshots.length > 0
        ? ["Latest top-holder response is missing one or more holders from the comparison cohort"]
        : []),
      ...(concentrationChange === undefined ? ["Concentration change is not computable"] : []),
    ],
    liquidityDecay: [
      ...(liquidities.length < policy.minimumPointSnapshots
        ? [`Liquidity needs ${policy.minimumPointSnapshots} snapshots for the pinned pool; found ${liquidities.length}`]
        : []),
      ...(liquidityHistoryHours < policy.minimumPointHistoryHours
        ? [`Pinned-pool liquidity history is ${liquidityHistoryHours.toFixed(1)}h; ${policy.minimumPointHistoryHours}h is required`]
        : []),
      ...(liquidityChange === undefined ? ["Pinned-pool reserve change is not computable"] : []),
    ],
  };
  const turnoverRule = policy.cohortTurnoverDuringLiquidityDecay;
  const liquidityAlreadyBreached =
    factorReasons.liquidityDecay.length === 0 &&
    liquidityChange !== undefined &&
    liquidityChange <= policy.thresholds.liquidityDecayPct;
  const cohortTurnoverTriggered =
    turnoverRule.enabled &&
    liquidityAlreadyBreached &&
    turnover.departedWalletCount !== null &&
    turnover.departedWalletCount.value >= turnoverRule.minimumDepartedWallets;
  if (cohortTurnoverTriggered) factorReasons.concentrationDrift = [];
  const coverage = {
    sufficient: false,
    reasons: Object.entries(factorReasons).flatMap(([factor, reasons]) =>
      reasons.map((reason) => `${factor}: ${reason}`),
    ),
    factors: {
      holderTrend: {
        hours: measured(holderHistoryHours, coverageEvidence),
        minimumHours: policySource.minimumHolderHistoryHours,
        sufficient: factorReasons.holderTrend.length === 0,
        status: factorReasons.holderTrend.length === 0 ? "AVAILABLE" as const : "UNAVAILABLE" as const,
        unavailableReason: factorReasons.holderTrend.join("; ") || null,
      },
      concentrationDrift: {
        hours: measured(concentrationHistoryHours, coverageEvidence),
        minimumHours: policyMetric(
          policy.minimumPointHistoryHours,
          "/minimumPointHistoryHours",
          evaluatedAt,
        ),
        sufficient: factorReasons.concentrationDrift.length === 0,
        status: factorReasons.concentrationDrift.length === 0 ? "AVAILABLE" as const : "UNAVAILABLE" as const,
        unavailableReason: factorReasons.concentrationDrift.join("; ") || null,
      },
      liquidityDecay: {
        hours: measured(liquidityHistoryHours, coverageEvidence),
        minimumHours: policyMetric(
          policy.minimumPointHistoryHours,
          "/minimumPointHistoryHours",
          evaluatedAt,
        ),
        sufficient: factorReasons.liquidityDecay.length === 0,
        status: factorReasons.liquidityDecay.length === 0 ? "AVAILABLE" as const : "UNAVAILABLE" as const,
        unavailableReason: factorReasons.liquidityDecay.join("; ") || null,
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
  coverage.sufficient = Object.values(coverage.factors)
    .filter((factor) => factor.sufficient).length >= policy.minimumAvailableFactors;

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
    status: coverage.factors.holderTrend.status,
    unavailableReason: coverage.factors.holderTrend.unavailableReason,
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
    status: coverage.factors.concentrationDrift.status,
    unavailableReason: coverage.factors.concentrationDrift.unavailableReason,
    reason: cohortTurnoverTriggered ? "cohort turnover during liquidity decay" : null,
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
    breached: cohortTurnoverTriggered || (
      concentrationChange !== undefined &&
      concentrationChange >= policy.thresholds.concentrationIncreasePctPoints
    ),
  };
  const cohortTurnoverReport = {
    ...turnover,
    minimumDepartedWallets: policyMetric(
      turnoverRule.minimumDepartedWallets,
      "/cohortTurnoverDuringLiquidityDecay/minimumDepartedWallets",
      evaluatedAt,
    ),
    policyEnabled: turnoverRule.enabled,
  };
  const liquidityDecay = {
    status: coverage.factors.liquidityDecay.status,
    unavailableReason: coverage.factors.liquidityDecay.unavailableReason,
    firstPoint: toRiskPoint(oldestLiquidity),
    lastPoint: toRiskPoint(latestLiquidity),
    poolAddress: latestLiquiditySnapshot?.poolAddress ?? null,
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

  const knownFactors = [
    { available: coverage.factors.holderTrend.sufficient, breached: holderTrend.breached },
    { available: coverage.factors.concentrationDrift.sufficient, breached: concentrationDrift.breached },
    { available: coverage.factors.liquidityDecay.sufficient, breached: liquidityDecay.breached },
  ];
  const score = knownFactors.reduce((total, factor, index) => {
    if (!factor.available || !factor.breached) return total;
    return total + [
      policy.weights.holderTrend,
      policy.weights.concentrationDrift,
      policy.weights.liquidityDecay,
    ][index]!;
  }, 0);
  const availableBreaches = knownFactors.filter((factor) => factor.available && factor.breached).length;
  const verdict: RiskVerdict = !coverage.sufficient
    ? "INSUFFICIENT_DATA"
    : availableBreaches >= 2
      ? "EXIT"
      : availableBreaches === 1
        ? "WATCH"
        : "SAFE";

  const evidence = dedupeEvidence([
    ...coverageEvidence,
    ...holderEvidence,
    ...concentrationEvidence,
    ...Object.values(turnover).flatMap((metric) => metric?.evidence ?? []),
    ...liquidityEvidence,
    ...holderTrend.threshold24hPct.evidence,
    ...holderTrend.threshold72hPct.evidence,
    ...holderTrend.weight.evidence,
    ...concentrationDrift.thresholdPctPoints.evidence,
    ...concentrationDrift.weight.evidence,
    ...liquidityDecay.thresholdPct.evidence,
    ...liquidityDecay.weight.evidence,
    ...cohortTurnoverReport.minimumDepartedWallets.evidence,
    ...coverage.comparisonWindowHours.evidence,
    ...coverage.maximumHolderAnchorGapHours.evidence,
    ...coverage.minimumHolderHistoryHours.evidence,
    ...coverage.minimumPointHistoryHours.evidence,
    ...coverage.minimumPointSnapshots.evidence,
    ...coverage.minimumAvailableFactors.evidence,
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
    cohortTurnover: cohortTurnoverReport,
    liquidityDecay,
    ...(input.priceSnapshot ? { priceUsd: input.priceSnapshot.priceUsd } : {}),
    evidence,
  };
}
