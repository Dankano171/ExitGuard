import { access } from "node:fs/promises";
import type { Connection } from "@solana/web3.js";
import { evidenceFor, type Evidence } from "../evidence/evidence.js";
import type { RiskReport } from "../risk/engine.js";
import { validateSolanaAddress } from "../store/snapshot-store.js";
import type { ExecutionConfig, ExecutionState, GateCheck } from "./guards.js";
import { assessExitGates } from "./guards.js";
import { createMemoMessage, hashReport, serializeEvidenceReport } from "./report.js";
import { ExecutionStateStore } from "./state-store.js";
import {
  appendMemoInstruction,
  buildExitTx,
  finalizeExitTx,
  quoteExit,
  readMintBalanceRaw,
  simulateTx,
  type BuiltExitTransaction,
  type ExitQuote,
  type TransactionSimulation,
} from "./jupiter.js";

export interface LiveSimulationResult {
  status: "simulated" | "blocked";
  checks: GateCheck[];
  evidence: Evidence[];
  balanceRaw: string;
  quote?: ExitQuote;
  built?: BuiltExitTransaction;
  simulation?: TransactionSimulation;
  evidenceHash?: string;
}

export interface LiveSimulationDependencies {
  readBalance: typeof readMintBalanceRaw;
  quote: typeof quoteExit;
  build: typeof buildExitTx;
  simulate: typeof simulateTx;
}

const defaultDependencies: LiveSimulationDependencies = {
  readBalance: readMintBalanceRaw,
  quote: quoteExit,
  build: buildExitTx,
  simulate: simulateTx,
};

export async function simulateLiveExit(
  options: {
    mint: string;
    report: RiskReport;
    config: ExecutionConfig;
    connection: Connection;
    stateStore?: ExecutionStateStore;
    state?: ExecutionState;
    now?: Date;
    dependencies?: Partial<LiveSimulationDependencies>;
  },
): Promise<LiveSimulationResult> {
  validateSolanaAddress(options.mint);
  if (options.report.tokenAddress !== options.mint) {
    throw new Error("Risk report token does not match the requested mint");
  }

  const now = options.now ?? new Date();
  const dependencies = { ...defaultDependencies, ...options.dependencies };
  const state = options.state ?? await (options.stateStore ?? new ExecutionStateStore()).read();
  const stopFileExists = await fileExists(options.config.stopFile);
  let balanceRaw: bigint;
  try {
    balanceRaw = await dependencies.readBalance(
      options.connection,
      options.config.walletPubkey,
      options.mint,
    );
  } catch {
    throw new Error("Read-only wallet balance lookup failed; RPC details redacted");
  }

  const balanceEvidence = evidenceFor({
    endpoint: "solana-rpc:getTokenAccountsByOwner",
    paramsWithoutKey: {
      owner: options.config.walletPubkey,
      mint: options.mint,
    },
    fetchedAt: now.toISOString(),
  }, balanceRaw.toString(), "/value");
  const evidence = [
    ...options.report.evidence,
    ...executionConfigEvidence(options.config, now),
    evidenceFor({
      endpoint: "internal:executor-state",
      paramsWithoutKey: { mint: options.mint },
      fetchedAt: now.toISOString(),
    }, state.trades.map(({ mint, executedAt }) => ({ mint, executedAt })), "/trades"),
    evidenceFor({
      endpoint: "internal:stop-file",
      paramsWithoutKey: { path: options.config.stopFile },
      fetchedAt: now.toISOString(),
    }, stopFileExists, "/exists"),
    balanceEvidence,
  ];

  if (balanceRaw <= 0n) {
    const checks = assessExitGates({
      report: options.report,
      mint: options.mint,
      holdsMint: false,
      config: options.config,
      state,
      now: now.getTime(),
      stopFileExists,
    });
    checks.push({
      name: "Solana RPC simulation succeeded with unitsConsumed",
      passed: false,
      actual: "not run: wallet has no token balance",
      limit: "successful simulation",
    });
    return { status: "blocked", checks, evidence, balanceRaw: balanceRaw.toString() };
  }

  const quote = await dependencies.quote(
    options.mint,
    balanceRaw.toString(),
    options.config.maxSlippageBps,
    options.config,
  );
  const builtWithoutMemo = await dependencies.build(
    quote,
    options.config.walletPubkey,
    options.config,
  );
  const serializedReport = serializeEvidenceReport(options.report, "0.1.0");
  const evidenceHash = hashReport(serializedReport);
  const onchainEndpoints = options.report.evidence
    .map((item) => item.endpoint)
    .filter((endpoint) => endpoint.startsWith("/onchain/"));
  const memo = createMemoMessage(
    "0.1.0",
    options.mint,
    options.report.verdict,
    evidenceHash,
    onchainEndpoints,
  );
  const builtWithMemo = appendMemoInstruction(builtWithoutMemo, memo);
  const firstSimulation = await dependencies.simulate(
    builtWithMemo.transaction,
    options.connection,
  );
  let built = builtWithMemo;
  let simulation = firstSimulation;
  if (firstSimulation.ok) {
    if (
      firstSimulation.unitsConsumed === null ||
      !Number.isSafeInteger(firstSimulation.unitsConsumed) ||
      firstSimulation.unitsConsumed < 0
    ) {
      simulation = {
        ok: false,
        error: "RPC simulation did not return a valid unitsConsumed value",
        unitsConsumed: null,
      };
    } else {
      built = finalizeExitTx(builtWithMemo, firstSimulation.unitsConsumed);
      simulation = await dependencies.simulate(built.transaction, options.connection);
    }
  }

  const validUnitsConsumed = simulation.unitsConsumed !== null &&
    Number.isSafeInteger(simulation.unitsConsumed) && simulation.unitsConsumed >= 0;
  const simulationPassed = simulation.ok && validUnitsConsumed;
  const checks = assessExitGates({
    report: options.report,
    mint: options.mint,
    holdsMint: true,
    tradeSizeUsd: Math.max(quote.tradeSizeUsd, built.tradeSizeUsd),
    impactPct: Math.max(quote.impactPct, built.impactPct),
    slippageBps: Math.max(quote.slippageBps, built.slippageBps),
    config: options.config,
    state,
    now: now.getTime(),
    stopFileExists,
  });
  checks.push({
    name: "compute unit price within configured maximum",
    passed: BigInt(built.computeUnitPriceMicroLamports) <=
      BigInt(options.config.maxComputeUnitPriceMicroLamports),
    actual: built.computeUnitPriceMicroLamports,
    limit: options.config.maxComputeUnitPriceMicroLamports,
  });
  checks.push({
    name: "Solana RPC simulation succeeded with unitsConsumed",
    passed: simulationPassed,
    actual: simulationPassed ? simulation.unitsConsumed! : "failed or unavailable",
    limit: "successful simulation",
  });

  evidence.push(
    ...quote.evidence,
    ...built.evidence,
    evidenceFor({
      endpoint: "solana-rpc:simulateTransaction",
      paramsWithoutKey: {
        replaceRecentBlockhash: "true",
        sigVerify: "false",
      },
      fetchedAt: new Date().toISOString(),
    }, simulation.unitsConsumed, "/value/unitsConsumed"),
    evidenceFor({
      endpoint: "internal:simulate-live",
      paramsWithoutKey: { variable: "MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS" },
      fetchedAt: now.toISOString(),
    }, {
      requestedValue: built.computeUnitPriceMicroLamports,
      appliedValue: built.computeUnitPriceMicroLamports,
      maximum: options.config.maxComputeUnitPriceMicroLamports,
    }, "/computeUnitPriceMicroLamports"),
  );

  return {
    status: simulationPassed ? "simulated" : "blocked",
    checks,
    evidence,
    balanceRaw: balanceRaw.toString(),
    quote,
    built,
    simulation,
    evidenceHash,
  };
}

function executionConfigEvidence(config: ExecutionConfig, fetchedAt: Date): Evidence[] {
  return [
    ["EXECUTE_LIVE", config.executeLive],
    ["MAX_TRADE_USD", config.maxTradeUsd],
    ["MAX_IMPACT_PCT", config.maxImpactPct],
    ["MAX_SLIPPAGE_BPS", config.maxSlippageBps],
    ["MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS", config.maxComputeUnitPriceMicroLamports],
    ["EXIT_COOLDOWN_HOURS", config.cooldownHours],
    ["MAX_TRADES_PER_DAY", config.maxTradesPerDay],
  ].map(([variable, value]) => evidenceFor({
    endpoint: "config:environment",
    paramsWithoutKey: { variable: String(variable) },
    fetchedAt: fetchedAt.toISOString(),
  }, value, `/${String(variable)}`));
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (
      typeof error === "object" && error !== null && "code" in error &&
      error.code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
}
