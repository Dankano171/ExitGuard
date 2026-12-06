import { z } from "zod";
import { PublicKey } from "@solana/web3.js";
import type { RiskReport } from "../risk/engine.js";

const executionConfigSchema = z.object({
  executeLive: z.boolean(),
  jupiterApiKey: z.string().min(1),
  rpcUrl: z.string().url().refine((value) => /^https?:\/\//i.test(value)),
  walletPubkey: z.string().refine((value) => {
    try {
      new PublicKey(value);
      return true;
    } catch {
      return false;
    }
  }, "must be a valid Solana public key"),
  maxTradeUsd: z.number().finite().positive(),
  maxImpactPct: z.number().finite().nonnegative(),
  maxSlippageBps: z.number().int().min(0).max(10_000),
  cooldownHours: z.number().finite().positive(),
  maxTradesPerDay: z.number().int().positive(),
  stopFile: z.string().min(1),
});

export type ExecutionConfig = z.infer<typeof executionConfigSchema>;

const requiredVariables = [
  "JUPITER_API_KEY",
  "SOLANA_RPC_URL",
  "AGENT_WALLET_PUBKEY",
  "EXECUTE_LIVE",
  "MAX_TRADE_USD",
  "MAX_IMPACT_PCT",
  "MAX_SLIPPAGE_BPS",
  "EXIT_COOLDOWN_HOURS",
  "MAX_TRADES_PER_DAY",
] as const;

export function executionConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ExecutionConfig {
  const missing = requiredVariables.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`Missing executor configuration: ${missing.join(", ")}`);
  }
  if (env.EXECUTE_LIVE !== "true" && env.EXECUTE_LIVE !== "false") {
    throw new Error("EXECUTE_LIVE must be exactly true or false");
  }

  const parsed = executionConfigSchema.safeParse({
    executeLive: env.EXECUTE_LIVE === "true",
    jupiterApiKey: env.JUPITER_API_KEY,
    rpcUrl: env.SOLANA_RPC_URL,
    walletPubkey: env.AGENT_WALLET_PUBKEY,
    maxTradeUsd: Number(env.MAX_TRADE_USD),
    maxImpactPct: Number(env.MAX_IMPACT_PCT),
    maxSlippageBps: Number(env.MAX_SLIPPAGE_BPS),
    cooldownHours: Number(env.EXIT_COOLDOWN_HOURS),
    maxTradesPerDay: Number(env.MAX_TRADES_PER_DAY),
    stopFile: env.STOP_FILE?.trim() || "STOP",
  });
  if (!parsed.success) {
    const invalid = parsed.error.issues.map((issue) => issue.path.join("."));
    throw new Error(`Invalid executor configuration: ${[...new Set(invalid)].join(", ")}`);
  }
  return parsed.data;
}

export interface RecordedTrade {
  mint: string;
  executedAt: string;
  signature: string;
}

export interface ExecutionState {
  trades: RecordedTrade[];
}

export interface GateCheck {
  name: string;
  passed: boolean;
  actual: string | number | boolean;
  limit: string | number | boolean;
}

export interface ExitGateInput {
  report: RiskReport;
  mint: string;
  holdsMint: boolean;
  tradeSizeUsd: number;
  impactPct: number;
  slippageBps: number;
  config: ExecutionConfig;
  state: ExecutionState;
  now?: number;
  stopFileExists: boolean;
}

export function assessExitGates(input: ExitGateInput): GateCheck[] {
  const now = input.now ?? Date.now();
  const utcDayStart = new Date(now);
  utcDayStart.setUTCHours(0, 0, 0, 0);
  const todayTrades = input.state.trades.filter((trade) =>
    Date.parse(trade.executedAt) >= utcDayStart.getTime() &&
    Date.parse(trade.executedAt) <= now
  );
  const lastMintTrade = input.state.trades
    .filter((trade) => trade.mint === input.mint)
    .map((trade) => Date.parse(trade.executedAt))
    .filter(Number.isFinite)
    .sort((left, right) => right - left)[0];
  const cooldownPassed = lastMintTrade === undefined ||
    now - lastMintTrade >= input.config.cooldownHours * 60 * 60 * 1000;

  return [
    { name: "risk verdict is EXIT", passed: input.report.verdict === "EXIT", actual: input.report.verdict, limit: "EXIT" },
    { name: "live execution enabled", passed: input.config.executeLive, actual: input.config.executeLive, limit: true },
    { name: "wallet holds mint", passed: input.holdsMint, actual: input.holdsMint, limit: true },
    { name: "trade size within MAX_TRADE_USD", passed: input.tradeSizeUsd <= input.config.maxTradeUsd, actual: input.tradeSizeUsd, limit: input.config.maxTradeUsd },
    { name: "price impact within MAX_IMPACT_PCT", passed: input.impactPct <= input.config.maxImpactPct, actual: input.impactPct, limit: input.config.maxImpactPct },
    { name: "slippage within MAX_SLIPPAGE_BPS", passed: input.slippageBps <= input.config.maxSlippageBps, actual: input.slippageBps, limit: input.config.maxSlippageBps },
    { name: "mint cooldown elapsed", passed: cooldownPassed, actual: lastMintTrade === undefined ? "no previous trade" : new Date(lastMintTrade).toISOString(), limit: `${input.config.cooldownHours} hours` },
    { name: "daily trade limit not reached", passed: todayTrades.length < input.config.maxTradesPerDay, actual: todayTrades.length, limit: input.config.maxTradesPerDay },
    { name: "STOP file absent", passed: !input.stopFileExists, actual: input.stopFileExists, limit: false },
  ];
}
