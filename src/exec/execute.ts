import { access } from "node:fs/promises";
import type { RiskReport } from "../risk/engine.js";
import {
  createMemoMessage,
  hashReport,
  saveSerializedEvidenceReport,
  serializeEvidenceReport,
} from "./report.js";
import type { BuiltExitTransaction, ExitQuote, TransactionSimulation } from "./jupiter.js";
import {
  assessExitGates,
  type ExecutionConfig,
  type ExecutionState,
  type GateCheck,
} from "./guards.js";
import { ExecutionStateStore } from "./state-store.js";

export interface LiveExitResult {
  signature: string;
  memoSignature: string;
}

export interface ExecuteExitOptions {
  mint: string;
  report: RiskReport;
  quote: ExitQuote;
  built: BuiltExitTransaction;
  simulation: TransactionSimulation;
  holdsMint: boolean;
  config: ExecutionConfig;
  stateStore?: ExecutionStateStore;
  state?: ExecutionState;
  now?: Date;
  reportDirectory?: string;
  loadSecret?: () => string;
  sendLive?: (
    transaction: BuiltExitTransaction,
    secret: string,
    memo: string,
    afterSwapConfirmed: (signature: string) => Promise<void>,
  ) => Promise<LiveExitResult>;
}

export interface ExecuteExitResult {
  status: "dry-run" | "refused" | "executed";
  checks: GateCheck[];
  reportPath?: string;
  evidenceHash?: string;
  signature?: string;
  memoSignature?: string;
}

export async function executeExit(
  options: ExecuteExitOptions,
): Promise<ExecuteExitResult> {
  const now = options.now ?? new Date();
  const stateStore = options.stateStore ?? new ExecutionStateStore();
  const state = options.state ?? await stateStore.read();
  const stopFileExists = await fileExists(options.config.stopFile);
  const tradeSizeUsd = combinePositiveAmounts(
    options.quote.tradeSizeUsd,
    options.built.tradeSizeUsd,
  );
  const impactPct = combineAbsolutePercentages(
    options.quote.impactPct,
    options.built.impactPct,
  );
  const slippageBps = combineSlippageBps(
    options.quote.slippageBps,
    options.built.slippageBps,
  );
  const checks = assessExitGates({
    report: options.report,
    mint: options.mint,
    holdsMint: options.holdsMint,
    tradeSizeUsd,
    impactPct,
    slippageBps,
    config: options.config,
    state,
    now: now.getTime(),
    stopFileExists,
  });
  checks.push({
    name: "Solana transaction simulation succeeded",
    passed: options.simulation.ok,
    actual: options.simulation.ok ? "success" : "failed",
    limit: "success",
  });

  if (!options.config.executeLive) return { status: "dry-run", checks };
  if (checks.some((check) => !check.passed)) return { status: "refused", checks };
  if (!options.loadSecret || !options.sendLive) {
    throw new Error("Live execution dependencies are unavailable");
  }

  const secret = options.loadSecret();
  if (!secret) throw new Error("Missing AGENT_WALLET_SECRET");
  const endpoints = options.report.evidence
    .map((item) => item.endpoint)
    .filter((endpoint) => endpoint.startsWith("/onchain/"));
  const serializedReport = serializeEvidenceReport(
    options.report,
    "0.1.0",
  );
  const evidenceHash = hashReport(serializedReport);
  const memo = createMemoMessage(
    "0.1.0",
    options.mint,
    options.report.verdict,
    evidenceHash,
    endpoints,
  );
  let reportPath = "";
  let sent: LiveExitResult;
  try {
    sent = await options.sendLive(
      options.built,
      secret,
      memo,
      async (signature) => {
        reportPath = await saveSerializedEvidenceReport(
          serializedReport,
          options.reportDirectory ?? "reports",
          now,
        );
        await stateStore.append({
          mint: options.mint,
          executedAt: now.toISOString(),
          signature,
        });
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown live execution error";
    throw new Error(message.split(secret).join("[REDACTED]"));
  }
  return {
    status: "executed",
    checks,
    reportPath,
    evidenceHash,
    signature: sent.signature,
    memoSignature: sent.memoSignature,
  };
}

function combinePositiveAmounts(...values: number[]): number {
  if (!values.every((value) => Number.isFinite(value) && value > 0)) return Number.NaN;
  return Math.max(...values);
}

function combineAbsolutePercentages(...values: number[]): number {
  if (!values.every(Number.isFinite)) return Number.NaN;
  return Math.max(...values.map((value) => Math.abs(value)));
}

function combineSlippageBps(...values: number[]): number {
  if (!values.every((value) =>
    Number.isInteger(value) && value >= 0 && value <= 10_000
  )) return Number.NaN;
  return Math.max(...values);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}
