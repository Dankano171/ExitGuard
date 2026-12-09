import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Connection, PublicKey } from "@solana/web3.js";
import { loadDotEnvVariables } from "../src/config/env.js";
import {
  simulatePublicHolderTransaction,
  type PublicHolderSimulationResult,
} from "../src/exec/simulate-live.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { evaluateRisk } from "../src/risk/engine.js";
import { SnapshotStore } from "../src/store/snapshot-store.js";
import type { ConcentrationMember, ConcentrationSnapshot } from "../src/data/types.js";
import type { ExecutionConfig } from "../src/exec/guards.js";

const MAX_HOLDERS_PER_MINT = 8;
const MAX_JUPITER_CALLS = 40;
const MAX_RPC_CALLS = 40;
const CACHE_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const MAX_TRADE_USD_DEFAULT = 5;
const SLIPPAGE_BPS_DEFAULT = 300;

export interface HolderCandidate {
  address: string;
  rank: number;
  amount: string;
  value: string;
}

export interface SimulationAttempt {
  success: boolean;
  reason: string | null;
  clampedAmountRaw: string;
  clampedUsdValue: number;
  unitsConsumed: number | null;
  serializedByteLength: number;
  outUsdValue: number;
  priceImpactPct: string;
  logLines: string[];
}

export interface WatchlistSimulationRecord {
  mint: string;
  timestamp: string;
  simulationVerdict: "PASS" | "FAIL";
  liveSendStatus: "LOCKED";
  riskVerdictInformational: string;
  gateResults: Array<{ name: string; passed: boolean }>;
  clampedAmountRaw: string | null;
  clampedUsdValue: number | null;
  unitsConsumed: number | null;
  serializedByteLength: number | null;
  outUsdValue: number | null;
  priceImpactPct: string | null;
  logLines: string[];
  takerAddress: { first4: string; last4: string };
  attemptsMade: number;
  verdict: "PASS" | "FAIL";
  reason: string | null;
}

export interface WatchlistSimulationDependencies {
  readTokenDecimals: (mint: string) => Promise<number>;
  simulateCandidate: (input: {
    mint: string;
    candidate: HolderCandidate;
    amountRaw: string;
    clampedUsdValue: number;
  }) => Promise<SimulationAttempt>;
}

interface WatchlistSimulationOptions {
  watchlistPath: string;
  cacheDirectory: string;
  snapshotStore: SnapshotStore;
  policy: ReturnType<typeof parseRiskPolicy>;
  config: Pick<ExecutionConfig, "maxTradeUsd">;
  dependencies: WatchlistSimulationDependencies;
  redactSecrets?: string[];
  now?: Date;
}

interface WatchlistSimulationSummary {
  records: WatchlistSimulationRecord[];
  jupiterCalls: number;
  rpcCalls: number;
}

interface DecimalFraction {
  numerator: bigint;
  denominator: bigint;
}

function decimalFraction(value: string): DecimalFraction | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return undefined;
  const fraction = match[2] ?? "";
  return {
    numerator: BigInt(`${match[1]}${fraction}`),
    denominator: 10n ** BigInt(fraction.length),
  };
}

function rawAmountForCandidate(
  candidate: HolderCandidate,
  decimals: number,
  maxTradeUsd: number,
): { raw: string; usdValue: number } | undefined {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 30) return undefined;
  const amount = decimalFraction(candidate.amount);
  const value = decimalFraction(candidate.value);
  const tradeLimit = decimalFraction(String(maxTradeUsd));
  if (
    !amount || !value || !tradeLimit ||
    amount.numerator <= 0n ||
    value.numerator <= 0n ||
    tradeLimit.numerator <= 0n
  ) return undefined;

  const scale = 10n ** BigInt(decimals);
  const heldAmountRaw = amount.numerator * scale / amount.denominator;
  const usdLimitedRaw =
    tradeLimit.numerator * amount.numerator * value.denominator * scale /
    (tradeLimit.denominator * amount.denominator * value.numerator);
  const clampedRaw = heldAmountRaw < usdLimitedRaw ? heldAmountRaw : usdLimitedRaw;
  if (clampedRaw <= 0n) return undefined;

  const usdValue = Number(clampedRaw) / Number(scale) *
    Number(value.numerator) / Number(value.denominator) *
    Number(amount.denominator) / Number(amount.numerator);
  if (!Number.isFinite(usdValue) || usdValue <= 0) return undefined;
  return { raw: clampedRaw.toString(), usdValue: Math.min(maxTradeUsd, usdValue) };
}

function topHolderCandidates(snapshot: ConcentrationSnapshot): HolderCandidate[] {
  const rawRows = snapshot.members?.evidence.find((item) => Array.isArray(item.rawValue))?.rawValue ??
    snapshot.top10Pct.evidence.find((item) => Array.isArray(item.rawValue))?.rawValue;
  if (!Array.isArray(rawRows)) return [];
  const records = rawRows.filter((item): item is Record<string, unknown> =>
    typeof item === "object" && item !== null && !Array.isArray(item)
  );
  const byAddress = new Map<string, Record<string, unknown>>();
  for (const row of records) {
    if (typeof row.address === "string") byAddress.set(row.address, row);
  }
  const excluded = new Set(snapshot.excludedLabels.value.map((label) => label.toLocaleLowerCase()));
  const members: ConcentrationMember[] = snapshot.members?.value ??
    records.flatMap((row) => {
      if (
        typeof row.address !== "string" ||
        typeof row.rank !== "number" ||
        !Number.isInteger(row.rank) ||
        typeof row.percentage !== "string"
      ) return [];
      if (typeof row.label === "string" && excluded.has(row.label.toLocaleLowerCase())) return [];
      const percentage = Number(row.percentage);
      return Number.isFinite(percentage)
        ? [{ address: row.address, rank: row.rank, percentage }]
        : [];
    });

  return [...members]
    .sort((left, right) => left.rank - right.rank)
    .slice(0, MAX_HOLDERS_PER_MINT)
    .flatMap((member) => {
      const row = byAddress.get(member.address);
      if (
        !row ||
        typeof row.amount !== "string" ||
        typeof row.value !== "string" ||
        !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(member.address)
      ) return [];
      try {
        new PublicKey(member.address);
      } catch {
        return [];
      }
      return [{
        address: member.address,
        rank: member.rank,
        amount: row.amount,
        value: row.value,
      }];
    });
}

function shortAddress(address: string | null): { first4: string; last4: string } {
  return address
    ? { first4: address.slice(0, 4), last4: address.slice(-4) }
    : { first4: "", last4: "" };
}

function redactLogLines(lines: string[], wallet: string, secrets: string[]): string[] {
  return lines.slice(0, 5).map((line) => {
    let sanitized = line.replaceAll(wallet, "[redacted]");
    for (const secret of secrets) {
      if (secret) sanitized = sanitized.replaceAll(secret, "[redacted]");
    }
    return sanitized
      .replace(/https?:\/\/\S+/gi, "[redacted URL]")
      .replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, "[redacted]");
  });
}

function safeFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message.toLocaleLowerCase() : "";
  if (message.includes("no route") || message.includes("errorcode")) return "no route";
  if (message.includes("timeout") || message.includes("timed out")) return "simulation timed out";
  if (message.includes("budget")) return "simulation call budget reached";
  if (message.includes("rpc")) return "RPC simulation failed";
  if (message.includes("build") || message.includes("transaction")) return "transaction build failed";
  return "No simulatable holder found";
}

function readCachedRecord(value: unknown, mint: string): WatchlistSimulationRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Partial<WatchlistSimulationRecord>;
  if (
    record.mint !== mint ||
    typeof record.timestamp !== "string" ||
    !Number.isFinite(Date.parse(record.timestamp)) ||
    (record.verdict !== "PASS" && record.verdict !== "FAIL") ||
    (record.simulationVerdict !== "PASS" && record.simulationVerdict !== "FAIL") ||
    typeof record.riskVerdictInformational !== "string" ||
    typeof record.attemptsMade !== "number" ||
    !Number.isInteger(record.attemptsMade) ||
    record.attemptsMade < 0
  ) return undefined;
  return record as WatchlistSimulationRecord;
}

function cachePath(directory: string, mint: string): string {
  return join(directory, `${Buffer.from(mint, "utf8").toString("base64url")}.json`);
}

async function writeCachedRecord(path: string, record: WatchlistSimulationRecord): Promise<void> {
  const serialized = `${JSON.stringify(record, null, 2)}\n`;
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
  await rename(temporaryPath, path);
}

export async function runWatchlistSimulations(
  options: WatchlistSimulationOptions,
): Promise<WatchlistSimulationSummary> {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString();
  const watchlist = [...new Set((await readFile(options.watchlistPath, "utf8"))
    .split(/\r?\n/)
    .map((mint) => mint.trim())
    .filter(Boolean))];
  await mkdir(options.cacheDirectory, { recursive: true, mode: 0o700 });
  const counters = { jupiterCalls: 0, rpcCalls: 0 };
  const records: WatchlistSimulationRecord[] = [];

  for (const mint of watchlist) {
    const [holderSnapshots, concentrationSnapshots, liquiditySnapshots] = await Promise.all([
      options.snapshotStore.readHolderHistory(mint),
      options.snapshotStore.readConcentration(mint),
      options.snapshotStore.readLiquidity(mint),
    ]);
    const riskVerdict = evaluateRisk({
      tokenAddress: mint,
      holderSnapshots,
      concentrationSnapshots,
      liquiditySnapshots,
    }, options.policy, timestamp).verdict;
    const path = cachePath(options.cacheDirectory, mint);
    try {
      const cached = readCachedRecord(
        JSON.parse(await readFile(path, "utf8")) as unknown,
        mint,
      );
      if (
        cached &&
        cached.riskVerdictInformational === riskVerdict &&
        Date.parse(timestamp) - Date.parse(cached.timestamp) >= 0 &&
        Date.parse(timestamp) - Date.parse(cached.timestamp) < CACHE_MAX_AGE_MS
      ) {
        records.push(cached);
        continue;
      }
    } catch (error) {
      if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")) {
        const cached = await readFile(path, "utf8").catch(() => "");
        if (cached) {
          try {
            JSON.parse(cached);
          } catch {
            // Invalid cache entries are replaced by a fresh result.
          }
        }
      }
    }

    const latestConcentration = [...concentrationSnapshots]
      .sort((left, right) => Date.parse(left.ts.value) - Date.parse(right.ts.value))
      .at(-1);
    const candidates = latestConcentration ? topHolderCandidates(latestConcentration) : [];
    let decimals: number | undefined;
    let lastCandidate: HolderCandidate | undefined;
    let lastAmount: { raw: string; usdValue: number } | undefined;
    let lastAttempt: SimulationAttempt | undefined;
    let attemptsMade = 0;
    let reason: string | null = null;
    let gateResults: WatchlistSimulationRecord["gateResults"] = [];

    if (candidates.length > 0) {
      if (counters.rpcCalls >= MAX_RPC_CALLS) {
        reason = "simulation call budget reached";
      } else {
        counters.rpcCalls += 1;
        try {
          decimals = await options.dependencies.readTokenDecimals(mint);
        } catch {
          reason = "RPC token decimals lookup failed";
        }
      }
    } else {
      reason = "No simulatable holder found";
    }

    if (decimals !== undefined && reason === null) {
      for (const candidate of candidates) {
        const amount = rawAmountForCandidate(candidate, decimals, options.config.maxTradeUsd);
        if (!amount) continue;
        if (
          counters.jupiterCalls + 2 > MAX_JUPITER_CALLS ||
          counters.rpcCalls + 1 > MAX_RPC_CALLS
        ) {
          reason = "simulation call budget reached";
          break;
        }
        counters.jupiterCalls += 2;
        counters.rpcCalls += 1;
        lastCandidate = candidate;
        lastAmount = amount;
        attemptsMade += 1;
        try {
          const attempt = await options.dependencies.simulateCandidate({
            mint,
            candidate,
            amountRaw: amount.raw,
            clampedUsdValue: amount.usdValue,
          });
          lastAttempt = {
            ...attempt,
            logLines: redactLogLines(attempt.logLines, candidate.address, options.redactSecrets ?? []),
          };
          gateResults = [
            { name: "Jupiter quote and build completed", passed: true },
            { name: "Solana RPC simulation succeeded with unitsConsumed", passed: attempt.success },
          ];
          if (attempt.success) {
            reason = null;
            break;
          }
          reason = attempt.reason ?? "No simulatable holder found";
        } catch (error) {
          lastAttempt = undefined;
          reason = safeFailureReason(error);
          gateResults = [{ name: "Public holder simulation completed", passed: false }];
        }
      }
    }

    const passed = lastAttempt?.success === true;
    const finalReason = passed ? null : reason ?? "No simulatable holder found";
    const record: WatchlistSimulationRecord = {
      mint,
      timestamp,
      simulationVerdict: passed ? "PASS" : "FAIL",
      liveSendStatus: "LOCKED",
      riskVerdictInformational: riskVerdict,
      gateResults,
      clampedAmountRaw: lastAmount?.raw ?? null,
      clampedUsdValue: lastAmount?.usdValue ?? null,
      unitsConsumed: lastAttempt?.unitsConsumed ?? null,
      serializedByteLength: lastAttempt?.serializedByteLength ?? null,
      outUsdValue: lastAttempt?.outUsdValue ?? null,
      priceImpactPct: lastAttempt?.priceImpactPct ?? null,
      logLines: lastAttempt?.logLines ?? [],
      takerAddress: shortAddress(lastCandidate?.address ?? null),
      attemptsMade,
      verdict: passed ? "PASS" : "FAIL",
      reason: finalReason,
    };
    await writeCachedRecord(path, record);
    records.push(record);
  }

  return { records, ...counters };
}

async function main(): Promise<void> {
  await loadDotEnvVariables([
    "JUPITER_API_KEY",
    "SOLANA_RPC_URL",
    "EXECUTE_LIVE",
    "MAX_TRADE_USD",
  ]);
  if (process.env.EXECUTE_LIVE !== "false") {
    throw new Error("simulate:watchlist requires EXECUTE_LIVE=false");
  }
  const apiKey = process.env.JUPITER_API_KEY?.trim();
  const rpcUrl = process.env.SOLANA_RPC_URL?.trim();
  if (!apiKey || !rpcUrl) {
    throw new Error("simulate:watchlist requires JUPITER_API_KEY and SOLANA_RPC_URL");
  }
  const maxTradeUsd = Number(process.env.MAX_TRADE_USD ?? MAX_TRADE_USD_DEFAULT);
  if (!Number.isFinite(maxTradeUsd) || maxTradeUsd <= 0) {
    throw new Error("MAX_TRADE_USD must be a finite positive number");
  }
  const connection = new Connection(rpcUrl, "confirmed");
  const snapshotStore = new SnapshotStore();
  const policy = parseRiskPolicy(JSON.parse(
    await readFile(resolve(process.cwd(), "config", "policy.json"), "utf8"),
  ) as unknown);
  const fetchWithBudget: typeof fetch = async (input, init) => {
    if (jupiterCalls >= MAX_JUPITER_CALLS) throw new Error("Jupiter request budget reached");
    jupiterCalls += 1;
    return fetch(input, init);
  };
  let jupiterCalls = 0;
  let rpcCalls = 0;
  const result = await runWatchlistSimulations({
    watchlistPath: resolve(process.cwd(), "watchlist.txt"),
    cacheDirectory: resolve(process.cwd(), ".exitguard", "simulations"),
    snapshotStore,
    policy,
    config: { maxTradeUsd },
    redactSecrets: [apiKey],
    dependencies: {
      readTokenDecimals: async (mint) => {
        if (rpcCalls >= MAX_RPC_CALLS) throw new Error("RPC request budget reached");
        rpcCalls += 1;
        return (await connection.getTokenSupply(new PublicKey(mint))).value.decimals;
      },
      simulateCandidate: async ({ mint, candidate, amountRaw }) => {
        const response = await simulatePublicHolderTransaction({
          mint,
          taker: candidate.address,
          amountRaw,
          slippageBps: SLIPPAGE_BPS_DEFAULT,
          config: { jupiterApiKey: apiKey, maxComputeUnitPriceMicroLamports: 0 },
          connection,
          fetchImpl: fetchWithBudget,
          dependencies: {
            simulate: async (transaction, rpcConnection) => {
              if (rpcCalls >= MAX_RPC_CALLS) throw new Error("RPC request budget reached");
              rpcCalls += 1;
              const simulation = await rpcConnection.simulateTransaction(transaction, {
                sigVerify: false,
                replaceRecentBlockhash: true,
              });
              return {
                ok: simulation.value.err === null,
                error: simulation.value.err,
                unitsConsumed: simulation.value.unitsConsumed ?? null,
                logs: simulation.value.logs ?? [],
              };
            },
          },
        });
        return attemptFromResponse(response, amountRaw);
      },
    },
  });
  const totalRpcCalls = Math.max(result.rpcCalls, rpcCalls);
  console.log(
    `Watchlist simulations: ${result.records.length} mints; ` +
    `${jupiterCalls}/${MAX_JUPITER_CALLS} Jupiter calls; ${totalRpcCalls}/${MAX_RPC_CALLS} RPC calls.`,
  );
  for (const record of result.records) {
    console.log(`${record.mint}: ${record.verdict}${record.reason ? ` (${record.reason})` : ""}`);
  }
}

function attemptFromResponse(
  response: PublicHolderSimulationResult,
  amountRaw: string,
): SimulationAttempt {
  const unitsConsumed = response.simulation.unitsConsumed;
  const success = response.simulation.error === null &&
    typeof unitsConsumed === "number" &&
    Number.isFinite(unitsConsumed) &&
    unitsConsumed > 0;
  const outUsdValue = response.quote.tradeSizeUsd;
  return {
    success,
    reason: success
      ? null
      : response.simulation.error === null
        ? "RPC simulation returned invalid unitsConsumed"
        : "RPC simulation returned an error",
    clampedAmountRaw: amountRaw,
    clampedUsdValue: response.quote.tradeSizeUsd,
    unitsConsumed,
    serializedByteLength: response.built.transaction.serialize().byteLength,
    outUsdValue,
    priceImpactPct: response.built.priceImpactPct,
    logLines: response.simulation.logs ?? [],
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  main().catch(() => {
    console.error("Watchlist simulation failed; poll and export remain independent.");
    process.exitCode = 1;
  });
}
