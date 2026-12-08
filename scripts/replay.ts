import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { evidenced } from "../src/evidence/evidence.js";
import { executeExit } from "../src/exec/execute.js";
import type { BuiltExitTransaction, ExitQuote } from "../src/exec/jupiter.js";
import type { ExecutionConfig } from "../src/exec/guards.js";
import { renderCompactReport } from "../src/risk/format.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { replayScenario, scenarioSchema } from "../src/replay/replay.js";

const SCENARIOS_DIR = new URL("../scenarios/", import.meta.url);
const POLICY_FILE = fileURLToPath(new URL("../config/policy.json", import.meta.url));

async function main(): Promise<void> {
  const id = process.argv[2];
  if (!id || !/^[a-z0-9-]+$/.test(id)) {
    throw new Error("Usage: npm run replay -- <healthy|slow-rug|price-crash> [--json]");
  }
  const scenarioFile = fileURLToPath(new URL(`${id}.json`, SCENARIOS_DIR));
  const [scenarioJson, policyJson] = await Promise.all([
    readFile(scenarioFile, "utf8"),
    readFile(POLICY_FILE, "utf8"),
  ]);
  const scenario = scenarioSchema.parse(JSON.parse(scenarioJson) as unknown);
  const policy = parseRiskPolicy(JSON.parse(policyJson) as unknown);
  const timeline = replayScenario(scenario, policy);
  const firstExit = timeline.find((event) => event.verdict === "EXIT");
  const syntheticExecution = process.argv.includes("--execute") && firstExit
    ? await replayExitPreview(scenario.id, firstExit.report)
    : undefined;
  const output = {
    label: "SYNTHETIC",
    scenario: scenario.id,
    description: "SYNTHETIC time-compressed data; no live CoinGecko observations.",
    timeline,
    exitEvidence: timeline.find((event) => event.verdict === "EXIT")?.report.evidence ?? [],
    ...(syntheticExecution ? { syntheticExecution } : {}),
  };
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(`SYNTHETIC scenario replay: ${scenario.id}`);
  console.log("Time | holder trend (24h/72h) | concentration drift | liquidity decay | verdict");
  for (const event of timeline) {
    console.log([
      event.ts,
      `${event.holderTrend.change24hPct?.value.toFixed(2) ?? "n/a"}%/${event.holderTrend.change72hPct?.value.toFixed(2) ?? "n/a"}% ${event.holderTrend.breached ? "BREACH" : "OK"}`,
      `${event.concentrationDrift.changeTop10PctPoints?.value.toFixed(2) ?? "n/a"}pp ${event.concentrationDrift.breached ? "BREACH" : "OK"}`,
      `${event.liquidityDecay.changeReservePct?.value.toFixed(2) ?? "n/a"}% ${event.liquidityDecay.breached ? "BREACH" : "OK"}`,
      event.verdict,
      `source=synthetic:scenario/${scenario.id}@${event.ts}`,
    ].join(" | "));
  }
  if (firstExit) {
    console.log(`SYNTHETIC evidence trace at EXIT (${firstExit.ts}):`);
    console.log(renderCompactReport(
      firstExit.report,
      "SYNTHETIC scenario data; no live CoinGecko observations.",
    ));
  }
  if (process.argv.includes("--execute")) {
    if (!syntheticExecution) {
      console.log("SYNTHETIC executor preview: no EXIT event; no quote or transaction preview.");
    } else {
      console.log(`SYNTHETIC executor preview: status=${syntheticExecution.status}`);
      for (const check of syntheticExecution.checks) {
        console.log(`SYNTHETIC ${check.passed ? "PASS" : "FAIL"} ${check.name}`);
      }
      console.log("SYNTHETIC only: mocked quote and simulation; no wallet, network, signing, or send.");
    }
  }
}

async function replayExitPreview(
  scenarioId: string,
  report: import("../src/risk/engine.js").RiskReport,
) {
  const wallet = new PublicKey("11111111111111111111111111111111");
  const transaction = new VersionedTransaction(
    new TransactionMessage({
      payerKey: wallet,
      recentBlockhash: wallet.toBase58(),
      instructions: [],
    }).compileToV0Message(),
  );
  const fetchedAt = report.evaluatedAt;
  const context = {
    endpoint: `synthetic:executor/${scenarioId}`,
    paramsWithoutKey: { scenario: scenarioId, data: "synthetic" },
    fetchedAt,
  };
  const quote: ExitQuote = {
    mint: report.tokenAddress,
    amountRaw: "1",
    outAmountRaw: "1000000",
    router: "SYNTHETIC",
    tradeSizeUsd: 1,
    impactPct: 0.1,
    slippageBps: 100,
    routeSummary: ["SYNTHETIC mock route"],
    endpoint: context.endpoint,
    fetchedAt,
    evidence: [
      ...evidenced(1, context, 1, "/mock/outUsdValue").evidence,
      ...evidenced(0.1, context, 0.1, "/mock/priceImpact").evidence,
      ...evidenced(100, context, 100, "/mock/slippageBps").evidence,
    ],
  };
  const built: BuiltExitTransaction = {
    transaction,
    recentBlockhash: wallet.toBase58(),
    lastValidBlockHeight: 1,
    impactPct: 0.1,
    slippageBps: 100,
    tradeSizeUsd: 1,
    outAmountRaw: "1000000",
    priceImpactPct: "-0.001",
    computeUnitPriceMicroLamports: "0",
    routeSummary: ["SYNTHETIC mock route"],
    evidence: quote.evidence,
    instructions: [],
    lookupTables: [],
    payer: wallet,
  };
  const config: ExecutionConfig = {
    executeLive: false,
    jupiterApiKey: "SYNTHETIC_NOT_A_KEY",
    rpcUrl: "https://synthetic.invalid",
    walletPubkey: wallet.toBase58(),
    maxTradeUsd: 5,
    maxImpactPct: 3,
    maxSlippageBps: 300,
    maxComputeUnitPriceMicroLamports: 0,
    cooldownHours: 6,
    maxTradesPerDay: 2,
    stopFile: join(tmpdir(), `exitguard-${scenarioId}-synthetic-STOP`),
  };
  return executeExit({
    mint: report.tokenAddress,
    report,
    quote,
    built,
    simulation: { ok: true, error: null, unitsConsumed: 10 },
    holdsMint: true,
    config,
    state: { trades: [] },
    now: new Date(report.evaluatedAt),
    sendLive: async () => {
      throw new Error("SYNTHETIC preview must never call a transaction sender");
    },
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "SYNTHETIC scenario replay failed");
  process.exitCode = 1;
});
