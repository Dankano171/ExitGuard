import { z } from "zod";
import type { Evidence, Evidenced } from "../evidence/evidence.js";

export type { Evidence, Evidenced };

export interface HolderSnapshot {
  ts: Evidenced<string>;
  holderCount: Evidenced<number>;
}

export interface ConcentrationSnapshot {
  ts: Evidenced<string>;
  top10Pct: Evidenced<number>;
  top1Pct: Evidenced<number>;
  excludedLabels: Evidenced<string[]>;
  members?: Evidenced<ConcentrationMember[]> | undefined;
}

export interface ConcentrationMember {
  address: string;
  rank: number;
  percentage: number;
}

export interface LiquiditySnapshot {
  ts: Evidenced<string>;
  poolAddress: Evidenced<string>;
  reserveUsd: Evidenced<number>;
  baseLiqUsd: Evidenced<number>;
  quoteLiqUsd: Evidenced<number>;
}

export interface PriceSnapshot {
  ts: Evidenced<string>;
  tokenAddress: Evidenced<string>;
  priceUsd: Evidenced<number>;
}

export interface OhlcvCandle {
  ts: Evidenced<number>;
  open: Evidenced<number>;
  high: Evidenced<number>;
  low: Evidenced<number>;
  close: Evidenced<number>;
  volume: Evidenced<number>;
}

const evidenceSchema = z.object({
  endpoint: z.string().min(1),
  paramsWithoutKey: z.record(z.string(), z.string()),
  fetchedAt: z.string().datetime({ offset: true }),
  rawValue: z.unknown(),
  jsonPointer: z.string(),
});

const stringValueSchema = z.object({
  value: z.string(),
  evidence: z.array(evidenceSchema).min(1),
});

const numberValueSchema = z.object({
  value: z.number().finite(),
  evidence: z.array(evidenceSchema).min(1),
});

const stringArrayValueSchema = z.object({
  value: z.array(z.string()),
  evidence: z.array(evidenceSchema).min(1),
});

const concentrationMembersValueSchema = z.object({
  value: z.array(z.object({
    address: z.string().min(1),
    rank: z.number().int().positive(),
    percentage: z.number().finite().min(0).max(100),
  })),
  evidence: z.array(evidenceSchema).min(1),
});

export const holderSnapshotSchema: z.ZodType<HolderSnapshot> = z.object({
  ts: stringValueSchema,
  holderCount: numberValueSchema,
});

export const concentrationSnapshotSchema: z.ZodType<ConcentrationSnapshot> = z.object({
  ts: stringValueSchema,
  top10Pct: numberValueSchema,
  top1Pct: numberValueSchema,
  excludedLabels: stringArrayValueSchema,
  members: concentrationMembersValueSchema.optional(),
});

export const liquiditySnapshotSchema: z.ZodType<LiquiditySnapshot> = z.object({
  ts: stringValueSchema,
  poolAddress: stringValueSchema,
  reserveUsd: numberValueSchema,
  baseLiqUsd: numberValueSchema,
  quoteLiqUsd: numberValueSchema,
});

export const priceSnapshotSchema: z.ZodType<PriceSnapshot> = z.object({
  ts: stringValueSchema,
  tokenAddress: stringValueSchema,
  priceUsd: numberValueSchema,
});

export const storedTokenSnapshotSchema = z.object({
  tokenAddress: z.string().min(1),
  recordedAt: z.string().datetime({ offset: true }),
  concentration: concentrationSnapshotSchema,
  liquidity: liquiditySnapshotSchema,
  price: priceSnapshotSchema,
});

export type StoredTokenSnapshot = z.infer<typeof storedTokenSnapshotSchema>;
