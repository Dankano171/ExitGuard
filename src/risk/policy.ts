import { z } from "zod";

const policySchema = z.object({
  comparisonWindowHours: z.number().positive(),
  minimumHolderHistoryHours: z.number().positive(),
  minimumPointHistoryHours: z.number().positive(),
  minimumPointSnapshots: z.number().int().min(2),
  minimumAvailableFactors: z.number().int().min(1).max(3),
  maximumHolderAnchorGapHours: z.number().positive(),
  thresholds: z.object({
    holderDecline24hPct: z.number().negative(),
    holderDecline72hPct: z.number().negative(),
    concentrationIncreasePctPoints: z.number().positive(),
    liquidityDecayPct: z.number().negative(),
  }),
  weights: z.object({
    holderTrend: z.number().nonnegative(),
    concentrationDrift: z.number().nonnegative(),
    liquidityDecay: z.number().nonnegative(),
  }).refine(
    (weights) => weights.holderTrend + weights.concentrationDrift + weights.liquidityDecay === 100,
    "Risk factor weights must sum to 100",
  ),
  cohortTurnoverDuringLiquidityDecay: z.object({
    enabled: z.boolean().default(true),
    turnoverMinWallets: z.number().int().positive().default(5),
    turnoverMinNetSharePp: z.number().nonnegative().default(2),
  }).default({ enabled: true, turnoverMinWallets: 5, turnoverMinNetSharePp: 2 }),
  excludedLabelTerms: z.array(z.string().min(1)),
});

export type RiskPolicy = z.infer<typeof policySchema>;

export function parseRiskPolicy(value: unknown): RiskPolicy {
  return policySchema.parse(value);
}
