import "dotenv/config";

import { Connection } from "@solana/web3.js";
import { checkToken } from "./check.js";
import { executionConfigFromEnv } from "../src/exec/guards.js";
import { executeExit } from "../src/exec/execute.js";
import {
  finalizeExitTx,
  readMintBalanceRaw,
  simulateTx,
} from "../src/exec/jupiter.js";
import { createLiveSender } from "../src/exec/live-sender.js";
import { prepareExitTransaction } from "../src/exec/transaction-plan.js";
import { renderCompactReport } from "../src/risk/format.js";
import { ExecutionStateStore } from "../src/exec/state-store.js";
import { validateSolanaAddress } from "../src/store/snapshot-store.js";

async function main(): Promise<void> {
  const mint = process.argv[2];
  if (!mint) throw new Error("Usage: npm run guard -- <mint>");
  validateSolanaAddress(mint);

  const { report } = await checkToken(mint);
  console.log(renderCompactReport(report));
  if (report.verdict !== "EXIT") {
    console.log("No exit quote or transaction prepared because verdict is not EXIT.");
    return;
  }

  const config = executionConfigFromEnv();
  printConfiguredLimits(config);
  const connection = new Connection(config.rpcUrl, "confirmed");
  let amountRaw: bigint;
  try {
    amountRaw = await readMintBalanceRaw(connection, config.walletPubkey, mint);
  } catch {
    throw new Error("Read-only wallet balance lookup failed; RPC details redacted");
  }
  if (amountRaw === 0n) {
    printConfiguredLimits(config);
    console.log("Wallet holds mint: FAIL (no sellable token balance); quote unavailable.");
    console.log("No transaction will be built or sent.");
    return;
  }

  const plan = await prepareExitTransaction({
    mint,
    amountRaw: amountRaw.toString(),
    slippageBps: config.maxSlippageBps,
    userPubkey: config.walletPubkey,
    config,
  });
  const { quote, built } = plan;
  const initialSimulation = await simulateTx(built.transaction, connection);
  const finalized = initialSimulation.ok
    ? finalizeExitTx(built, initialSimulation.unitsConsumed)
    : built;
  const simulation = initialSimulation.ok
    ? await simulateTx(finalized.transaction, connection)
    : initialSimulation;
  const result = await executeExit({
    mint,
    report,
    quote,
    built: finalized,
    simulation,
    holdsMint: true,
    config,
    stateStore: new ExecutionStateStore(),
    loadSecret: () => {
      const secret = process.env.AGENT_WALLET_SECRET;
      if (!secret) throw new Error("Missing AGENT_WALLET_SECRET");
      return secret;
    },
    sendLive: createLiveSender(connection, config.walletPubkey),
  });

  printQuote(quote.evidence);
  printQuote(built.evidence);
  for (const check of result.checks) {
    const status = check.passed ? "PASS" : "FAIL";
    console.log(`${status} ${check.name}: ${String(check.actual)} (limit ${String(check.limit)})`);
    const sources = check.name.includes("trade size")
      ? quote.evidence.filter((item) => item.jsonPointer === "/outUsdValue")
      : check.name.includes("price impact")
        ? [...quote.evidence, ...built.evidence].filter((item) =>
          item.jsonPointer === "/priceImpact" || item.jsonPointer === "/priceImpactPct"
        )
        : check.name.includes("slippage")
          ? [...quote.evidence, ...built.evidence].filter((item) => item.jsonPointer === "/slippageBps")
          : [];
    for (const source of sources) printEvidence(source);
    if (typeof check.actual === "number") {
      console.log(
        `Check evidence: internal:exit-guard @${new Date().toISOString()} ` +
        `rawValue=${check.actual} variable=${check.name}`,
      );
    }
  }
  if (result.status === "dry-run") {
    console.log("DRY-RUN: no signing or transaction send was performed.");
    console.log("Would sell the quoted mint amount for USDC if every live guard passes.");
    return;
  }
  if (result.status === "refused") {
    console.log("LIVE EXIT REFUSED: at least one required guard failed; no transaction was sent.");
    return;
  }
  console.log(`Exit confirmed: ${result.signature}`);
  console.log(`Evidence memo confirmed: ${result.memoSignature}`);
  console.log(`Evidence report saved: ${result.reportPath}`);
  console.log(`Evidence SHA-256: ${result.evidenceHash}`);
  console.log(`Verify with: npm run verify-report -- ${result.reportPath} ${result.evidenceHash}`);
  console.log("Data provided by CoinGecko / GeckoTerminal.");
}

function printQuote(evidence: Parameters<typeof printEvidence>[0][]): void {
  for (const item of evidence) printEvidence(item);
}

function printConfiguredLimits(config: ReturnType<typeof executionConfigFromEnv>): void {
  const fetchedAt = new Date().toISOString();
  for (const [variable, rawValue] of [
    ["MAX_TRADE_USD", config.maxTradeUsd],
    ["MAX_IMPACT_PCT", config.maxImpactPct],
    ["MAX_SLIPPAGE_BPS", config.maxSlippageBps],
    ["MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS", config.maxComputeUnitPriceMicroLamports],
    ["EXIT_COOLDOWN_HOURS", config.cooldownHours],
    ["MAX_TRADES_PER_DAY", config.maxTradesPerDay],
  ] as const) {
    console.log(
      `Limit ${variable}=${rawValue} | config:environment @${fetchedAt} ` +
      `${JSON.stringify({ variable })} /${variable} rawValue=${rawValue}`,
    );
  }
}

function printEvidence(item: {
  endpoint: string;
  paramsWithoutKey: Record<string, string>;
  fetchedAt: string;
  jsonPointer: string;
  rawValue: unknown;
}): void {
  console.log(
    `Quote evidence: ${item.endpoint} ${JSON.stringify(item.paramsWithoutKey)} ` +
    `@${item.fetchedAt} ${item.jsonPointer}=${JSON.stringify(item.rawValue)}`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Guarded exit failed";
  console.error(message);
  process.exitCode = 1;
});
