import "dotenv/config";

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CoinGeckoClient, configFromEnv } from "../src/coingecko/client.js";
import { findCandidates, parseCandidatesConfig } from "../src/candidates/candidates.js";
import {
  buildTrackedUniverse,
  candidateCacheIsFresh,
  parseCandidateScreenCache,
  parseTrackedUniverse,
  type CandidateScreenCache,
  type TrackedUniverse,
} from "../src/candidates/universe.js";
import {
  fairPerMintRequestBudget,
  formatPollOnceLine,
  runPollOnce,
} from "../src/poller/poll-once.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { SnapshotStore, validateSolanaAddress } from "../src/store/snapshot-store.js";
import { PollerStateStore } from "../src/poller/state-store.js";

const POLICY_FILE = fileURLToPath(new URL("../config/policy.json", import.meta.url));
const CANDIDATES_CONFIG_FILE = fileURLToPath(new URL("../config/candidates.json", import.meta.url));
const WATCHLIST_FILE = resolve(process.cwd(), "watchlist.txt");
const RESULTS_FILE = resolve(process.cwd(), ".exitguard", "poll-once-results.json");
const UNIVERSE_FILE = resolve(process.cwd(), ".exitguard", "tracked-universe.json");
const CANDIDATE_CACHE_FILE = resolve(process.cwd(), ".exitguard", "candidate-screening.json");
const DEFAULT_RUN_CAP = 133;
const DEFAULT_MONTHLY_REQUEST_CAP = 20_000;

interface PollSummaryRow {
  mint: string;
  trackingSince: string;
  verdict: string;
  status: "ok" | "partial" | "failed" | "warming_up";
  errorCount: number;
  errorCategories: string[];
  requestsUsed: number;
  holderCoverageHours: number;
  concentrationCoverageHours: number;
  liquidityCoverageHours: number;
  factorSamples: {
    holderTrend: number;
    concentrationDrift: number;
    liquidityDecay: number;
  };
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

async function readJsonIfPresent(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function writeJsonAtomically(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporary, path);
}

async function loadCandidateScreen(
  client: CoinGeckoClient,
  now: number,
): Promise<{ cache: CandidateScreenCache; refreshed: boolean }> {
  const stored = await readJsonIfPresent(CANDIDATE_CACHE_FILE);
  if (stored !== null) {
    const cache = parseCandidateScreenCache(stored);
    if (candidateCacheIsFresh(cache, now)) return { cache, refreshed: false };
  }
  const config = parseCandidatesConfig(
    JSON.parse(await readFile(CANDIDATES_CONFIG_FILE, "utf8")) as unknown,
  );
  const result = await findCandidates(client, { config, now });
  const cache = parseCandidateScreenCache({
    generatedAt: new Date(now).toISOString(),
    candidates: result.candidates,
  });
  await writeJsonAtomically(CANDIDATE_CACHE_FILE, cache);
  return { cache, refreshed: true };
}

async function readTrackedUniverse(): Promise<TrackedUniverse | null> {
  const value = await readJsonIfPresent(UNIVERSE_FILE);
  return value === null ? null : parseTrackedUniverse(value);
}

async function inferTrackingStart(
  mint: string,
  snapshotStore: SnapshotStore,
  now: number,
): Promise<string> {
  const [holders, concentration, liquidity] = await Promise.all([
    snapshotStore.readHolderHistory(mint),
    snapshotStore.readConcentration(mint),
    snapshotStore.readLiquidity(mint),
  ]);
  const fetchedAt = [
    ...holders.flatMap((snapshot) => snapshot.ts.evidence.map((item) => item.fetchedAt)),
    ...concentration.flatMap((snapshot) => snapshot.ts.evidence.map((item) => item.fetchedAt)),
    ...liquidity.flatMap((snapshot) => snapshot.ts.evidence.map((item) => item.fetchedAt)),
  ].filter((timestamp) => Number.isFinite(Date.parse(timestamp)))
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  return fetchedAt[0] ?? new Date(now).toISOString();
}

function sampleCount<T extends { ts: { value: string } }>(
  snapshots: T[],
  now: number,
  trackingSince: string,
): number {
  const start = Date.parse(trackingSince);
  return snapshots.filter((snapshot) => {
    const timestamp = Date.parse(snapshot.ts.value);
    return timestamp >= start && timestamp <= now;
  }).length;
}

async function main(): Promise<void> {
  const now = Date.now();
  const watchlist = await loadWatchlist();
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
  const previousUniverse = await readTrackedUniverse();
  let runRequests = 0;
  let candidateScreening = true;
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
      const minimumPollReserve = Math.max(
        watchlist.length,
        previousUniverse?.trackedMints.length ?? 0,
      ) * 3;
      if (candidateScreening && runRequests >= Math.max(0, runCap - minimumPollReserve)) {
        throw new Error("Candidate screening reached its reserved request allowance");
      }
      await stateStore.reserveRequest(monthlyRequestCap);
      runRequests += 1;
    },
  });

  let candidateScreen: { cache: CandidateScreenCache; refreshed: boolean };
  let candidateScreenFailed = false;
  try {
    candidateScreen = await loadCandidateScreen(client, now);
  } catch {
    candidateScreenFailed = true;
    candidateScreen = {
      cache: { generatedAt: new Date(now).toISOString(), candidates: [] },
      refreshed: false,
    };
    console.error("Candidate screening incomplete [candidate_screen_failed]");
  }
  candidateScreening = false;
  if (candidateScreen.refreshed) {
    console.log(`Megafilter candidate screen refreshed (${candidateScreen.cache.candidates.length} candidates).`);
  } else {
    console.log("Using megafilter candidate screen refreshed within the last 24 hours.");
  }
  const previousMints = new Set(previousUniverse?.trackedMints.map((item) => item.mintAddress) ?? []);
  const pinnedTrackingSince: Record<string, string> = {};
  await Promise.all(watchlist.filter((mint) => !previousMints.has(mint)).map(async (mint) => {
    pinnedTrackingSince[mint] = await inferTrackingStart(mint, snapshotStore, now);
  }));
  const trackedUniverse = buildTrackedUniverse({
    watchlist,
    candidates: candidateScreen.cache.candidates.map((candidate) => candidate.mintAddress),
    previous: previousUniverse,
    now,
    pinnedTrackingSince,
  });
  await writeJsonAtomically(UNIVERSE_FILE, trackedUniverse);
  const tokenAddresses = trackedUniverse.trackedMints.map((item) => item.mintAddress);

  console.log("Data provided by CoinGecko / GeckoTerminal.");
  const rows: PollSummaryRow[] = [];
  let failedTokens = 0;
  for (const [index, tokenAddress] of tokenAddresses.entries()) {
    const trackedMint = trackedUniverse.trackedMints.find((item) =>
      item.mintAddress === tokenAddress
    )!;
    const requestBudget = fairPerMintRequestBudget(
      runCap - runRequests,
      tokenAddresses.length - index,
    );
    const requestsBeforeMint = runRequests;
    let row: PollSummaryRow;
    try {
      const result = await runPollOnce({
        tokenAddress,
        client,
        snapshotStore,
        stateStore,
        policy,
        trackingSince: trackedMint.trackingSince,
        requestBudget,
      });
      for (const error of result.errors) {
        console.error(
          `${tokenAddress}: [${result.errorCategories.join(",") || "poll_error"}] ${error}`,
        );
      }
      const status = result.errors.length === 0
        ? result.report.verdict === "INSUFFICIENT_DATA" ? "warming_up" : "ok"
        : result.requestsSucceeded > 0 ? "partial" : "failed";
      row = {
        mint: tokenAddress,
        trackingSince: trackedMint.trackingSince,
        verdict: result.report.verdict,
        status,
        errorCount: result.errors.length,
        errorCategories: result.errorCategories,
        requestsUsed: result.requestsUsed,
        holderCoverageHours: result.report.coverage.factors.holderTrend.hours.value,
        concentrationCoverageHours: result.report.coverage.factors.concentrationDrift.hours.value,
        liquidityCoverageHours: result.report.coverage.factors.liquidityDecay.hours.value,
        factorSamples: {
          holderTrend: sampleCount(
            await snapshotStore.readHolderHistory(tokenAddress),
            now,
            trackedMint.trackingSince,
          ),
          concentrationDrift: sampleCount(
            await snapshotStore.readConcentration(tokenAddress),
            now,
            trackedMint.trackingSince,
          ),
          liquidityDecay: sampleCount(
            await snapshotStore.readLiquidity(tokenAddress),
            now,
            trackedMint.trackingSince,
          ),
        },
      };
      console.log(`${formatPollOnceLine(tokenAddress, result.report)} requests=${result.requestsUsed}`);
    } catch {
      row = {
        mint: tokenAddress,
        trackingSince: trackedMint.trackingSince,
        verdict: "UNAVAILABLE",
        status: "failed",
        errorCount: 1,
        errorCategories: ["poll_failed"],
        requestsUsed: runRequests - requestsBeforeMint,
        holderCoverageHours: 0,
        concentrationCoverageHours: 0,
        liquidityCoverageHours: 0,
        factorSamples: {
          holderTrend: 0,
          concentrationDrift: 0,
          liquidityDecay: 0,
        },
      };
      console.error(`${tokenAddress}: [poll_failed] polling did not complete`);
    }
    if (row.status === "partial" || row.status === "failed") failedTokens += 1;
    rows.push(row);
  }
  await writeSummary(rows);
  const finalState = await stateStore.read();
  console.log(
    `Requests used this run: ${runRequests}/${runCap}; ` +
    `cumulative: ${finalState.requestsUsed}; ` +
    `this month: ${finalState.requestsThisMonth ?? 0}/${monthlyRequestCap} requests.`,
  );
  if (failedTokens > 0 || candidateScreenFailed || rows.length < tokenAddresses.length) {
    throw new Error(
      `Polling completed with partial coverage for ${failedTokens} of ${tokenAddresses.length} token(s)`,
    );
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "poll:once failed";
  console.error(message.replace(/https?:\/\/\S+/gi, "[REDACTED_URL]"));
  process.exitCode = 1;
});
