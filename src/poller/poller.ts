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
import {
  CreditCapReached,
  PollerStateStore,
  type TokenPollState,
} from "./state-store.js";
import { dirname, resolve } from "node:path";

export const HOLDER_POLL_INTERVAL_MS = 30 * 60 * 1000;
export const LIQUIDITY_POLL_INTERVAL_MS = 5 * 60 * 1000;
const NETWORK = "solana";
const HOLDER_LIMIT = "40";

interface PollerResult {
  tokenAddress: string;
  report: RiskReport;
  requestsUsed: number;
  creditCap: number;
}

interface CycleOptions {
  tokenAddress: string;
  client: CoinGeckoClient;
  snapshotStore: SnapshotStore;
  stateStore: PollerStateStore;
  policy: RiskPolicy;
  creditCap: number;
  now?: number;
  holderPollIntervalMs?: number;
  liquidityPollIntervalMs?: number;
}

function due(previousAt: number | undefined, now: number, interval: number): boolean {
  return previousAt === undefined || now - previousAt >= interval;
}

function poolAddressFromResponse(body: unknown): string {
  if (
    typeof body !== "object" || body === null || !("data" in body) ||
    !Array.isArray(body.data)
  ) {
    throw new Error("CoinGecko top-pools response did not contain a data array");
  }
  const firstPool = body.data[0];
  if (
    typeof firstPool !== "object" || firstPool === null || !("attributes" in firstPool) ||
    typeof firstPool.attributes !== "object" || firstPool.attributes === null ||
    !("address" in firstPool.attributes) || typeof firstPool.attributes.address !== "string"
  ) {
    throw new Error("CoinGecko top-pools response did not contain a pool address");
  }
  return firstPool.attributes.address;
}

async function getSuccessful(
  client: CoinGeckoClient,
  path: string,
  params: Record<string, string>,
) {
  const response = await client.get(path, params);
  if (!response.ok) {
    throw new Error(`CoinGecko request failed for ${path} (HTTP ${response.status})`);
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

export async function runPollCycle(options: CycleOptions): Promise<PollerResult> {
  const {
    tokenAddress,
    client,
    snapshotStore,
    stateStore,
    policy,
    creditCap,
  } = options;
  validateSolanaAddress(tokenAddress);
  const now = options.now ?? Date.now();
  const holderInterval = options.holderPollIntervalMs ?? HOLDER_POLL_INTERVAL_MS;
  const liquidityInterval = options.liquidityPollIntervalMs ?? LIQUIDITY_POLL_INTERVAL_MS;
  const persisted = await stateStore.read();
  let tokenState: TokenPollState = persisted.tokens[tokenAddress] ?? {};
  const holderEndpoint = `/onchain/networks/${NETWORK}/tokens/${encodeURIComponent(tokenAddress)}`;
  let holderSnapshots = await snapshotStore.readHolderHistory(tokenAddress);

  if (due(tokenState.holderChartAt, now, holderInterval)) {
    const endpoint = `${holderEndpoint}/holders_chart`;
    const params = { days: "7" };
    const response = await getSuccessful(client, endpoint, params);
    const backfill = normalizeHoldersChart(response.body, {
      endpoint,
      paramsWithoutKey: params,
      fetchedAt: response.fetchedAt,
    });
    const storedTimestamps = new Set(holderSnapshots.map((item) => item.ts.value));
    const missing = backfill.filter((snapshot) => !storedTimestamps.has(snapshot.ts.value));
    if (missing.length > 0) await snapshotStore.appendHolderHistory(tokenAddress, missing);
    holderSnapshots = uniqueHolderSnapshots([...holderSnapshots, ...backfill]);
    await stateStore.updateToken(tokenAddress, { holderChartAt: now });
    tokenState = { ...tokenState, holderChartAt: now };
  }

  if (due(tokenState.topHoldersAt, now, holderInterval)) {
    const endpoint = `${holderEndpoint}/top_holders`;
    const params = { holders: HOLDER_LIMIT };
    const response = await getSuccessful(client, endpoint, params);
    const concentration = normalizeTopHolders(
      response.body,
      { endpoint, paramsWithoutKey: params, fetchedAt: response.fetchedAt },
      policy.excludedLabelTerms,
    );
    await snapshotStore.appendConcentration(tokenAddress, concentration);
    await stateStore.updateToken(tokenAddress, { topHoldersAt: now });
    tokenState = { ...tokenState, topHoldersAt: now };
  }

  if (due(tokenState.poolDetailsAt, now, liquidityInterval)) {
    let poolAddress = tokenState.poolAddress;
    if (!poolAddress) {
      const endpoint = `${holderEndpoint}/pools`;
      const response = await getSuccessful(client, endpoint, { page: "1" });
      poolAddress = poolAddressFromResponse(response.body);
      await stateStore.updateToken(tokenAddress, { poolAddress });
      tokenState = { ...tokenState, poolAddress };
    }
    const endpoint = `/onchain/networks/${NETWORK}/pools/${encodeURIComponent(poolAddress)}`;
    const params = { include_composition: "true" };
    const response = await getSuccessful(client, endpoint, params);
    const liquidity = normalizePoolDetails(
      response.body,
      { endpoint, paramsWithoutKey: params, fetchedAt: response.fetchedAt },
    );
    await snapshotStore.appendLiquidity(tokenAddress, liquidity);
    await stateStore.updateToken(tokenAddress, { poolDetailsAt: now });
  }

  const [storedHolders, concentrations, liquidities] = await Promise.all([
    snapshotStore.readHolderHistory(tokenAddress),
    snapshotStore.readConcentration(tokenAddress),
    snapshotStore.readLiquidity(tokenAddress),
  ]);
  const report = evaluateRisk({
    tokenAddress,
    holderSnapshots: uniqueHolderSnapshots(storedHolders),
    concentrationSnapshots: concentrations,
    liquiditySnapshots: liquidities,
  }, policy, new Date(now).toISOString());
  const incidentLedger = new IncidentLedger(resolve(dirname(stateStore.filePath), "incidents.json"));
  await incidentLedger.recordEvaluation({
    tokenMint: tokenAddress,
    report,
    policy,
    holderSnapshots: storedHolders,
    concentrationSnapshots: concentrations,
    liquiditySnapshots: liquidities,
  });
  const finalState = await stateStore.read();
  return {
    tokenAddress,
    report,
    requestsUsed: finalState.requestsUsed,
    creditCap,
  };
}

export { CreditCapReached };
