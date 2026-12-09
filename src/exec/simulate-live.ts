import { access } from "node:fs/promises";
import { PublicKey } from "@solana/web3.js";
import type { Connection, VersionedTransaction } from "@solana/web3.js";
import { evidenceFor, type Evidence } from "../evidence/evidence.js";
import type { RiskReport } from "../risk/engine.js";
import { validateSolanaAddress } from "../store/snapshot-store.js";
import type { ExecutionConfig, ExecutionState, GateCheck } from "./guards.js";
import { assessExitGates } from "./guards.js";
import { createMemoMessage, hashReport, serializeEvidenceReport } from "./report.js";
import { ExecutionStateStore } from "./state-store.js";
import {
  buildExitTx,
  createMemoOnlyTransaction,
  finalizeExitTx,
  quoteExit,
  readMintBalanceRaw,
  transactionSizeBytes,
  type BuiltExitTransaction,
  type ExitQuote,
  type TransactionSimulation,
} from "./jupiter.js";
import { prepareExitTransaction } from "./transaction-plan.js";

export interface LiveSimulationResult {
  status: "simulated" | "blocked";
  riskVerdictInformational: RiskReport["verdict"];
  checks: GateCheck[];
  evidence: Evidence[];
  balanceRaw: string;
  clampedAmountRaw?: string;
  clampedUsdValue?: number;
  quote?: ExitQuote;
  built?: BuiltExitTransaction;
  simulation?: TransactionSimulationWithLogs;
  memoSimulation?: TransactionSimulationWithLogs;
  memoSeparate: boolean;
  transactionSizeBytes?: number;
  memoTransactionSizeBytes?: number;
  evidenceHash?: string;
}

export interface LiveSimulationDependencies {
  readBalance: typeof readMintBalanceRaw;
  readTokenDecimals: (connection: Connection, mint: string) => Promise<number>;
  quote: typeof quoteExit;
  build: typeof buildExitTx;
  simulate: (
    transaction: VersionedTransaction,
    connection: Connection,
  ) => Promise<TransactionSimulationWithLogs>;
}

export interface PublicHolderSimulationResult {
  quote: ExitQuote;
  built: BuiltExitTransaction;
  simulation: TransactionSimulationWithLogs;
}

export async function simulatePublicHolderTransaction(options: {
  mint: string;
  taker: string;
  amountRaw: string;
  slippageBps: number;
  config: Pick<ExecutionConfig, "jupiterApiKey"> &
    Partial<Pick<ExecutionConfig, "maxComputeUnitPriceMicroLamports">>;
  connection: Connection;
  fetchImpl?: typeof fetch;
  dependencies?: {
    quote?: typeof quoteExit;
    build?: typeof buildExitTx;
    simulate?: (
      transaction: VersionedTransaction,
      connection: Connection,
    ) => Promise<TransactionSimulationWithLogs>;
  };
}): Promise<PublicHolderSimulationResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const quote = await (options.dependencies?.quote ?? quoteExit)(
    options.mint,
    options.amountRaw,
    options.slippageBps,
    options.config,
    fetchImpl,
  );
  const built = await (options.dependencies?.build ?? buildExitTx)(
    quote,
    options.taker,
    options.config,
    fetchImpl,
  );
  const simulation = await (options.dependencies?.simulate ?? simulateTxWithLogs)(
    built.transaction,
    options.connection,
  );
  return { quote, built, simulation };
}

type TransactionSimulationWithLogs = TransactionSimulation & { logs?: string[] };

const defaultDependencies: LiveSimulationDependencies = {
  readBalance: readMintBalanceRaw,
  readTokenDecimals: async (connection, mint) =>
    (await connection.getTokenSupply(new PublicKey(mint))).value.decimals,
  quote: quoteExit,
  build: buildExitTx,
  simulate: simulateTxWithLogs,
};

export interface LiveSimulationRecord {
  mint: string;
  timestamp: string;
  simulationVerdict: "PASS" | "FAIL";
  liveSendStatus: "ENABLED" | "LOCKED" | "BLOCKED";
  riskVerdictInformational: RiskReport["verdict"];
  gateResults: Array<{ name: string; passed: boolean }>;
  clampedAmountRaw: string | null;
  clampedUsdValue: number | null;
  unitsConsumed: number | null;
  serializedByteLength: number | null;
  outUsdValue: number | null;
  priceImpactPct: string | null;
  logLines: string[];
  takerAddress: { first4: string; last4: string };
}

export function createLiveSimulationRecord(
  mint: string,
  timestamp: string,
  config: Pick<ExecutionConfig, "walletPubkey" | "executeLive">,
  result: LiveSimulationResult,
): LiveSimulationRecord {
  const simulationChecks = simulationGateChecks(result.checks);
  const simulationPassed = simulationChecks.every((check) => check.passed);
  const outUsdValue = result.quote?.evidence.find((item) =>
    item.jsonPointer === "/outUsdValue"
  )?.rawValue;
  return {
    mint,
    timestamp,
    simulationVerdict: simulationPassed ? "PASS" : "FAIL",
    liveSendStatus: !config.executeLive
      ? "LOCKED"
      : simulationPassed && result.riskVerdictInformational === "EXIT"
        ? "ENABLED"
        : "BLOCKED",
    riskVerdictInformational: result.riskVerdictInformational,
    gateResults: simulationChecks.map(({ name, passed }) => ({ name, passed })),
    clampedAmountRaw: result.clampedAmountRaw ?? null,
    clampedUsdValue: result.clampedUsdValue ?? null,
    unitsConsumed: result.simulation?.unitsConsumed ?? null,
    serializedByteLength: result.transactionSizeBytes ?? null,
    outUsdValue: typeof outUsdValue === "number" ? outUsdValue : null,
    priceImpactPct: result.built?.priceImpactPct ?? null,
    logLines: (result.simulation?.logs ?? []).slice(0, 5).map((line) =>
      line.replaceAll(config.walletPubkey, "[redacted]")
    ),
    takerAddress: {
      first4: config.walletPubkey.slice(0, 4),
      last4: config.walletPubkey.slice(-4),
    },
  };
}

async function simulateTxWithLogs(
  transaction: VersionedTransaction,
  connection: Connection,
): Promise<TransactionSimulationWithLogs> {
  try {
    const result = await connection.simulateTransaction(transaction, {
      sigVerify: false,
      replaceRecentBlockhash: true,
    });
    return {
      ok: result.value.err === null,
      error: result.value.err,
      unitsConsumed: result.value.unitsConsumed ?? null,
      logs: result.value.logs ?? [],
    };
  } catch {
    return {
      ok: false,
      error: "RPC simulation request failed",
      unitsConsumed: null,
      logs: [],
    };
  }
}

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
  const tokenPriceUsd = options.report.priceUsd?.value;
  if (
    typeof tokenPriceUsd !== "number" ||
    !Number.isFinite(tokenPriceUsd) ||
    tokenPriceUsd <= 0
  ) {
    throw new Error("CoinGecko token price is missing or invalid; simulation stopped");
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
    const checks = simulationGateChecks(assessExitGates({
      report: options.report,
      mint: options.mint,
      holdsMint: false,
      config: options.config,
      state,
      now: now.getTime(),
      stopFileExists,
    }));
    checks.push({
      name: "Solana RPC simulation succeeded with unitsConsumed",
      passed: false,
      actual: "not run: wallet has no token balance",
      limit: "successful simulation",
    });
    return {
      status: "blocked",
      riskVerdictInformational: options.report.verdict,
      checks,
      evidence,
      balanceRaw: balanceRaw.toString(),
      memoSeparate: false,
    };
  }

  let tokenDecimals: number;
  try {
    tokenDecimals = await dependencies.readTokenDecimals(options.connection, options.mint);
  } catch {
    throw new Error("Read-only mint decimals lookup failed; RPC details redacted");
  }
  if (!Number.isInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 30) {
    throw new Error("Read-only mint decimals lookup returned an invalid value");
  }
  const maximumAmountRaw = usdToRawAmount(
    options.config.maxTradeUsd,
    tokenPriceUsd,
    tokenDecimals,
  );
  let clampedBalanceRaw = balanceRaw < maximumAmountRaw
    ? balanceRaw
    : maximumAmountRaw;
  if (clampedBalanceRaw <= 0n || rawAmountExceedsUsdLimit(
    clampedBalanceRaw,
    tokenPriceUsd,
    tokenDecimals,
    options.config.maxTradeUsd,
  )) {
    throw new Error("MAX_TRADE_USD is below one raw token unit; simulation stopped");
  }

  const serializedReport = serializeEvidenceReport(options.report, "0.1.0");
  const evidenceHash = hashReport(serializedReport);
  const memo = createMemoMessage(
    "0.1.0",
    options.mint,
    options.report.verdict,
    evidenceHash,
  );
  let plan: Awaited<ReturnType<typeof prepareExitTransaction>> | undefined;
  for (let reduction = 0; reduction <= 5; reduction += 1) {
    plan = await prepareExitTransaction({
      mint: options.mint,
      amountRaw: clampedBalanceRaw.toString(),
      slippageBps: options.config.maxSlippageBps,
      userPubkey: options.config.walletPubkey,
      config: options.config,
      memo,
      dependencies: {
        quote: dependencies.quote,
        build: dependencies.build,
      },
    });
    const quotedValues = [plan.quote.tradeSizeUsd, plan.built.tradeSizeUsd];
    if (quotedValues.every((value) =>
      Number.isFinite(value) && value >= 0 && value <= options.config.maxTradeUsd
    )) break;
    if (reduction === 5) {
      throw new Error("Jupiter quote exceeds MAX_TRADE_USD after five amount reductions");
    }
    const reducedAmount = clampedBalanceRaw * 99n / 100n;
    if (reducedAmount <= 0n || reducedAmount >= clampedBalanceRaw) {
      throw new Error("Unable to reduce input amount below MAX_TRADE_USD");
    }
    clampedBalanceRaw = reducedAmount;
  }
  if (!plan) throw new Error("Jupiter quote was not produced");
  const clampedUsdValue = Math.min(
    options.config.maxTradeUsd,
    rawAmountToUsd(clampedBalanceRaw, tokenPriceUsd, tokenDecimals),
  );
  if (
    !Number.isFinite(clampedUsdValue) ||
    clampedUsdValue <= 0 ||
    clampedUsdValue > options.config.maxTradeUsd
  ) {
    throw new Error("Clamped input amount exceeds MAX_TRADE_USD; simulation stopped");
  }
  evidence.push(evidenceFor({
    endpoint: "internal:simulate-live",
    paramsWithoutKey: {
      mint: options.mint,
      tokenDecimals: String(tokenDecimals),
      maxTradeUsd: String(options.config.maxTradeUsd),
    },
    fetchedAt: now.toISOString(),
  }, {
    balanceRaw: balanceRaw.toString(),
    clampedAmountRaw: clampedBalanceRaw.toString(),
    tokenPriceUsd,
    clampedUsdValue,
  }, "/clampedInput"));
  const { quote, built: plannedTransaction } = plan;
  const firstSimulation = await dependencies.simulate(
    plannedTransaction.transaction,
    options.connection,
  );
  let built = plannedTransaction;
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
      built = finalizeExitTx(plannedTransaction, firstSimulation.unitsConsumed);
      simulation = await dependencies.simulate(built.transaction, options.connection);
    }
  }

  let memoSimulation: TransactionSimulation | undefined;
  let memoTransactionSize: number | undefined;
  if (plan.memoSeparate && simulation.ok) {
    const memoTransaction = createMemoOnlyTransaction(
      built.payer,
      built.recentBlockhash,
      memo,
    );
    memoTransactionSize = transactionSizeBytes(memoTransaction);
    memoSimulation = await dependencies.simulate(memoTransaction, options.connection);
  }

  const validUnitsConsumed = typeof simulation.unitsConsumed === "number" &&
    Number.isFinite(simulation.unitsConsumed) && simulation.unitsConsumed > 0;
  const simulationPassed = simulation.error === null && validUnitsConsumed;
  const checks = simulationGateChecks(assessExitGates({
    report: options.report,
    mint: options.mint,
    holdsMint: true,
    tradeSizeUsd: Math.max(clampedUsdValue, quote.tradeSizeUsd, built.tradeSizeUsd),
    impactPct: Math.max(quote.impactPct, built.impactPct),
    slippageBps: Math.max(quote.slippageBps, built.slippageBps),
    config: options.config,
    state,
    now: now.getTime(),
    stopFileExists,
  }));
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
  if (plan.memoSeparate) {
    checks.push({
      name: "separate evidence memo simulation succeeded",
      passed: memoSimulation?.ok === true,
      actual: memoSimulation?.ok ? "success" : "failed or unavailable",
      limit: "success",
    });
  }

  const finalTransactionSize = transactionSizeBytes(built.transaction);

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
    evidenceFor({
      endpoint: "internal:solana-transaction-size",
      paramsWithoutKey: { kind: "swap" },
      fetchedAt: now.toISOString(),
    }, finalTransactionSize, "/serializedByteLength"),
  );
  if (memoTransactionSize !== undefined) {
    evidence.push(evidenceFor({
      endpoint: "internal:solana-transaction-size",
      paramsWithoutKey: { kind: "memo-only" },
      fetchedAt: now.toISOString(),
    }, memoTransactionSize, "/serializedByteLength"));
  }
  if (memoSimulation) {
    evidence.push(evidenceFor({
      endpoint: "solana-rpc:simulateTransaction",
      paramsWithoutKey: {
        replaceRecentBlockhash: "true",
        sigVerify: "false",
        kind: "memo-only",
      },
      fetchedAt: new Date().toISOString(),
    }, memoSimulation.unitsConsumed, "/value/unitsConsumed"));
  }

  return {
    status: checks
      .every((check) => check.passed)
      ? "simulated"
      : "blocked",
    riskVerdictInformational: options.report.verdict,
    checks,
    evidence,
    balanceRaw: balanceRaw.toString(),
    clampedAmountRaw: clampedBalanceRaw.toString(),
    clampedUsdValue,
    quote,
    built,
    simulation,
    ...(memoSimulation === undefined ? {} : { memoSimulation }),
    memoSeparate: plan.memoSeparate,
    transactionSizeBytes: finalTransactionSize,
    ...(memoTransactionSize === undefined ? {} : { memoTransactionSizeBytes: memoTransactionSize }),
    evidenceHash,
  };
}

function usdToRawAmount(usd: number, priceUsd: number, decimals: number): bigint {
  const [usdNumerator, usdDenominator] = decimalFraction(usd.toString());
  const [priceNumerator, priceDenominator] = decimalFraction(priceUsd.toString());
  return usdNumerator * (10n ** BigInt(decimals)) * priceDenominator /
    (usdDenominator * priceNumerator);
}

function rawAmountToUsd(amountRaw: bigint, priceUsd: number, decimals: number): number {
  return Number(amountRaw) / (10 ** decimals) * priceUsd;
}

function rawAmountExceedsUsdLimit(
  amountRaw: bigint,
  priceUsd: number,
  decimals: number,
  maxTradeUsd: number,
): boolean {
  const [priceNumerator, priceDenominator] = decimalFraction(priceUsd.toString());
  const [limitNumerator, limitDenominator] = decimalFraction(maxTradeUsd.toString());
  return amountRaw * priceNumerator * limitDenominator >
    limitNumerator * (10n ** BigInt(decimals)) * priceDenominator;
}

function simulationGateChecks(checks: GateCheck[]): GateCheck[] {
  return checks.filter((check) =>
    check.name !== "live execution enabled" &&
    check.name !== "risk verdict is EXIT"
  );
}

function decimalFraction(value: string): [bigint, bigint] {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!match) throw new Error("Price or USD amount is not a valid decimal number");
  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? 0);
  const digits = `${match[1]}${fraction}`;
  const scale = fraction.length - exponent;
  if (scale <= 0) return [BigInt(digits) * (10n ** BigInt(-scale)), 1n];
  return [BigInt(digits), 10n ** BigInt(scale)];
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
