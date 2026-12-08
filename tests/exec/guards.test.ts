import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { executionConfigFromEnv, assessExitGates, type ExitGateInput } from "../../src/exec/guards.js";
import { quoteExit, USDC_MINT } from "../../src/exec/jupiter.js";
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
  maxComputeUnitPriceMicroLamports: 0,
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

  it("defaults the compute-unit-price cap to zero and rejects invalid caps", () => {
    const parsed = executionConfigFromEnv({
      JUPITER_API_KEY: "key",
      SOLANA_RPC_URL: "https://rpc.example.test",
      AGENT_WALLET_PUBKEY: "11111111111111111111111111111111",
      EXECUTE_LIVE: "false",
      MAX_TRADE_USD: "5",
      MAX_IMPACT_PCT: "3",
      MAX_SLIPPAGE_BPS: "300",
      EXIT_COOLDOWN_HOURS: "6",
      MAX_TRADES_PER_DAY: "2",
    });
    expect(parsed.maxComputeUnitPriceMicroLamports).toBe(0);
    expect(() => executionConfigFromEnv({
      JUPITER_API_KEY: "key",
      SOLANA_RPC_URL: "https://rpc.example.test",
      AGENT_WALLET_PUBKEY: "11111111111111111111111111111111",
      EXECUTE_LIVE: "false",
      MAX_TRADE_USD: "5",
      MAX_IMPACT_PCT: "3",
      MAX_SLIPPAGE_BPS: "300",
      MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS: "-1",
      EXIT_COOLDOWN_HOURS: "6",
      MAX_TRADES_PER_DAY: "2",
    })).toThrow(/maxComputeUnitPriceMicroLamports/);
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

  it("uses absolute percentage-point impact from a live-shaped Jupiter order quote", async () => {
    const liveShapedQuote = async (priceImpact: number) => quoteExit(
      scenario.tokenAddress,
      "1000000",
      100,
      { jupiterApiKey: "test-key" },
      async () => Response.json({
        inputMint: scenario.tokenAddress,
        outputMint: USDC_MINT,
        inAmount: "1000000",
        outAmount: "4000000",
        outUsdValue: 4,
        priceImpact,
        slippageBps: 100,
        routePlan: [{
          swapInfo: {
            ammKey: "test-pool",
            label: "Raydium",
            inputMint: scenario.tokenAddress,
            outputMint: USDC_MINT,
            inAmount: "1000000",
            outAmount: "4000000",
          },
          percent: 100,
          bps: 10_000,
        }],
        router: "metis",
        transaction: null,
      }),
    );

    const negativeWithinLimit = await liveShapedQuote(-1.2);
    expect(negativeWithinLimit.impactPct).toBe(1.2);
    expect(assessExitGates(input({ impactPct: negativeWithinLimit.impactPct }))
      .find((check) => check.name === "price impact within MAX_IMPACT_PCT")?.passed).toBe(true);

    for (const priceImpact of [-5, 5]) {
      const quote = await liveShapedQuote(priceImpact);
      failedGate(input({ impactPct: quote.impactPct }), "price impact within MAX_IMPACT_PCT");
    }
  });

  it.each([
    ["NaN", Number.NaN],
    ["undefined", undefined],
  ])("fails closed for %s impact", (_label, impactPct) => {
    failedGate(input({ impactPct }), "price impact within MAX_IMPACT_PCT");
  });

  it("fails closed when the impact field is missing", () => {
    const missingImpact = input();
    delete missingImpact.impactPct;
    failedGate(missingImpact, "price impact within MAX_IMPACT_PCT");
  });

  it("fails closed for missing, non-finite, zero, or negative trade size", () => {
    for (const tradeSizeUsd of [undefined, Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      failedGate(input({ tradeSizeUsd }), "trade size within MAX_TRADE_USD");
    }
  });

  it("fails closed for negative, fractional, missing, or non-finite slippage bps", () => {
    for (const slippageBps of [undefined, Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
      failedGate(input({ slippageBps }), "slippage within MAX_SLIPPAGE_BPS");
    }
  });

  it("fails closed when evaluation time or numeric policy limits are invalid", () => {
    failedGate(input({ now: Number.NaN }), "daily trade limit not reached");
    failedGate(input({ config: { ...config, maxTradeUsd: Number.POSITIVE_INFINITY } }), "trade size within MAX_TRADE_USD");
    failedGate(input({ config: { ...config, maxImpactPct: Number.NaN } }), "price impact within MAX_IMPACT_PCT");
    failedGate(input({ config: { ...config, maxSlippageBps: -1 } }), "slippage within MAX_SLIPPAGE_BPS");
    failedGate(input({ config: { ...config, maxTradesPerDay: Number.NaN } }), "daily trade limit not reached");
    failedGate(input({ config: { ...config, cooldownHours: Number.NaN } }), "mint cooldown elapsed");
  });

  it("fails closed on malformed persisted trade timestamps", () => {
    const invalidState = {
      trades: [{ mint: scenario.tokenAddress, executedAt: "not-a-timestamp", signature: "sig" }],
    };
    failedGate(input({ state: invalidState }), "mint cooldown elapsed");
    failedGate(input({ state: invalidState }), "daily trade limit not reached");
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
