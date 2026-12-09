import { mkdir, writeFile } from "node:fs/promises";
import { Connection } from "@solana/web3.js";
import { loadDotEnvVariables } from "../src/config/env.js";
import { renderEvidenceTrace } from "../src/evidence/evidence.js";
import { sanitizeDebugStack } from "../src/exec/debug.js";
import { executionConfigFromEnv } from "../src/exec/guards.js";
import {
  createLiveSimulationRecord,
  simulateLiveExit,
} from "../src/exec/simulate-live.js";
import { renderCompactReport } from "../src/risk/format.js";
import { checkToken } from "./check.js";

const SIMULATION_ENV_NAMES = [
  "COINGECKO_BASE_URL",
  "COINGECKO_API_KEY",
  "COINGECKO_KEY_HEADER",
  "COINGECKO_MAX_REQUESTS",
  "JUPITER_API_KEY",
  "SOLANA_RPC_URL",
  "AGENT_WALLET_PUBKEY",
  "EXECUTE_LIVE",
  "MAX_TRADE_USD",
  "MAX_IMPACT_PCT",
  "MAX_SLIPPAGE_BPS",
  "MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS",
  "EXIT_COOLDOWN_HOURS",
  "MAX_TRADES_PER_DAY",
  "STOP_FILE",
] as const;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const mintArgs = args.filter((arg) => arg !== "--debug");
  if (mintArgs.length !== 1) {
    throw new Error("Usage: npm run simulate-live -- <mint> [--debug]");
  }
  const mint = mintArgs[0]!;

  await loadDotEnvVariables(SIMULATION_ENV_NAMES);
  const config = executionConfigFromEnv();
  const checked = await checkToken(mint);
  const connection = new Connection(config.rpcUrl, "confirmed");
  const simulationTime = new Date();
  const result = await simulateLiveExit({
    mint,
    report: checked.report,
    config,
    connection,
    now: simulationTime,
  });
  const record = createLiveSimulationRecord(
    mint,
    simulationTime.toISOString(),
    config,
    result,
  );
  await mkdir("docs", { recursive: true });
  await writeFile(
    "docs/live-simulation.json",
    `${JSON.stringify(record, null, 2)}\n`,
    "utf8",
  );

  console.log(renderCompactReport(checked.report));
  console.log("SIMULATION ONLY: this command never loads a wallet secret, signs, or sends.");
  console.log(
    `risk verdict (informational in simulation): ${record.riskVerdictInformational}`,
  );
  console.log(
    "Simulation checks transaction mechanics only. Live send still requires an EXIT verdict.",
  );
  console.log(`Simulation verdict: ${record.simulationVerdict}`);
  console.log(`Live-send status: ${record.liveSendStatus}`);
  console.log(`INFO live execution enabled: ${config.executeLive}`);
  for (const check of result.checks) {
    const status = check.passed ? "PASS" : "FAIL";
    console.log(
      `${status} ${check.name}: ${String(check.actual)} (limit ${String(check.limit)})`,
    );
  }

  if (result.clampedAmountRaw !== undefined && result.clampedUsdValue !== undefined) {
    const priceEvidence = checked.report.priceUsd?.evidence[0];
    console.log(
      `Clamped input amount: ${result.clampedAmountRaw} raw units | ` +
      `USD value: $${result.clampedUsdValue} | ` +
      `${priceEvidence?.endpoint ?? "CoinGecko token price"} ` +
      `@${priceEvidence?.fetchedAt ?? "unknown"} ` +
      `${priceEvidence?.jsonPointer ?? "/priceUsd"} rawValue=${String(checked.report.priceUsd?.value)}`,
    );
  }

  if (result.quote && result.built) {
    const outAmountEvidence = result.built.evidence.find((item) =>
      item.jsonPointer === "/outAmount"
    );
    const impactEvidence = result.built.evidence.find((item) =>
      item.jsonPointer === "/priceImpactPct"
    );
    console.log(
      `Jupiter outAmount: ${result.built.outAmountRaw} | ${outAmountEvidence?.endpoint ?? "/swap/v2/build"}` +
      ` @${outAmountEvidence?.fetchedAt ?? "unknown"}` +
      ` /outAmount rawValue=${result.built.outAmountRaw}`,
    );
    console.log(
      `Jupiter priceImpactPct: ${result.built.priceImpactPct} | ${impactEvidence?.endpoint ?? "/swap/v2/build"}` +
      ` @${impactEvidence?.fetchedAt ?? "unknown"}` +
      ` /priceImpactPct rawValue=${result.built.priceImpactPct}`,
    );
    console.log(`Jupiter router: ${result.quote.router}`);
  }
  if (result.simulation) {
    console.log(
      `Simulated unitsConsumed: ${result.simulation.unitsConsumed === null ? "unavailable" : result.simulation.unitsConsumed}`,
    );
  } else {
    console.log("Simulated unitsConsumed: not available; no transaction was simulated.");
  }
  const swapSizeEvidence = result.evidence.find((item) =>
    item.endpoint === "internal:solana-transaction-size" &&
    item.paramsWithoutKey.kind === "swap"
  );
  if (result.transactionSizeBytes !== undefined && swapSizeEvidence) {
    console.log(
      `Final transaction size: ${result.transactionSizeBytes} bytes | ` +
      `${swapSizeEvidence.endpoint} @${swapSizeEvidence.fetchedAt} ` +
      `${swapSizeEvidence.jsonPointer} rawValue=${String(swapSizeEvidence.rawValue)}`,
    );
  }
  if (result.memoSeparate) {
    console.log("Evidence memo mode: separate memo-only transaction after swap confirmation.");
  }
  if (result.memoTransactionSizeBytes !== undefined) {
    const memoSizeEvidence = result.evidence.find((item) =>
      item.endpoint === "internal:solana-transaction-size" &&
      item.paramsWithoutKey.kind === "memo-only"
    );
    if (memoSizeEvidence) {
      console.log(
        `Memo-only transaction size: ${result.memoTransactionSizeBytes} bytes | ` +
        `${memoSizeEvidence.endpoint} @${memoSizeEvidence.fetchedAt} ` +
        `${memoSizeEvidence.jsonPointer} rawValue=${String(memoSizeEvidence.rawValue)}`,
      );
    }
  }
  console.log(
    `CoinGecko requests used: ${checked.requestsUsed.value} | ` +
    `${checked.requestsUsed.evidence[0]?.endpoint ?? "unknown"} ` +
    `@${checked.requestsUsed.evidence[0]?.fetchedAt ?? "unknown"} ` +
    `/requestsMade rawValue=${checked.requestsUsed.value}`,
  );
  console.log("Evidence trace:");
  console.log(renderEvidenceTrace(result.evidence));
  console.log("Data provided by CoinGecko / GeckoTerminal.");

  if (record.simulationVerdict === "FAIL") process.exitCode = 1;
}

main().catch((error: unknown) => {
  if (process.argv.includes("--debug")) {
    console.error(sanitizeDebugStack(error));
  } else {
    console.error(error instanceof Error ? error.message : "Live simulation failed");
  }
  process.exitCode = 1;
});
