import { z } from "zod";
import type { CoinGeckoClient } from "../coingecko/client.js";
import type { Evidence } from "../evidence/evidence.js";
import { MAX_ADDITIONAL_MINTS } from "./universe.js";

const NETWORK = "solana";
const MAX_REQUESTS = 1 + MAX_ADDITIONAL_MINTS * 2;

const decimalString = z.string()
  .regex(/^(?:\d+\.?\d*|\.\d+)$/)
  .refine((value) => Number.isFinite(Number(value)));

const poolSchema = z.object({
  id: z.string(),
  type: z.literal("pool"),
  attributes: z.object({
    address: z.string().min(1),
    pool_created_at: z.string().datetime({ offset: true }),
    reserve_in_usd: decimalString,
    volume_usd: z.object({ h24: decimalString }),
  }),
  relationships: z.object({
    base_token: z.object({
      data: z.object({ id: z.string(), type: z.literal("token") }),
    }),
  }),
});

const poolListingSchema = z.object({
  data: z.array(z.unknown()),
  included: z.array(z.object({
    id: z.string(),
    type: z.string(),
    attributes: z.object({
      address: z.string().optional(),
      symbol: z.string().optional(),
      name: z.string().optional(),
    }),
  })).optional(),
});

const tokenInfoSchema = z.object({
  data: z.object({
    attributes: z.object({
      address: z.string().min(1),
      name: z.string().optional(),
      symbol: z.string().min(1),
      categories: z.array(z.string()).optional(),
      holders: z.object({ count: z.number().int().nonnegative() }),
    }),
  }),
});

const holderChartSchema = z.object({
  data: z.object({
    attributes: z.object({
      token_holders_list: z.array(z.tuple([
        z.string().datetime({ offset: true }),
        z.number().int().nonnegative(),
      ])),
    }),
  }),
});

const candidatesConfigSchema = z.object({
  minimumLiquidityUsd: z.number().nonnegative(),
  maximumLiquidityUsd: z.number().positive(),
  minimumVolume24hUsd: z.number().nonnegative(),
  maximumVolume24hUsd: z.number().positive(),
  minimumPoolAgeDays: z.number().nonnegative(),
  maximumPoolAgeDays: z.number().positive(),
  minimumHolderCount: z.number().int().nonnegative(),
  maximumHolderCount: z.number().int().positive(),
  minimumHolderHistoryDays: z.number().positive().max(7),
  maxCandidates: z.number().int().positive().max(MAX_ADDITIONAL_MINTS),
  denylist: z.object({
    categorySubstrings: z.array(z.string()),
    symbolExact: z.array(z.string()),
    symbolSubstrings: z.array(z.string()),
    nameSubstrings: z.array(z.string()),
  }),
});

export type CandidatesConfig = z.infer<typeof candidatesConfigSchema>;

export function parseCandidatesConfig(input: unknown): CandidatesConfig {
  return candidatesConfigSchema.parse(input);
}

export interface CandidateToken {
  symbol: string;
  mintAddress: string;
  liquidityUsd: number;
  volume24hUsd: number;
  holderCount: number;
  holderChange7dPct: number;
  holderChange: {
    firstCount: number;
    lastCount: number;
  };
  poolAddress: string;
  poolAgeDays: number;
  evidence: {
    liquidityUsd: Evidence;
    volume24hUsd: Evidence;
    poolAgeDays: Evidence;
    holderCount: Evidence;
    holderChange7dPct: Evidence;
  };
}

export interface CandidateListing {
  candidates: CandidateToken[];
  notices: string[];
  requestsUsed: number;
  requestsMaximum: number;
}

export interface CandidateOptions {
  now?: number;
  config: CandidatesConfig;
}

function poolFiltersFor(config: CandidatesConfig): Record<string, string> {
  return {
    networks: NETWORK,
    include: "base_token,quote_token",
    page: "1",
    sort: "h24_volume_usd_desc",
    reserve_in_usd_min: String(config.minimumLiquidityUsd),
    reserve_in_usd_max: String(config.maximumLiquidityUsd),
    h24_volume_usd_min: String(config.minimumVolume24hUsd),
    h24_volume_usd_max: String(config.maximumVolume24hUsd),
    pool_created_hour_min: String(config.minimumPoolAgeDays * 24),
    pool_created_hour_max: String(config.maximumPoolAgeDays * 24),
  };
}

function makeEvidence(
  endpoint: string,
  paramsWithoutKey: Record<string, string>,
  fetchedAt: string,
  rawValue: unknown,
  jsonPointer: string,
): Evidence {
  return { endpoint, paramsWithoutKey: { ...paramsWithoutKey }, fetchedAt, rawValue, jsonPointer };
}

function includedById(
  entries: z.infer<typeof poolListingSchema>["included"],
): Map<string, { address: string | undefined; symbol: string | undefined; name: string | undefined }> {
  return new Map(
    (entries ?? [])
      .filter((entry) => entry.type === "token")
      .map((entry) => [entry.id, {
        address: entry.attributes.address,
        symbol: entry.attributes.symbol,
        name: entry.attributes.name,
      }]),
  );
}

function getSuccessfulBody(
  status: number,
  ok: boolean,
  endpoint: string,
  body: unknown,
): unknown {
  if (!ok) {
    throw new Error(`CoinGecko ${endpoint} request failed (HTTP ${status})`);
  }
  return body;
}

function containsAny(value: string | undefined, terms: string[]): boolean {
  const normalized = value?.toLocaleLowerCase();
  return normalized !== undefined && terms.some((term) =>
    normalized.includes(term.toLocaleLowerCase()));
}

function isDenied(
  token: { name?: string; symbol: string; categories?: string[] },
  denylist: CandidatesConfig["denylist"],
): boolean {
  const symbol = token.symbol.toLocaleLowerCase();
  return denylist.symbolExact.some((item) => symbol === item.toLocaleLowerCase()) ||
    containsAny(token.symbol, denylist.symbolSubstrings) ||
    containsAny(token.name, denylist.nameSubstrings) ||
    token.categories?.some((category) => containsAny(category, denylist.categorySubstrings)) === true;
}

function holderChange(
  input: unknown,
  now: number,
  minimumHistoryDays: number,
): {
  first: [string, number];
  last: [string, number];
  changePct: number;
} | undefined {
  const parsed = holderChartSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const start = now - 7 * 24 * 60 * 60 * 1000;
  const points = parsed.data.data.attributes.token_holders_list
    .filter(([timestamp]) => {
      const time = Date.parse(timestamp);
      return time >= start && time <= now;
    })
    .sort(([left], [right]) => Date.parse(left) - Date.parse(right));
  const first = points[0];
  const last = points.at(-1);
  if (
    !first ||
    !last ||
    Date.parse(last[0]) - Date.parse(first[0]) < minimumHistoryDays * 24 * 60 * 60 * 1000 ||
    first[1] === 0
  ) {
    return undefined;
  }

  return {
    first,
    last,
    changePct: ((last[1] - first[1]) / first[1]) * 100,
  };
}

export async function findCandidates(
  client: CoinGeckoClient,
  options: CandidateOptions,
): Promise<CandidateListing> {
  const config = options.config;
  const now = options.now ?? Date.now();
  const poolsEndpoint = "/onchain/pools/megafilter";
  const requestParams = poolFiltersFor(config);
  const poolResponse = await client.get(poolsEndpoint, requestParams);
  const poolBody = getSuccessfulBody(
    poolResponse.status,
    poolResponse.ok,
    poolsEndpoint,
    poolResponse.body,
  );
  const listing = poolListingSchema.parse(poolBody);
  const included = includedById(listing.included);
  const notices = new Set<string>();
  const tokenCandidates = new Map<string, {
    mintAddress: string;
    symbolHint?: string;
    nameHint?: string;
    poolAddress: string;
    liquidityUsd: number;
    volume24hUsd: number;
    poolAgeDays: number;
    poolPointer: string;
    poolRaw: z.infer<typeof poolSchema>["attributes"];
  }>();

  for (const [index, rawPool] of listing.data.entries()) {
    const parsed = poolSchema.safeParse(rawPool);
    if (!parsed.success) {
      notices.add("Pools missing required documented fields were omitted.");
      continue;
    }
    const pool = parsed.data;
    const poolAgeDays = (now - Date.parse(pool.attributes.pool_created_at)) / 86_400_000;
    const liquidityUsd = Number(pool.attributes.reserve_in_usd);
    const volume24hUsd = Number(pool.attributes.volume_usd.h24);
    if (
      poolAgeDays < config.minimumPoolAgeDays ||
      poolAgeDays > config.maximumPoolAgeDays ||
      liquidityUsd < config.minimumLiquidityUsd ||
      liquidityUsd > config.maximumLiquidityUsd ||
      volume24hUsd < config.minimumVolume24hUsd ||
      volume24hUsd > config.maximumVolume24hUsd
    ) {
      continue;
    }

    const baseToken = included.get(pool.relationships.base_token.data.id);
    if (!baseToken?.address) {
      notices.add("Pools missing base-token mint data were omitted.");
      continue;
    }
    if (tokenCandidates.has(baseToken.address)) continue;

    tokenCandidates.set(baseToken.address, {
      mintAddress: baseToken.address,
      ...(baseToken.symbol ? { symbolHint: baseToken.symbol } : {}),
      ...(baseToken.name ? { nameHint: baseToken.name } : {}),
      poolAddress: pool.attributes.address,
      liquidityUsd,
      volume24hUsd,
      poolAgeDays,
      poolPointer: `/data/${index}`,
      poolRaw: pool.attributes,
    });
  }

  const candidates: CandidateToken[] = [];
  let infoRequests = 0;
  for (const candidate of tokenCandidates.values()) {
    if (infoRequests >= config.maxCandidates) break;
    if (isDenied({
      symbol: candidate.symbolHint ?? "",
      ...(candidate.nameHint ? { name: candidate.nameHint } : {}),
    }, config.denylist)) {
      continue;
    }

    const infoEndpoint = `/onchain/networks/${NETWORK}/tokens/${encodeURIComponent(candidate.mintAddress)}/info`;
    infoRequests += 1;
    const infoResponse = await client.get(infoEndpoint);
    if (!infoResponse.ok) {
      notices.add("Candidates without a successful token-info response were omitted.");
      continue;
    }
    const infoParsed = tokenInfoSchema.safeParse(infoResponse.body);
    if (!infoParsed.success || infoParsed.data.data.attributes.address !== candidate.mintAddress) {
      notices.add("Candidates missing matching holder-count data were omitted.");
      continue;
    }

    const attributes = infoParsed.data.data.attributes;
    if (isDenied({
      symbol: attributes.symbol,
      ...(attributes.name ? { name: attributes.name } : {}),
      ...(attributes.categories ? { categories: attributes.categories } : {}),
    }, config.denylist)) continue;
    const holderCount = attributes.holders.count;
    if (
      holderCount < config.minimumHolderCount ||
      holderCount > config.maximumHolderCount
    ) {
      continue;
    }

    const chartEndpoint =
      `/onchain/networks/${NETWORK}/tokens/${encodeURIComponent(candidate.mintAddress)}/holders_chart`;
    const chartParams = { days: "7" };
    const chartResponse = await client.get(chartEndpoint, chartParams);
    if (!chartResponse.ok) {
      notices.add("Candidates without a successful holders-chart response were omitted.");
      continue;
    }
    const change = holderChange(chartResponse.body, now, config.minimumHolderHistoryDays);
    if (!change) {
      notices.add("Candidates with incomplete seven-day holder history were omitted.");
      continue;
    }

    const poolFetchedAt = poolResponse.headers.date ?? new Date(now).toISOString();
    const infoFetchedAt = infoResponse.headers.date ?? new Date(now).toISOString();
    const chartFetchedAt = chartResponse.headers.date ?? new Date(now).toISOString();
    candidates.push({
      symbol: attributes.symbol,
      mintAddress: candidate.mintAddress,
      liquidityUsd: candidate.liquidityUsd,
      volume24hUsd: candidate.volume24hUsd,
      holderCount,
      holderChange7dPct: change.changePct,
      holderChange: { firstCount: change.first[1], lastCount: change.last[1] },
      poolAddress: candidate.poolAddress,
      poolAgeDays: candidate.poolAgeDays,
      evidence: {
        liquidityUsd: makeEvidence(
          poolsEndpoint,
          requestParams,
          poolFetchedAt,
          candidate.poolRaw.reserve_in_usd,
          `${candidate.poolPointer}/attributes/reserve_in_usd`,
        ),
        volume24hUsd: makeEvidence(
          poolsEndpoint,
          requestParams,
          poolFetchedAt,
          candidate.poolRaw.volume_usd,
          `${candidate.poolPointer}/attributes/volume_usd/h24`,
        ),
        poolAgeDays: makeEvidence(
          poolsEndpoint,
          requestParams,
          poolFetchedAt,
          candidate.poolRaw.pool_created_at,
          `${candidate.poolPointer}/attributes/pool_created_at`,
        ),
        holderCount: makeEvidence(
          infoEndpoint,
          {},
          infoFetchedAt,
          holderCount,
          "/data/attributes/holders/count",
        ),
        holderChange7dPct: makeEvidence(
          chartEndpoint,
          chartParams,
          chartFetchedAt,
          { first: change.first, last: change.last, changePct: change.changePct },
          "/data/attributes/token_holders_list",
        ),
      },
    });
  }

  candidates.sort((left, right) => left.holderChange7dPct - right.holderChange7dPct);
  if (client.requestsMade > MAX_REQUESTS) {
    throw new Error("Candidate request budget exceeded");
  }

  return {
    candidates,
    notices: [...notices],
    requestsUsed: client.requestsMade,
    requestsMaximum: MAX_REQUESTS,
  };
}
