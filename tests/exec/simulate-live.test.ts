import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Connection } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { quoteExit, buildExitTx } from "../../src/exec/jupiter.js";
import { simulateLiveExit } from "../../src/exec/simulate-live.js";
import { parseRiskPolicy } from "../../src/risk/policy.js";
import { replayScenario, scenarioSchema } from "../../src/replay/replay.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const quoteFixture = JSON.parse(readFileSync(
  new URL("../../fixtures/jupiter-order-simulation.json", import.meta.url),
  "utf8",
)) as unknown;
const buildFixture = JSON.parse(readFileSync(
  new URL("../../fixtures/jupiter-build-simulation.json", import.meta.url),
  "utf8",
)) as unknown;
const policy = parseRiskPolicy(JSON.parse(readFileSync(
  new URL("../../config/policy.json", import.meta.url),
  "utf8",
)) as unknown);
const scenario = scenarioSchema.parse(JSON.parse(readFileSync(
  new URL("../../scenarios/slow-rug.json", import.meta.url),
  "utf8",
)) as unknown);
const exitReport = replayScenario(scenario, policy)
  .find((event) => event.verdict === "EXIT")!.report;
const testKey = "fixture-jupiter-key";

const config = {
  executeLive: true,
  jupiterApiKey: testKey,
  rpcUrl: "https://rpc.example.test",
  walletPubkey: "11111111111111111111111111111111",
  maxTradeUsd: 5,
  maxImpactPct: 3,
  maxSlippageBps: 300,
  maxComputeUnitPriceMicroLamports: 0,
  cooldownHours: 6,
  maxTradesPerDay: 2,
  stopFile: join(tmpdir(), "exitguard-simulate-live-missing-STOP"),
};

describe("simulate-live", () => {
  it("uses recorded Jupiter fixtures, appends the memo, and only simulates unsigned transactions", async () => {
    const connection = new Connection(config.rpcUrl);
    const send = vi.spyOn(connection, "sendRawTransaction");
    const simulate = vi.spyOn(connection, "simulateTransaction")
      .mockResolvedValueOnce({
        context: { slot: 1 },
        value: { err: null, logs: [], accounts: null, unitsConsumed: 100_000, returnData: null },
      })
      .mockResolvedValueOnce({
        context: { slot: 2 },
        value: { err: null, logs: [], accounts: null, unitsConsumed: 110_000, returnData: null },
      });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(quoteFixture))
      .mockResolvedValueOnce(Response.json(buildFixture));
    const result = await simulateLiveExit({
      mint,
      report: { ...exitReport, tokenAddress: mint },
      config,
      connection,
      state: { trades: [] },
      now: new Date("2026-12-08T12:00:00.000Z"),
      dependencies: {
        readBalance: async () => 1_000_000n,
        quote: (token, amount, slippage, executionConfig) =>
          quoteExit(token, amount, slippage, executionConfig, fetchImpl),
        build: (quote, wallet, executionConfig) =>
          buildExitTx(quote, wallet, executionConfig, fetchImpl),
      },
    });

    expect(result.status).toBe("simulated");
    expect(result.built?.instructions.at(-1)?.programId.toBase58())
      .toBe("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
    expect(result.built?.computeUnitPriceMicroLamports).toBe("0");
    expect(result.simulation?.unitsConsumed).toBe(110_000);
    expect(result.evidenceHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.checks.find((check) =>
      check.name === "Solana RPC simulation succeeded with unitsConsumed"
    )?.passed).toBe(true);
    expect(result.checks.find((check) =>
      check.name === "live execution enabled"
    )?.passed).toBe(true);
    expect(simulate).toHaveBeenCalledTimes(2);
    expect(simulate.mock.calls[0]?.[1]).toEqual({
      sigVerify: false,
      replaceRecentBlockhash: true,
    });
    expect(simulate.mock.calls[1]?.[1]).toEqual({
      sigVerify: false,
      replaceRecentBlockhash: true,
    });
    expect(result.built?.transaction.signatures.every((signature) =>
      signature.every((byte) => byte === 0)
    )).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(testKey);
    expect(result.evidence.some((item) =>
      item.endpoint === "solana-rpc:simulateTransaction" &&
      item.rawValue === 110_000
    )).toBe(true);
  });

  it("stops before Jupiter or RPC simulation when the wallet has no balance", async () => {
    const connection = new Connection(config.rpcUrl);
    const simulate = vi.spyOn(connection, "simulateTransaction");
    const send = vi.spyOn(connection, "sendRawTransaction");
    const fetchImpl = vi.fn<typeof fetch>();
    const result = await simulateLiveExit({
      mint,
      report: { ...exitReport, tokenAddress: mint },
      config,
      connection,
      state: { trades: [] },
      dependencies: {
        readBalance: async () => 0n,
        quote: (token, amount, slippage, executionConfig) =>
          quoteExit(token, amount, slippage, executionConfig, fetchImpl),
      },
    });

    expect(result.status).toBe("blocked");
    expect(result.checks.find((check) => check.name === "wallet holds mint")?.passed).toBe(false);
    expect(result.checks.find((check) =>
      check.name === "Solana RPC simulation succeeded with unitsConsumed"
    )?.passed).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(simulate).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
