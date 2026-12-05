import { z } from "zod";
import {
  evidenced,
  type EvidenceContext,
  type Evidenced,
} from "../evidence/evidence.js";
import type {
  ConcentrationSnapshot,
  HolderSnapshot,
  LiquiditySnapshot,
  PriceSnapshot,
} from "../data/types.js";
import { evaluateRisk, type RiskReport } from "../risk/engine.js";
import type { RiskPolicy } from "../risk/policy.js";

const scenarioPointSchema = z.object({
  ts: z.string().datetime({ offset: true }),
  holderCount: z.number().int().positive(),
  top10Pct: z.number().min(0).max(100),
  reserveUsd: z.number().nonnegative(),
  priceUsd: z.number().nonnegative(),
});

export const scenarioSchema = z.object({
  label: z.literal("SYNTHETIC"),
  id: z.string().regex(/^[a-z0-9-]+$/),
  tokenAddress: z.string().min(1),
  history: z.array(scenarioPointSchema).min(4),
}).superRefine((scenario, context) => {
  for (let index = 1; index < scenario.history.length; index += 1) {
    if (Date.parse(scenario.history[index]!.ts) <= Date.parse(scenario.history[index - 1]!.ts)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["history", index, "ts"],
        message: "Scenario timestamps must be strictly increasing",
      });
    }
  }
});

export type Scenario = z.infer<typeof scenarioSchema>;

export interface ReplayEvent {
  ts: string;
  holderTrend: RiskReport["holderTrend"];
  concentrationDrift: RiskReport["concentrationDrift"];
  liquidityDecay: RiskReport["liquidityDecay"];
  verdict: RiskReport["verdict"];
  report: RiskReport;
}

function context(scenario: Scenario, ts: string): EvidenceContext {
  return {
    endpoint: `synthetic:scenario/${scenario.id}`,
    paramsWithoutKey: { scenario: scenario.id, data: "synthetic" },
    fetchedAt: ts,
  };
}

function value<T>(
  scenario: Scenario,
  pointIndex: number,
  field: string,
  raw: T,
): Evidenced<T> {
  const ts = scenario.history[pointIndex]!.ts;
  return evidenced(
    raw,
    context(scenario, ts),
    raw,
    `/history/${pointIndex}/${field}`,
  );
}

function snapshotsAt(scenario: Scenario, endIndex: number): {
  holders: HolderSnapshot[];
  concentrations: ConcentrationSnapshot[];
  liquidities: LiquiditySnapshot[];
  price: PriceSnapshot;
} {
  const rows = scenario.history.slice(0, endIndex + 1);
  const holders = rows.map((point, index) => ({
    ts: value(scenario, index, "ts", point.ts),
    holderCount: value(scenario, index, "holderCount", point.holderCount),
  }));
  const concentrations = rows.map((point, index) => ({
    ts: value(scenario, index, "ts", point.ts),
    top10Pct: value(scenario, index, "top10Pct", point.top10Pct),
    top1Pct: value(scenario, index, "top10Pct", point.top10Pct / 2),
    excludedLabels: evidenced(
      [],
      context(scenario, point.ts),
      [],
      `/history/${index}/excludedLabels`,
    ),
  }));
  const liquidities = rows.map((point, index) => ({
    ts: value(scenario, index, "ts", point.ts),
    poolAddress: evidenced(
      `synthetic-pool-${scenario.id}`,
      context(scenario, point.ts),
      `synthetic-pool-${scenario.id}`,
      `/history/${index}/poolAddress`,
    ),
    reserveUsd: value(scenario, index, "reserveUsd", point.reserveUsd),
    baseLiqUsd: value(scenario, index, "reserveUsd", point.reserveUsd / 2),
    quoteLiqUsd: value(scenario, index, "reserveUsd", point.reserveUsd / 2),
  }));
  const last = rows.at(-1)!;
  const price: PriceSnapshot = {
    ts: value(scenario, endIndex, "ts", last.ts),
    tokenAddress: evidenced(
      scenario.tokenAddress,
      context(scenario, last.ts),
      scenario.tokenAddress,
      "/tokenAddress",
    ),
    priceUsd: value(scenario, endIndex, "priceUsd", last.priceUsd),
  };
  return { holders, concentrations, liquidities, price };
}

export function replayScenario(scenarioInput: unknown, policy: RiskPolicy): ReplayEvent[] {
  const scenario = scenarioSchema.parse(scenarioInput);
  const firstTimelineIndex = scenario.history.findIndex((point, index) =>
    index >= 3 && Date.parse(point.ts) - Date.parse(scenario.history[0]!.ts) >=
      policy.minimumHolderHistoryHours * 60 * 60 * 1000,
  );
  if (firstTimelineIndex < 0) {
    throw new Error("SYNTHETIC scenario lacks enough holder history for policy coverage");
  }

  const events: ReplayEvent[] = [];
  for (let index = firstTimelineIndex; index < scenario.history.length; index += 1) {
    const snapshot = snapshotsAt(scenario, index);
    const report = evaluateRisk({
      tokenAddress: scenario.tokenAddress,
      holderSnapshots: snapshot.holders,
      concentrationSnapshots: snapshot.concentrations,
      liquiditySnapshots: snapshot.liquidities,
      priceSnapshot: snapshot.price,
    }, policy, scenario.history[index]!.ts);
    events.push({
      ts: scenario.history[index]!.ts,
      holderTrend: report.holderTrend,
      concentrationDrift: report.concentrationDrift,
      liquidityDecay: report.liquidityDecay,
      verdict: report.verdict,
      report,
    });
  }
  return events;
}
