import { z } from "zod";
import { CoinGeckoClient } from "../coingecko/client.js";
import {
  normalizeHoldersChart,
  normalizePoolDetails,
  normalizeTopHolders,
} from "../data/normalizers.js";
import type { HolderSnapshot } from "../data/types.js";
import { evaluateRisk, type RiskReport } from "../risk/engine.js";
import type { RiskPolicy } from "../risk/policy.js";
import { IncidentLedger } from "../incident-ledger.js";
import { SnapshotStore, validateSolanaAddress } from "../store/snapshot-store.js";
import { PollerStateStore } from "./state-store.js";
import { dirname, resolve } from "node:path";

const NETWORK = "solana";
const HOLDER_LIMIT = "40";

const TOP_POOL_PAGE_SIZE = 20;
const MAX_TOP_POOL_PAGES = 10;

const poolListSchema = z.object({
  data: z.array(z.object({
    attributes: z.object({
      address: z.string().min(1),
      reserve_in_usd: z.string().regex(/^(?:\d+\.?\d*|\.\d+)$/),
    }).passthrough(),
  }).passthrough()),
});

export interface PollOnceResult {
  tokenAddress: string;
  report: RiskReport;
  errors: string[];
  requestsUsed: number;
}

export interface PollOnceOptions {
  tokenAddress: string;
  trackingSince?: string;
  client: CoinGeckoClient;
  snapshotStore: SnapshotStore;
  stateStore: PollerStateStore;
  policy: RiskPolicy;
  now?: number;
}

interface RequestSuccess {
  body: unknown;
  fetchedAt: string;
}

async function request(
  client: CoinGeckoClient,
  endpoint: string,
  params: Record<string, string>,
): Promise<RequestSuccess> {
  const response = await client.get(endpoint, params);
  if (!response.ok) {
    throw new Error(`CoinGecko request failed for ${endpoint} (HTTP ${response.status})`);
  }
  return { body: response.body, fetchedAt: new Date().toISOString() };
}

function uniqueHolderSnapshots(snapshots: HolderSnapshot[]): HolderSnapshot[] {
  const byTime = new Map<string, HolderSnapshot>();
  for (const snapshot of snapshots) byTime.set(snapshot.ts.value, snapshot);
  return [...byTime.values()].sort(
    (left, right) => Date.parse(left.ts.value) - Date.parse(right.ts.value),
  );
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : "Unknown CoinGecko request failure";
  return message.replace(/https?:\/\/\S+/gi, "[REDACTED_URL]");
}

export async function runPollOnce(options: PollOnceOptions): Promise<PollOnceResult> {
  const { tokenAddress, client, snapshotStore, stateStore, policy } = options;
  validateSolanaAddress(tokenAddress);
  const now = options.now ?? Date.now();
  const startingRequestCount = client.requestsMade;
  const trackingSince = options.trackingSince === undefined
    ? Number.NEGATIVE_INFINITY
    : Date.parse(options.trackingSince);
  if (!Number.isFinite(trackingSince) && trackingSince !== Number.NEGATIVE_INFINITY) {
    throw new Error("Tracking start time must be a valid timestamp");
  }
  const errors: string[] = [];
  const tokenEndpoint = `/onchain/networks/${NETWORK}/tokens/${encodeURIComponent(tokenAddress)}`;
  const state = await stateStore.read();
  let tokenState = state.tokens[tokenAddress] ?? {};

  const chartEndpoint = `${tokenEndpoint}/holders_chart`;
  let newHolderSnapshots: HolderSnapshot[] | undefined;
  try {
    const params = { days: "7" };
    const response = await request(client, chartEndpoint, params);
    newHolderSnapshots = normalizeHoldersChart(response.body, {
      endpoint: chartEndpoint,
      paramsWithoutKey: params,
      fetchedAt: response.fetchedAt,
    });
  } catch (error) {
    errors.push(`${chartEndpoint}: ${errorText(error)}`);
  }
  if (newHolderSnapshots) {
    const previous = await snapshotStore.readHolderHistory(tokenAddress);
    const storedTimestamps = new Set(previous.map((snapshot) => snapshot.ts.value));
    const missingSnapshots = newHolderSnapshots.filter(
      (snapshot) => !storedTimestamps.has(snapshot.ts.value),
    );
    await snapshotStore.appendHolderHistory(tokenAddress, missingSnapshots);
    await stateStore.updateToken(tokenAddress, { holderChartAt: now });
  }

  const topHoldersEndpoint = `${tokenEndpoint}/top_holders`;
  let newConcentration: ReturnType<typeof normalizeTopHolders> | undefined;
  try {
    const params = { holders: HOLDER_LIMIT };
    const response = await request(client, topHoldersEndpoint, params);
    newConcentration = normalizeTopHolders(
      response.body,
      {
        endpoint: topHoldersEndpoint,
        paramsWithoutKey: params,
        fetchedAt: response.fetchedAt,
      },
      policy.excludedLabelTerms,
    );
  } catch (error) {
    errors.push(`${topHoldersEndpoint}: ${errorText(error)}`);
  }
  if (newConcentration) {
    await snapshotStore.appendConcentration(tokenAddress, newConcentration);
    await stateStore.updateToken(tokenAddress, { topHoldersAt: now });
  }

  const existingLiquidities = await snapshotStore.readLiquidity(tokenAddress);
  let poolAddress = tokenState.poolAddress ?? existingLiquidities.at(-1)?.poolAddress.value;
  if (!poolAddress) {
    const poolsEndpoint = `${tokenEndpoint}/pools`;
    let discoveredPoolAddress: string | undefined;
    try {
      const candidates: Array<{ address: string; reserveUsd: number }> = [];
      let exhausted = false;
      for (let page = 1; page <= MAX_TOP_POOL_PAGES; page += 1) {
        const pools = await request(client, poolsEndpoint, { page: String(page) });
        const result = poolListSchema.parse(pools.body).data;
        candidates.push(...result.map(({ attributes }) => ({
          address: attributes.address,
          reserveUsd: Number(attributes.reserve_in_usd),
        })));
        if (result.length < TOP_POOL_PAGE_SIZE) {
          exhausted = true;
          break;
        }
      }
      if (!exhausted) {
        throw new Error(
          `Top-pool search reached ${MAX_TOP_POOL_PAGES} pages without confirming the final page`,
        );
      }
      discoveredPoolAddress = candidates
        .filter((candidate) => Number.isFinite(candidate.reserveUsd))
        .sort((left, right) =>
          right.reserveUsd - left.reserveUsd || left.address.localeCompare(right.address),
        )[0]?.address;
      if (!discoveredPoolAddress) {
        throw new Error("CoinGecko top-pools response contained no pool with a valid reserve");
      }
    } catch (error) {
      errors.push(`${poolsEndpoint}: ${errorText(error)}`);
    }
    if (discoveredPoolAddress) {
      poolAddress = discoveredPoolAddress;
      await stateStore.updateToken(tokenAddress, { poolAddress });
      tokenState = { ...tokenState, poolAddress };
    }
  }

  if (poolAddress) {
    const poolEndpoint = `/onchain/networks/${NETWORK}/pools/${encodeURIComponent(poolAddress)}`;
    const params = { include_composition: "true" };
    let newLiquidity: ReturnType<typeof normalizePoolDetails> | undefined;
    try {
      const response = await request(client, poolEndpoint, params);
      newLiquidity = normalizePoolDetails(response.body, {
        endpoint: poolEndpoint,
        paramsWithoutKey: params,
        fetchedAt: response.fetchedAt,
      });
      if (newLiquidity.poolAddress.value !== poolAddress) {
        throw new Error("CoinGecko pool details address did not match the pinned pool request");
      }
    } catch (error) {
      errors.push(`${poolEndpoint}: ${errorText(error)}`);
    }
    if (newLiquidity) {
      await snapshotStore.appendLiquidity(tokenAddress, newLiquidity);
      await stateStore.updateToken(tokenAddress, { poolDetailsAt: now });
    }
  }

  const [holders, concentrations, liquidities] = await Promise.all([
    snapshotStore.readHolderHistory(tokenAddress),
    snapshotStore.readConcentration(tokenAddress),
    snapshotStore.readLiquidity(tokenAddress),
  ]);
  const report = evaluateRisk({
    tokenAddress,
    holderSnapshots: uniqueHolderSnapshots(holders).filter((snapshot) =>
      Date.parse(snapshot.ts.value) >= trackingSince &&
      Date.parse(snapshot.ts.value) <= now
    ),
    concentrationSnapshots: concentrations.filter((snapshot) =>
      Date.parse(snapshot.ts.value) >= trackingSince &&
      Date.parse(snapshot.ts.value) <= now
    ),
    liquiditySnapshots: liquidities.filter((snapshot) =>
      Date.parse(snapshot.ts.value) >= trackingSince &&
      Date.parse(snapshot.ts.value) <= now
    ),
  }, policy, new Date(now).toISOString());
  const incidentLedger = new IncidentLedger(resolve(dirname(stateStore.filePath), "incidents.json"));
  await incidentLedger.recordEvaluation({
    tokenMint: tokenAddress,
    report,
    policy,
    holderSnapshots: holders,
    concentrationSnapshots: concentrations,
    liquiditySnapshots: liquidities,
  });
  return {
    tokenAddress,
    report,
    errors,
    requestsUsed: client.requestsMade - startingRequestCount,
  };
}

export function formatPollOnceLine(
  tokenAddress: string,
  report: RiskReport,
): string {
  const coverage = report.coverage.factors;
  return `${tokenAddress} ${report.verdict} ` +
    `coverage_hours holders=${coverage.holderTrend.hours.value.toFixed(1)} ` +
    `concentration=${coverage.concentrationDrift.hours.value.toFixed(1)} ` +
    `liquidity=${coverage.liquidityDecay.hours.value.toFixed(1)}`;
}
