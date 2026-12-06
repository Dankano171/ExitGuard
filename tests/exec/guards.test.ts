import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { executionConfigFromEnv, assessExitGates, type ExitGateInput } from "../../src/exec/guards.js";
import { parseRiskPolicy } from "../../src/risk/policy.js";
import { replayScenario, scenarioSchema } from "../../src/replay/replay.js";

const policy = parseRiskPolicy(
  JSON.parse(await readFile(new URL("../../config/policy.json", import.meta.url), "utf8")) as unknown,
);
const scenario = scenarioSchema.parse(
  JSON.parse(await readFile(new URL("../../scenarios/slow-rug.json", import.meta.url), "utf8")) as unknown,
);
const report = replayScenario(scenario, policy).find((event) => event.verdict === "EXIT")!
  .report;
const now = Date.parse("2026-12-06T12:00:00.000Z");
const config = {
  executeLive: true,
  jupiterApiKey: "test-jupiter-key",
  rpcUrl: "https://rpc.example.test",
  walletPubkey: "11111111111111111111111111111111",
  maxTradeUsd: 5,
  maxImpactPct: 3,
  maxSlippageBps: 300,
  cooldownHours: 6,
  maxTradesPerDay: 2,
  stopFile: "STOP",
};

function input(overrides: Partial<ExitGateInput> = {}): ExitGateInput {
  return {
    report,
    mint: scenario.tokenAddress,
    holdsMint: true,
    tradeSizeUsd: 4,
    impactPct: 1,
    slippageBps: 100,
    config,
    state: { trades: [] },
    now,
    stopFileExists: false,
    ...overrides,
  };
}

function failedGate(value: ExitGateInput, name: string): void {
  expect(assessExitGates(value).find((check) => check.name === name)?.passed).toBe(false);
}

describe("execution policy gates", () => {
  it("names all missing execution configuration and validates numeric values", () => {
    expect(() => executionConfigFromEnv({})).toThrow(
      /JUPITER_API_KEY, SOLANA_RPC_URL, AGENT_WALLET_PUBKEY/,
    );
    expect(() => executionConfigFromEnv({
      JUPITER_API_KEY: "key",
      SOLANA_RPC_URL: "https://rpc.example.test",
      AGENT_WALLET_PUBKEY: "wallet",
      EXECUTE_LIVE: "true",
      MAX_TRADE_USD: "NaN",
      MAX_IMPACT_PCT: "3",
      MAX_SLIPPAGE_BPS: "300",
      EXIT_COOLDOWN_HOURS: "6",
      MAX_TRADES_PER_DAY: "2",
    })).toThrow(/maxTradeUsd/);
    expect(() => executionConfigFromEnv({
      JUPITER_API_KEY: "key",
      SOLANA_RPC_URL: "https://rpc.example.test",
      AGENT_WALLET_PUBKEY: "11111111111111111111111111111111",
      EXECUTE_LIVE: "true",
      MAX_TRADE_USD: "5",
      MAX_IMPACT_PCT: "Infinity",
      MAX_SLIPPAGE_BPS: "300",
      EXIT_COOLDOWN_HOURS: "6",
      MAX_TRADES_PER_DAY: "2",
    })).toThrow(/maxImpactPct/);
  });

  it("refuses a non-EXIT verdict and disabled live mode", () => {
    failedGate(input({ report: { ...report, verdict: "WATCH" } }), "risk verdict is EXIT");
    failedGate(input({ config: { ...config, executeLive: false } }), "live execution enabled");
  });

  it("refuses missing holdings and trade sizes over the configured maximum", () => {
    failedGate(input({ holdsMint: false }), "wallet holds mint");
    failedGate(input({ tradeSizeUsd: 5.01 }), "trade size within MAX_TRADE_USD");
  });

  it("refuses excessive impact and slippage", () => {
    failedGate(input({ impactPct: 3.01 }), "price impact within MAX_IMPACT_PCT");
    failedGate(input({ slippageBps: 301 }), "slippage within MAX_SLIPPAGE_BPS");
  });

  it("refuses an active cooldown, a full daily limit, and a STOP file", () => {
    const recent = new Date(now - 60 * 60 * 1000).toISOString();
    failedGate(input({ state: { trades: [{ mint: scenario.tokenAddress, executedAt: recent, signature: "sig" }] } }), "mint cooldown elapsed");
    failedGate(input({ state: { trades: [0, 1].map((index) => ({
      mint: `mint-${index}`,
      executedAt: new Date(now - 60_000).toISOString(),
      signature: `sig-${index}`,
    })) } }), "daily trade limit not reached");
    failedGate(input({ stopFileExists: true }), "STOP file absent");
  });
});
