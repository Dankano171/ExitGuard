import "dotenv/config";

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CoinGeckoClient, configFromEnv } from "../src/coingecko/client.js";
import { formatPollOnceLine, runPollOnce } from "../src/poller/poll-once.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { SnapshotStore, validateSolanaAddress } from "../src/store/snapshot-store.js";
import { PollerStateStore } from "../src/poller/state-store.js";

const POLICY_FILE = fileURLToPath(new URL("../config/policy.json", import.meta.url));
const WATCHLIST_FILE = resolve(process.cwd(), "watchlist.txt");
const RESULTS_FILE = resolve(process.cwd(), ".exitguard", "poll-once-results.json");
const DEFAULT_RUN_CAP = 100;
const DEFAULT_MONTHLY_REQUEST_CAP = 20_000;

interface PollSummaryRow {
  mint: string;
  verdict: string;
  holderCoverageHours: number;
  concentrationCoverageHours: number;
  liquidityCoverageHours: number;
}

function positiveInteger(raw: string | undefined, fallback: number, name: string): number {
  const value = Number(raw ?? fallback);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

async function loadWatchlist(): Promise<string[]> {
  let contents: string;
  try {
    contents = await readFile(WATCHLIST_FILE, "utf8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      throw new Error("Configuration error: watchlist.txt is missing");
    }
    throw error;
  }

  const addresses = [...new Set(contents.split(/\r?\n/)
    .map((line) => line.replace(/#.*/, "").trim())
    .filter(Boolean))];
  if (addresses.length === 0) {
    throw new Error("Configuration error: watchlist.txt must contain at least one Solana mint");
  }
  for (const address of addresses) validateSolanaAddress(address);
  return addresses;
}

async function writeSummary(rows: PollSummaryRow[]): Promise<void> {
  await mkdir(dirname(RESULTS_FILE), { recursive: true });
  const temporary = `${RESULTS_FILE}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(rows, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporary, RESULTS_FILE);
}

async function main(): Promise<void> {
  const tokenAddresses = await loadWatchlist();
  const runCap = positiveInteger(process.env.COINGECKO_RUN_REQUEST_CAP, DEFAULT_RUN_CAP, "COINGECKO_RUN_REQUEST_CAP");
  const monthlyRequestCap = positiveInteger(
    process.env.COINGECKO_CREDIT_CAP,
    DEFAULT_MONTHLY_REQUEST_CAP,
    "COINGECKO_CREDIT_CAP",
  );
  const config = configFromEnv();
  const policy = parseRiskPolicy(JSON.parse(await readFile(POLICY_FILE, "utf8")) as unknown);
  const stateStore = new PollerStateStore();
  const snapshotStore = new SnapshotStore();
  let runRequests = 0;
  const client = new CoinGeckoClient({
    ...config,
    maxRequests: runCap,
    maxRetries: 0,
    cacheTtlMs: 60_000,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    onRequest: async () => {
      if (runRequests >= runCap) {
        throw new Error(`Per-run CoinGecko request cap reached (${runCap})`);
      }
      await stateStore.reserveRequest(monthlyRequestCap);
      runRequests += 1;
    },
  });

  console.log("Data provided by CoinGecko / GeckoTerminal.");
  const rows: PollSummaryRow[] = [];
  let failedTokens = 0;
  for (const tokenAddress of tokenAddresses) {
    const result = await runPollOnce({
      tokenAddress,
      client,
      snapshotStore,
      stateStore,
      policy,
    });
    for (const error of result.errors) {
      console.error(`${tokenAddress}: ${error}`);
    }
    if (result.errors.length > 0) failedTokens += 1;
    const row: PollSummaryRow = {
      mint: tokenAddress,
      verdict: result.report.verdict,
      holderCoverageHours: result.report.coverage.factors.holderTrend.hours.value,
      concentrationCoverageHours: result.report.coverage.factors.concentrationDrift.hours.value,
      liquidityCoverageHours: result.report.coverage.factors.liquidityDecay.hours.value,
    };
    rows.push(row);
    console.log(formatPollOnceLine(tokenAddress, result.report));
  }
  await writeSummary(rows);
  const finalState = await stateStore.read();
  console.log(
    `Requests used this run: ${client.requestsMade}/${runCap}; ` +
    `cumulative: ${finalState.requestsUsed}; ` +
    `this month: ${finalState.requestsThisMonth ?? 0}/${monthlyRequestCap} requests.`,
  );
  if (failedTokens > 0) {
    throw new Error(`Polling completed with errors for ${failedTokens} token(s)`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "poll:once failed";
  console.error(message.replace(/https?:\/\/\S+/gi, "[REDACTED_URL]"));
  process.exitCode = 1;
});
