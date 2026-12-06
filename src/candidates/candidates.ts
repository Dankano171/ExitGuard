import { z } from "zod";
import type { CoinGeckoClient } from "../coingecko/client.js";
import type { Evidence } from "../evidence/evidence.js";

const NETWORK = "solana";
const MIN_RESERVE_USD = 200_000;
const MAX_RESERVE_USD = 5_000_000;
const MIN_VOLUME_USD = 50_000;
const MIN_POOL_AGE_HOURS = 14 * 24;
const MAX_REQUESTS = 9;
const MAX_TOKEN_INFO_REQUESTS = MAX_REQUESTS - 1;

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
    }),
  })).optional(),
});

const tokenInfoSchema = z.object({
  data: z.object({
    attributes: z.object({
      address: z.string().min(1),
      symbol: z.string().min(1),
      holders: z.object({ count: z.number().int().nonnegative() }),
    }),
  }),
});

export interface CandidateToken {
  symbol: string;
  mintAddress: string;
  liquidityUsd: number;
  volume24hUsd: number;
  holderCount: number;
  poolAddress: string;
  poolAgeHours: number;
  evidence: {
    liquidityUsd: Evidence;
    volume24hUsd: Evidence;
    poolAgeHours: Evidence;
    holderCount: Evidence;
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
  maxCandidates?: number;
}

const poolFilters = {
  networks: NETWORK,
  include: "base_token,quote_token",
  page: "1",
  sort: "h24_volume_usd_desc",
  reserve_in_usd_min: String(MIN_RESERVE_USD),
  reserve_in_usd_max: String(MAX_RESERVE_USD),
  h24_volume_usd_min: String(MIN_VOLUME_USD),
  pool_created_hour_min: String(MIN_POOL_AGE_HOURS),
};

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
): Map<string, { address: string | undefined; symbol: string | undefined }> {
  return new Map(
    (entries ?? [])
      .filter((entry) => entry.type === "token")
      .map((entry) => [entry.id, {
        address: entry.attributes.address,
        symbol: entry.attributes.symbol,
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

export async function findCandidates(
  client: CoinGeckoClient,
  options: CandidateOptions = {},
): Promise<CandidateListing> {
  const now = options.now ?? Date.now();
  const maxCandidates = Math.min(
    MAX_TOKEN_INFO_REQUESTS,
    Math.max(0, Math.floor(options.maxCandidates ?? MAX_TOKEN_INFO_REQUESTS)),
  );
  const poolsEndpoint = "/onchain/pools/megafilter";
  const poolResponse = await client.get(poolsEndpoint, poolFilters);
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
    poolAddress: string;
    liquidityUsd: number;
    volume24hUsd: number;
    poolAgeHours: number;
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
    const ageHours = (now - Date.parse(pool.attributes.pool_created_at)) / 3_600_000;
    const liquidityUsd = Number(pool.attributes.reserve_in_usd);
    const volume24hUsd = Number(pool.attributes.volume_usd.h24);
    if (
      ageHours <= MIN_POOL_AGE_HOURS ||
      liquidityUsd < MIN_RESERVE_USD ||
      liquidityUsd > MAX_RESERVE_USD ||
      volume24hUsd <= MIN_VOLUME_USD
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
      poolAddress: pool.attributes.address,
      liquidityUsd,
      volume24hUsd,
      poolAgeHours: ageHours,
      poolPointer: `/data/${index}`,
      poolRaw: pool.attributes,
    });
  }

  const candidates: CandidateToken[] = [];
  for (const candidate of [...tokenCandidates.values()].slice(0, maxCandidates)) {
    const endpoint = `/onchain/networks/${NETWORK}/tokens/${encodeURIComponent(candidate.mintAddress)}/info`;
    const tokenInfo = await client.get(endpoint);
    if (!tokenInfo.ok) {
      notices.add("Candidates without a successful token-info response were omitted.");
      continue;
    }
    const parsed = tokenInfoSchema.safeParse(tokenInfo.body);
    if (!parsed.success || parsed.data.data.attributes.address !== candidate.mintAddress) {
      notices.add("Candidates missing matching holder-count data were omitted.");
      continue;
    }

    const attributes = parsed.data.data.attributes;
    const poolFetchedAt = poolResponse.headers.date ?? new Date(now).toISOString();
    const infoFetchedAt = tokenInfo.headers.date ?? new Date(now).toISOString();
    const params = poolFilters;
    candidates.push({
      symbol: attributes.symbol,
      mintAddress: candidate.mintAddress,
      liquidityUsd: candidate.liquidityUsd,
      volume24hUsd: candidate.volume24hUsd,
      holderCount: attributes.holders.count,
      poolAddress: candidate.poolAddress,
      poolAgeHours: candidate.poolAgeHours,
      evidence: {
        liquidityUsd: makeEvidence(
          poolsEndpoint,
          params,
          poolFetchedAt,
          candidate.poolRaw.reserve_in_usd,
          `${candidate.poolPointer}/attributes/reserve_in_usd`,
        ),
        volume24hUsd: makeEvidence(
          poolsEndpoint,
          params,
          poolFetchedAt,
          candidate.poolRaw.volume_usd,
          `${candidate.poolPointer}/attributes/volume_usd/h24`,
        ),
        poolAgeHours: makeEvidence(
          poolsEndpoint,
          params,
          poolFetchedAt,
          candidate.poolRaw.pool_created_at,
          `${candidate.poolPointer}/attributes/pool_created_at`,
        ),
        holderCount: makeEvidence(
          endpoint,
          {},
          infoFetchedAt,
          attributes.holders.count,
          "/data/attributes/holders/count",
        ),
      },
    });
  }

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

export const candidateQuery = poolFilters;
