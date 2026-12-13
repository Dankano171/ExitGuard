import { createHash } from "node:crypto";

export type FactValue = string | number | boolean | null;
export type FactorKey = "holderTrend" | "concentrationDrift" | "liquidityDecay";
export type FactorState = "breached" | "not breached" | "unavailable";

export interface ExplainFact {
  id: string;
  kind: "verdict" | "factor" | "data-quality" | "cohort-turnover";
  factor?: FactorKey;
  fields: Record<string, FactValue>;
  units: Record<string, string>;
}

export interface MintExplainFacts {
  mint: string;
  mintAddress: string;
  verdict: string;
  facts: ExplainFact[];
}

export interface ModelEvidenceFacts {
  mint: string;
  verdict: string;
  facts: ExplainFact[];
}

interface UnknownRecord {
  [key: string]: unknown;
}

function record(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function factorState(
  status: unknown,
  value: number | null,
  threshold: number | null,
  direction: "lower" | "higher",
  breachedOverride?: boolean,
): FactorState {
  if (status !== "AVAILABLE" || value === null || threshold === null) return "unavailable";
  if (breachedOverride !== undefined) return breachedOverride ? "breached" : "not breached";
  return direction === "lower"
    ? value <= threshold ? "breached" : "not breached"
    : value >= threshold ? "breached" : "not breached";
}

function appendFactorFact(
  facts: ExplainFact[],
  id: string,
  factor: FactorKey,
  fields: Record<string, FactValue>,
  units: Record<string, string>,
): void {
  facts.push({ id, kind: "factor", factor, fields, units });
}

function factorStats(token: UnknownRecord, factor: FactorKey): UnknownRecord {
  const stats = record(token.factorSeriesStats);
  return record(stats?.[factor]) ?? {};
}

function coverageHours(token: UnknownRecord, factor: FactorKey): number | null {
  return finiteNumber(record(token.coverageHours)?.[factor]);
}

function addMetricFact(
  facts: ExplainFact[],
  token: UnknownRecord,
  id: string,
  factor: FactorKey,
  status: unknown,
  value: number | null,
  threshold: number | null,
  direction: "lower" | "higher",
  unit: string,
  breachedOverride?: boolean,
): void {
  const state = factorState(status, value, threshold, direction, breachedOverride);
  const stats = factorStats(token, factor);
  const sampleCount = finiteNumber(stats.sampleCount);
  const largestGapMinutes = finiteNumber(stats.largestGapMinutes);
  appendFactorFact(facts, id, factor, {
    state,
    value,
    threshold,
    headroom: value === null || threshold === null
      ? null
      : direction === "lower" ? value - threshold : threshold - value,
    sampleCount,
    coverageHours: coverageHours(token, factor),
    largestGapMinutes,
  }, {
    value: unit,
    threshold: unit,
    headroom: unit,
    sampleCount: "samples",
    coverageHours: "hours",
    largestGapMinutes: "minutes",
  });
}

export function shortMint(mint: string): string {
  return `${mint.slice(0, 4)}...${mint.slice(-4)}`;
}

export function buildMintExplainFacts(value: unknown): MintExplainFacts {
  const token = record(value);
  const factors = record(token?.factors);
  const holder = record(factors?.holderTrend);
  const concentration = record(factors?.concentrationDrift);
  const liquidity = record(factors?.liquidityDecay);
  const mintAddress = text(token?.tokenAddress);
  const verdict = text(token?.verdict);
  if (
    !token || !factors || !holder || !concentration || !liquidity ||
    !mintAddress ||
    !verdict || !["SAFE", "WATCH", "EXIT", "INSUFFICIENT_DATA"].includes(verdict)
  ) {
    throw new Error("Exported mint record is incomplete");
  }

  const facts: ExplainFact[] = [{
    id: "F1",
    kind: "verdict",
    fields: { value: verdict },
    units: {},
  }];
  addMetricFact(
    facts,
    token,
    "F2",
    "holderTrend",
    holder.status,
    finiteNumber(holder.change24hPct),
    finiteNumber(record(holder.thresholds)?.change24hPct),
    "lower",
    "%",
  );
  addMetricFact(
    facts,
    token,
    "F3",
    "holderTrend",
    holder.status,
    finiteNumber(holder.change72hPct),
    finiteNumber(record(holder.thresholds)?.change72hPct),
    "lower",
    "%",
  );
  addMetricFact(
    facts,
    token,
    "F4",
    "concentrationDrift",
    concentration.status,
    finiteNumber(concentration.changeTop10PctPoints),
    finiteNumber(concentration.thresholdPctPoints),
    "higher",
    "pp",
    typeof concentration.breached === "boolean" ? concentration.breached : undefined,
  );
  addMetricFact(
    facts,
    token,
    "F5",
    "liquidityDecay",
    liquidity.status,
    finiteNumber(liquidity.changeReservePct),
    finiteNumber(liquidity.thresholdPct),
    "lower",
    "%",
  );

  const liquidityEvidence = Array.isArray(liquidity.evidence)
    ? liquidity.evidence
    : [];
  facts.push({
    id: "F6",
    kind: "data-quality",
    fields: { missingPool: !liquidityEvidence.some((entry) =>
      record(entry)?.metric === "pinned pool address"
    ) },
    units: {},
  });

  const cohort = record(concentration.cohortTurnover);
  if (
    cohort &&
    (finiteNumber(cohort.departedCount) !== null ||
      finiteNumber(cohort.netShareLeavingPp) !== null)
  ) {
    facts.push({
      id: "F7",
      kind: "cohort-turnover",
      factor: "concentrationDrift",
      fields: {
        departedCount: finiteNumber(cohort.departedCount),
        netShareLeavingPp: finiteNumber(cohort.netShareLeavingPp),
      },
      units: { departedCount: "wallets", netShareLeavingPp: "pp" },
    });
  }

  return { mint: shortMint(mintAddress), mintAddress, verdict, facts };
}

export function inputHash(facts: MintExplainFacts): string {
  const roundedFacts = facts.facts.map((fact) => ({
    id: fact.id,
    kind: fact.kind,
    factor: fact.factor ?? null,
    fields: Object.fromEntries(
      Object.entries(fact.fields).map(([field, value]) => [
        field,
        typeof value === "number" ? Math.round(value * 10) / 10 : value,
      ]),
    ),
  }));
  return createHash("sha256")
    .update(JSON.stringify({ verdict: facts.verdict, facts: roundedFacts }))
    .digest("hex");
}
