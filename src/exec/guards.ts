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
  maxSlippageBps: z.number().finite().int().min(0).max(10_000),
  maxComputeUnitPriceMicroLamports: z.number().safe().int().min(0),
  cooldownHours: z.number().finite().positive(),
  maxTradesPerDay: z.number().finite().safe().int().positive(),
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
    maxComputeUnitPriceMicroLamports: Number(
      env.MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS ?? "0",
    ),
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
  tradeSizeUsd?: number | undefined;
  impactPct?: number | undefined;
  slippageBps?: number | undefined;
  config: ExecutionConfig;
  state: ExecutionState;
  now?: number;
  stopFileExists: boolean;
}

export function assessExitGates(input: ExitGateInput): GateCheck[] {
  const now = input.now ?? Date.now();
  const validNow = Number.isFinite(now) && Number.isFinite(new Date(now).getTime());
  const validTradeTimestamps = input.state.trades.every((trade) =>
    Number.isFinite(Date.parse(trade.executedAt))
  );
  const utcDayStart = new Date(now);
  utcDayStart.setUTCHours(0, 0, 0, 0);
  const todayTrades = validNow ? input.state.trades.filter((trade) =>
    Date.parse(trade.executedAt) >= utcDayStart.getTime() &&
    Date.parse(trade.executedAt) <= now
  ) : [];
  const lastMintTrade = input.state.trades
    .filter((trade) => trade.mint === input.mint)
    .map((trade) => Date.parse(trade.executedAt))
    .filter(Number.isFinite)
    .sort((left, right) => right - left)[0];
  const validCooldown = Number.isFinite(input.config.cooldownHours) &&
    input.config.cooldownHours > 0;
  const cooldownPassed = validNow && validTradeTimestamps && validCooldown &&
    (lastMintTrade === undefined ||
      now - lastMintTrade >= input.config.cooldownHours * 60 * 60 * 1000);
  const validTradeSizeLimit = Number.isFinite(input.config.maxTradeUsd) &&
    input.config.maxTradeUsd > 0;
  const validImpactLimit = Number.isFinite(input.config.maxImpactPct) &&
    input.config.maxImpactPct >= 0;
  const validSlippageLimit = Number.isInteger(input.config.maxSlippageBps) &&
    input.config.maxSlippageBps >= 0 && input.config.maxSlippageBps <= 10_000;
  const validTradeSize = typeof input.tradeSizeUsd === "number" &&
    Number.isFinite(input.tradeSizeUsd) && input.tradeSizeUsd > 0;
  const validImpact = typeof input.impactPct === "number" &&
    Number.isFinite(input.impactPct);
  const validSlippage = typeof input.slippageBps === "number" &&
    Number.isInteger(input.slippageBps) && input.slippageBps >= 0 &&
    input.slippageBps <= 10_000;
  const validDailyLimit = Number.isSafeInteger(input.config.maxTradesPerDay) &&
    input.config.maxTradesPerDay > 0;
  const tradeSizeUsd = input.tradeSizeUsd;
  const impactPct = input.impactPct;
  const slippageBps = input.slippageBps;

  return [
    { name: "risk verdict is EXIT", passed: input.report.verdict === "EXIT", actual: input.report.verdict, limit: "EXIT" },
    { name: "live execution enabled", passed: input.config.executeLive, actual: input.config.executeLive, limit: true },
    { name: "wallet holds mint", passed: input.holdsMint, actual: input.holdsMint, limit: true },
    { name: "trade size within MAX_TRADE_USD", passed: validTradeSize && validTradeSizeLimit && typeof tradeSizeUsd === "number" && tradeSizeUsd <= input.config.maxTradeUsd, actual: tradeSizeUsd ?? "missing", limit: input.config.maxTradeUsd },
    { name: "price impact within MAX_IMPACT_PCT", passed: validImpact && validImpactLimit && typeof impactPct === "number" && Math.abs(impactPct) <= input.config.maxImpactPct, actual: impactPct ?? "missing", limit: input.config.maxImpactPct },
    { name: "slippage within MAX_SLIPPAGE_BPS", passed: validSlippage && validSlippageLimit && typeof slippageBps === "number" && slippageBps <= input.config.maxSlippageBps, actual: slippageBps ?? "missing", limit: input.config.maxSlippageBps },
    { name: "mint cooldown elapsed", passed: cooldownPassed, actual: !validNow ? "invalid evaluation time" : lastMintTrade === undefined ? "no previous trade" : new Date(lastMintTrade).toISOString(), limit: `${input.config.cooldownHours} hours` },
    { name: "daily trade limit not reached", passed: validNow && validTradeTimestamps && validDailyLimit && todayTrades.length < input.config.maxTradesPerDay, actual: !validNow ? "invalid evaluation time" : !validTradeTimestamps ? "invalid trade timestamp" : todayTrades.length, limit: input.config.maxTradesPerDay },
    { name: "STOP file absent", passed: !input.stopFileExists, actual: input.stopFileExists, limit: false },
  ];
}
