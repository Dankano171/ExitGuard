import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadDotEnvVariables } from "../src/config/env.js";
import { CoinGeckoClient, configFromEnv, type CoinGeckoResult } from "../src/coingecko/client.js";
import {
  normalizeHoldersChart,
  normalizePoolDetails,
  normalizeTokenPrice,
  normalizeTopHolders,
} from "../src/data/normalizers.js";
import type { StoredTokenSnapshot } from "../src/data/types.js";
import { evaluateRisk, type RiskReport } from "../src/risk/engine.js";
import { renderCheckOutput } from "../src/risk/format.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import type { Evidenced } from "../src/evidence/evidence.js";
import { SnapshotStore, validateSolanaAddress } from "../src/store/snapshot-store.js";

const NETWORK = "solana";
const HOLDER_LIMIT = "40";
const POLICY_FILE = fileURLToPath(new URL("../config/policy.json", import.meta.url));
const CHECK_ENV_NAMES = [
  "COINGECKO_BASE_URL",
  "COINGECKO_API_KEY",
  "COINGECKO_KEY_HEADER",
  "COINGECKO_MAX_REQUESTS",
] as const;

async function request(
  client: CoinGeckoClient,
  endpoint: string,
  paramsWithoutKey: Record<string, string>,
): Promise<{ result: CoinGeckoResult; fetchedAt: string }> {
  const result = await client.get(endpoint, paramsWithoutKey);
  if (!result.ok) {
    throw new Error(`CoinGecko request failed for ${endpoint}`);
  }
  return { result, fetchedAt: new Date().toISOString() };
}

export interface LiveCheckResult {
  report: RiskReport;
  requestsUsed: Evidenced<number>;
}

export async function checkToken(tokenAddress: string): Promise<LiveCheckResult> {
  validateSolanaAddress(tokenAddress);

  const policy = parseRiskPolicy(JSON.parse(await readFile(POLICY_FILE, "utf8")) as unknown);
  const baseConfig = configFromEnv();
  const client = new CoinGeckoClient({
    ...baseConfig,
    maxRequests: Math.min(baseConfig.maxRequests, 5),
    maxRetries: 0,
    cacheTtlMs: 60_000,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });

  const topHoldersEndpoint = `/onchain/networks/${NETWORK}/tokens/${encodeURIComponent(tokenAddress)}/top_holders`;
  const chartEndpoint = `/onchain/networks/${NETWORK}/tokens/${encodeURIComponent(tokenAddress)}/holders_chart`;
  const poolsEndpoint = `/onchain/networks/${NETWORK}/tokens/${encodeURIComponent(tokenAddress)}/pools`;
  const priceEndpoint = `/onchain/simple/networks/${NETWORK}/token_price/${encodeURIComponent(tokenAddress)}`;

  const holderParams = { holders: HOLDER_LIMIT };
  const topHolders = await request(client, topHoldersEndpoint, holderParams);
  const concentration = normalizeTopHolders(
    topHolders.result.body,
    {
      endpoint: topHoldersEndpoint,
      paramsWithoutKey: holderParams,
      fetchedAt: topHolders.fetchedAt,
    },
    policy.excludedLabelTerms,
  );

  const chart = await request(client, chartEndpoint, { days: "7" });
  const holderSnapshots = normalizeHoldersChart(chart.result.body, {
    endpoint: chartEndpoint,
    paramsWithoutKey: { days: "7" },
    fetchedAt: chart.fetchedAt,
  });

  const pools = await request(client, poolsEndpoint, { page: "1" });
  const poolsBody = pools.result.body;
  if (
    typeof poolsBody !== "object" || poolsBody === null || !("data" in poolsBody) ||
    !Array.isArray(poolsBody.data)
  ) {
    throw new Error("CoinGecko top-pools response did not contain a data array");
  }
  const firstPool = poolsBody.data[0];
  if (
    typeof firstPool !== "object" || firstPool === null || !("attributes" in firstPool) ||
    typeof firstPool.attributes !== "object" || firstPool.attributes === null ||
    !("address" in firstPool.attributes) || typeof firstPool.attributes.address !== "string"
  ) {
    throw new Error("CoinGecko top-pools response did not contain a pool address");
  }
  const poolAddress = firstPool.attributes.address;

  const poolEndpoint = `/onchain/networks/${NETWORK}/pools/${encodeURIComponent(poolAddress)}`;
  const poolParams = { include_composition: "true" };
  const pool = await request(client, poolEndpoint, poolParams);
  const liquidity = normalizePoolDetails(pool.result.body, {
    endpoint: poolEndpoint,
    paramsWithoutKey: poolParams,
    fetchedAt: pool.fetchedAt,
  });

  const price = await request(client, priceEndpoint, {});
  const priceSnapshot = normalizeTokenPrice(price.result.body, tokenAddress, {
    endpoint: priceEndpoint,
    paramsWithoutKey: {},
    fetchedAt: price.fetchedAt,
  });

  const store = new SnapshotStore();
  const stored: StoredTokenSnapshot = {
    tokenAddress,
    recordedAt: new Date().toISOString(),
    concentration,
    liquidity,
    price: priceSnapshot,
  };
  await store.append(tokenAddress, stored);
  const history = await store.read(tokenAddress);
  const comparableConcentrations = history
    .map((entry) => entry.concentration)
    .filter((snapshot) =>
      snapshot.top10Pct.evidence.some(
        (item) => item.paramsWithoutKey.holders === HOLDER_LIMIT,
      ),
    );
  const comparableLiquidities = history
    .map((entry) => entry.liquidity)
    .filter((snapshot) => snapshot.poolAddress.value === poolAddress);
  const report = evaluateRisk({
    tokenAddress,
    holderSnapshots,
    concentrationSnapshots: comparableConcentrations,
    liquiditySnapshots: comparableLiquidities,
    priceSnapshot,
  }, policy);

  const requestCountEvidence = {
    endpoint: "internal:CoinGeckoClient",
    paramsWithoutKey: {},
    fetchedAt: new Date().toISOString(),
    rawValue: client.requestsMade,
    jsonPointer: "/requestsMade",
  };
  return {
    report,
    requestsUsed: { value: client.requestsMade, evidence: [requestCountEvidence] },
  };
}

async function main(): Promise<void> {
  const tokenAddress = process.argv[2];
  if (!tokenAddress) throw new Error("Usage: npm run check -- <tokenAddress>");
  const result = await checkToken(tokenAddress);
  const output = {
    attribution: "Data provided by CoinGecko / GeckoTerminal.",
    ...result,
  };
  const jsonOutput = process.argv.includes("--json");
  if (jsonOutput) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    console.log(renderCheckOutput(result.report, result.requestsUsed));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  loadDotEnvVariables(CHECK_ENV_NAMES).then(main).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "CoinGecko check failed";
    console.error(message);
    process.exitCode = 1;
  });
}
