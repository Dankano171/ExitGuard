import { z } from "zod";
import {
  evidenceFor,
  evidenced,
  type EvidenceContext,
} from "../evidence/evidence.js";
import type {
  ConcentrationSnapshot,
  ConcentrationMember,
  HolderSnapshot,
  LiquiditySnapshot,
  OhlcvCandle,
  PriceSnapshot,
} from "./types.js";

const decimalString = z.string().regex(/^-?(?:\d+\.?\d*|\.\d+)$/).transform(Number)
  .refine(Number.isFinite, "Expected a finite decimal string");
const nonNegativeDecimalString = decimalString.refine((value) => value >= 0);
const percentageString = nonNegativeDecimalString.refine((value) => value <= 100);
const timestamp = z.string().datetime({ offset: true });

const holdersResponseSchema = z.object({
  data: z.object({
    attributes: z.object({
      last_updated_at: timestamp,
      holders: z.array(z.object({
        rank: z.number().int().positive(),
        address: z.string().min(1),
        label: z.string().nullable(),
        amount: nonNegativeDecimalString,
        percentage: percentageString,
        value: nonNegativeDecimalString,
      })),
    }),
  }),
});

const holderChartResponseSchema = z.object({
  data: z.object({
    attributes: z.object({
      token_holders_list: z.array(z.tuple([timestamp, z.number().int().nonnegative()])),
    }),
  }),
});

const poolResponseSchema = z.object({
  data: z.object({
    attributes: z.object({
      address: z.string().min(1),
      reserve_in_usd: nonNegativeDecimalString,
      base_token_liquidity_usd: nonNegativeDecimalString,
      quote_token_liquidity_usd: nonNegativeDecimalString,
    }),
  }),
});

const ohlcvResponseSchema = z.object({
  data: z.object({
    attributes: z.object({
      ohlcv_list: z.array(z.tuple([
        z.number().int().positive(),
        z.number().nonnegative().finite(),
        z.number().nonnegative().finite(),
        z.number().nonnegative().finite(),
        z.number().nonnegative().finite(),
        z.number().nonnegative().finite(),
      ])),
    }),
  }),
});

const tokenPriceResponseSchema = z.object({
  data: z.object({
    attributes: z.object({
      token_prices: z.record(z.string(), nonNegativeDecimalString),
    }),
  }),
});

function pointer(path: Array<string | number>): string {
  return `/${path.map((part) => String(part).replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;
}

function rawAt(raw: unknown, path: Array<string | number>): unknown {
  let value: unknown = raw;
  for (const part of path) {
    if (Array.isArray(value) && typeof part === "number") {
      value = value[part];
    } else if (typeof value === "object" && value !== null && typeof part === "string") {
      value = (value as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return value;
}

function evidenceForRows(
  context: EvidenceContext,
  raw: unknown,
  pointerValue: string,
) {
  return [evidenceFor(context, raw, pointerValue)];
}

export function normalizeTopHolders(
  raw: unknown,
  context: EvidenceContext,
  excludedLabelTerms: string[],
): ConcentrationSnapshot {
  const response = holdersResponseSchema.parse(raw);
  const allHolders = response.data.attributes.holders;
  const terms = excludedLabelTerms
    .map((term) => term.toLocaleLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((term) => term.length > 0);
  const excluded = allHolders.filter((holder) => {
    const labelTokens = holder.label?.toLocaleLowerCase().match(/[a-z0-9]+/g) ?? [];
    const label = ` ${labelTokens.join(" ")} `;
    return terms.some((term) => label.includes(` ${term.join(" ")} `));
  });
  const eligible = allHolders
    .filter((holder) => !excluded.includes(holder))
    .sort((left, right) => left.rank - right.rank);
  const topTen = eligible.slice(0, 10);
  if (topTen.length === 0) {
    throw new Error("Top holders response has no eligible holders after label exclusions");
  }

  const holderPointer = pointer(["data", "attributes", "holders"]);
  const rawHolders = rawAt(raw, ["data", "attributes", "holders"]);
  const top1 = topTen[0];
  if (!top1) throw new Error("Top holders response is missing its first eligible holder");
  const top1Index = allHolders.indexOf(top1);
  const members: ConcentrationMember[] = eligible.map((holder) => ({
    address: holder.address,
    rank: holder.rank,
    percentage: holder.percentage,
  }));

  return {
    ts: evidenced(
      response.data.attributes.last_updated_at,
      context,
      response.data.attributes.last_updated_at,
      pointer(["data", "attributes", "last_updated_at"]),
    ),
    top10Pct: {
      value: topTen.reduce((sum, holder) => sum + holder.percentage, 0),
      evidence: evidenceForRows(context, rawHolders, holderPointer),
    },
    top1Pct: evidenced(
      top1.percentage,
      context,
      rawAt(raw, ["data", "attributes", "holders", top1Index, "percentage"]),
      pointer(["data", "attributes", "holders", top1Index, "percentage"]),
    ),
    excludedLabels: {
      value: excluded.flatMap((holder) => holder.label === null ? [] : [holder.label]),
      evidence: evidenceForRows(
        context,
        rawHolders,
        holderPointer,
      ),
    },
    members: {
      value: members,
      evidence: evidenceForRows(context, rawHolders, holderPointer),
    },
  };
}

export function normalizeHoldersChart(
  raw: unknown,
  context: EvidenceContext,
): HolderSnapshot[] {
  const response = holderChartResponseSchema.parse(raw);
  const rawRows = response.data.attributes.token_holders_list;
  return rawRows.map(([ts, holderCount], index) => {
    const tsPath = ["data", "attributes", "token_holders_list", index, 0] as const;
    const countPath = ["data", "attributes", "token_holders_list", index, 1] as const;
    return {
      ts: evidenced(ts, context, rawAt(raw, [...tsPath]), pointer([...tsPath])),
      holderCount: evidenced(
        holderCount,
        context,
        rawAt(raw, [...countPath]),
        pointer([...countPath]),
      ),
    };
  }).sort((left, right) => Date.parse(left.ts.value) - Date.parse(right.ts.value));
}

export function normalizePoolDetails(
  raw: unknown,
  context: EvidenceContext,
): LiquiditySnapshot {
  const response = poolResponseSchema.parse(raw);
  const attrs = response.data.attributes;
  return {
    ts: evidenced(context.fetchedAt, context, context.fetchedAt, ""),
    poolAddress: evidenced(
      attrs.address,
      context,
      rawAt(raw, ["data", "attributes", "address"]),
      pointer(["data", "attributes", "address"]),
    ),
    reserveUsd: evidenced(
      attrs.reserve_in_usd,
      context,
      rawAt(raw, ["data", "attributes", "reserve_in_usd"]),
      pointer(["data", "attributes", "reserve_in_usd"]),
    ),
    baseLiqUsd: evidenced(
      attrs.base_token_liquidity_usd,
      context,
      rawAt(raw, ["data", "attributes", "base_token_liquidity_usd"]),
      pointer(["data", "attributes", "base_token_liquidity_usd"]),
    ),
    quoteLiqUsd: evidenced(
      attrs.quote_token_liquidity_usd,
      context,
      rawAt(raw, ["data", "attributes", "quote_token_liquidity_usd"]),
      pointer(["data", "attributes", "quote_token_liquidity_usd"]),
    ),
  };
}

export function normalizeOhlcv(raw: unknown, context: EvidenceContext): OhlcvCandle[] {
  const response = ohlcvResponseSchema.parse(raw);
  return response.data.attributes.ohlcv_list.map((row, index) => {
    const rawRow = row;
    const make = (value: number, position: number) =>
      evidenced(
        value,
        context,
        rawRow[position],
        pointer(["data", "attributes", "ohlcv_list", index, position]),
      );
    return {
      ts: make(row[0], 0),
      open: make(row[1], 1),
      high: make(row[2], 2),
      low: make(row[3], 3),
      close: make(row[4], 4),
      volume: make(row[5], 5),
    };
  });
}

export function normalizeTokenPrice(
  raw: unknown,
  tokenAddress: string,
  context: EvidenceContext,
): PriceSnapshot {
  const response = tokenPriceResponseSchema.parse(raw);
  const price = response.data.attributes.token_prices[tokenAddress];
  if (price === undefined) {
    throw new Error("Token price response did not contain the requested token address");
  }
  const tokenPointer = pointer(["data", "attributes", "token_prices", tokenAddress]);
  return {
    ts: evidenced(context.fetchedAt, context, context.fetchedAt, ""),
    tokenAddress: evidenced(tokenAddress, context, tokenAddress, ""),
    priceUsd: evidenced(price, context, rawAt(raw, ["data", "attributes", "token_prices", tokenAddress]), tokenPointer),
  };
}
