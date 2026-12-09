import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Connection } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { quoteExit, buildExitTx } from "../../src/exec/jupiter.js";
import {
  createLiveSimulationRecord,
  simulateLiveExit,
} from "../../src/exec/simulate-live.js";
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

function reportWithPrice(priceUsd: number): typeof exitReport {
  const price = exitReport.priceUsd;
  if (!price) throw new Error("Replay report fixture has no token price evidence");
  return {
    ...exitReport,
    tokenAddress: mint,
    priceUsd: {
      ...price,
      value: priceUsd,
      evidence: price.evidence.map((item) => ({ ...item, rawValue: priceUsd })),
    },
  };
}

function buildFixtureWithDataSize(byteLength: number): unknown {
  const fixture = buildFixture as Record<string, unknown>;
  const swapInstruction = fixture.swapInstruction as Record<string, unknown>;
  return {
    ...fixture,
    swapInstruction: {
      ...swapInstruction,
      data: Buffer.alloc(byteLength).toString("base64"),
    },
  };
}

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
        value: {
          err: null,
          logs: ["first", "second", `taker ${config.walletPubkey}`, "fourth", "fifth", "sixth"],
          accounts: null,
          unitsConsumed: 100_000,
          returnData: null,
        },
      })
      .mockResolvedValueOnce({
        context: { slot: 2 },
        value: {
          err: null,
          logs: [
            "one",
            "two",
            `taker ${config.walletPubkey}`,
            "four",
            "five",
            "six",
          ],
          accounts: null,
          unitsConsumed: 110_000,
          returnData: null,
        },
      });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(quoteFixture))
      .mockResolvedValueOnce(Response.json(buildFixture));
    const result = await simulateLiveExit({
      mint,
      report: reportWithPrice(1),
      config,
      connection,
      state: { trades: [] },
      now: new Date("2026-12-08T12:00:00.000Z"),
      dependencies: {
        readBalance: async () => 1_000_000n,
        readTokenDecimals: async () => 6,
        quote: (token, amount, slippage, executionConfig) =>
          quoteExit(token, amount, slippage, executionConfig, fetchImpl),
        build: (quote, wallet, executionConfig, _fetch, buildOptions) =>
          buildExitTx(quote, wallet, executionConfig, fetchImpl, buildOptions),
      },
    });

    expect(result.status).toBe("simulated");
    expect(result.built?.instructions.at(-1)?.programId.toBase58())
      .toBe("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
    const memo = result.built?.instructions.at(-1)?.data.toString("utf8") ?? "";
    expect(memo).toMatch(/^0\.1\.0\|Dfh5DzRg\|EXIT\|[a-f0-9]{64}$/);
    expect(Buffer.byteLength(memo, "utf8")).toBeLessThanOrEqual(160);
    expect(result.built?.computeUnitPriceMicroLamports).toBe("0");
    expect(result.simulation?.unitsConsumed).toBe(110_000);
    expect(result.memoSeparate).toBe(false);
    expect(result.transactionSizeBytes).toBe(result.built?.transaction.serialize().byteLength);
    expect(result.evidenceHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.checks.find((check) =>
      check.name === "Solana RPC simulation succeeded with unitsConsumed"
    )?.passed).toBe(true);
    expect(result.checks.some((check) =>
      check.name === "live execution enabled"
    )).toBe(false);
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

    const record = createLiveSimulationRecord(
      mint,
      "2026-12-08T12:00:00.000Z",
      config,
      result,
    );
    expect(record).toMatchObject({
      mint,
      timestamp: "2026-12-08T12:00:00.000Z",
      simulationVerdict: "PASS",
      liveSendStatus: "ENABLED",
      riskVerdictInformational: "EXIT",
      clampedAmountRaw: "1000000",
      clampedUsdValue: 1,
      unitsConsumed: 110_000,
      serializedByteLength: result.transactionSizeBytes,
      outUsdValue: 1.5,
      priceImpactPct: "-0.012",
      logLines: ["one", "two", "taker [redacted]", "four", "five"],
      takerAddress: { first4: "1111", last4: "1111" },
    });
    expect(record.gateResults.length).toBe(result.checks.length);
    expect(record.gateResults.some((check) =>
      check.name === "risk verdict is EXIT"
    )).toBe(false);
    expect(JSON.stringify(record)).not.toContain(config.walletPubkey);

    const lockedRecord = createLiveSimulationRecord(
      mint,
      "2026-12-08T12:00:00.000Z",
      { ...config, executeLive: false },
      {
        ...result,
        checks: result.checks.map((check) =>
          check.name === "live execution enabled" ? { ...check, passed: false } : check
        ),
      },
    );
    expect(lockedRecord.simulationVerdict).toBe("PASS");
    expect(lockedRecord.liveSendStatus).toBe("LOCKED");
    expect(lockedRecord.gateResults.some((check) =>
      check.name === "live execution enabled"
    )).toBe(false);
  });

  it("stops before Jupiter or RPC simulation when the wallet has no balance", async () => {
    const connection = new Connection(config.rpcUrl);
    const simulate = vi.spyOn(connection, "simulateTransaction");
    const send = vi.spyOn(connection, "sendRawTransaction");
    const fetchImpl = vi.fn<typeof fetch>();
    const result = await simulateLiveExit({
      mint,
      report: reportWithPrice(1),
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

  it.each([
    {
      label: "err is null and units are positive",
      finalSimulation: { ok: true, error: null, unitsConsumed: 110_000 },
      expected: true,
    },
    {
      label: "err is set",
      finalSimulation: {
        ok: false,
        error: { InstructionError: [0, "Custom"] },
        unitsConsumed: 110_000,
      },
      expected: false,
    },
    {
      label: "units are zero",
      finalSimulation: { ok: true, error: null, unitsConsumed: 0 },
      expected: false,
    },
  ])("simulation gate requires $label", async ({ finalSimulation, expected }) => {
    const connection = new Connection(config.rpcUrl);
    let simulationCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(quoteFixture))
      .mockResolvedValueOnce(Response.json(buildFixture));
    const result = await simulateLiveExit({
      mint,
      report: reportWithPrice(1),
      config,
      connection,
      state: { trades: [] },
      dependencies: {
        readBalance: async () => 1_000_000n,
        readTokenDecimals: async () => 6,
        quote: (token, amount, slippage, executionConfig) =>
          quoteExit(token, amount, slippage, executionConfig, fetchImpl),
        build: (quote, wallet, executionConfig, _fetch, buildOptions) =>
          buildExitTx(quote, wallet, executionConfig, fetchImpl, buildOptions),
        simulate: async () => {
          simulationCalls += 1;
          return simulationCalls === 1
            ? { ok: true, error: null, unitsConsumed: 100_000 }
            : finalSimulation;
        },
      },
    });

    expect(result.checks.find((check) =>
      check.name === "Solana RPC simulation succeeded with unitsConsumed"
    )?.passed).toBe(expected);
    expect(result.status).toBe(expected ? "simulated" : "blocked");
  });

  it("clamps the Jupiter input amount to MAX_TRADE_USD using the CoinGecko price", async () => {
    const cappedAmountRaw = "10000000";
    const quote = {
      ...(quoteFixture as Record<string, unknown>),
      inAmount: cappedAmountRaw,
      outAmount: "4900000",
      outUsdValue: 4.9,
    };
    const build = {
      ...(buildFixture as Record<string, unknown>),
      inAmount: cappedAmountRaw,
      outAmount: "4900000",
    };
    const connection = new Connection(config.rpcUrl);
    vi.spyOn(connection, "simulateTransaction").mockResolvedValue({
      context: { slot: 1 },
      value: { err: null, logs: [], accounts: null, unitsConsumed: 100_000, returnData: null },
    });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(quote))
      .mockResolvedValueOnce(Response.json(build));
    const result = await simulateLiveExit({
      mint,
      report: reportWithPrice(0.5),
      config,
      connection,
      state: { trades: [] },
      dependencies: {
        readBalance: async () => 20_000_000n,
        readTokenDecimals: async () => 6,
        quote: (token, amount, slippage, executionConfig) =>
          quoteExit(token, amount, slippage, executionConfig, fetchImpl),
        build: (exitQuote, wallet, executionConfig, _fetch, buildOptions) =>
          buildExitTx(exitQuote, wallet, executionConfig, fetchImpl, buildOptions),
      },
    });

    expect(result.clampedAmountRaw).toBe(cappedAmountRaw);
    expect(result.clampedUsdValue).toBe(5);
    expect(new URL(fetchImpl.mock.calls[0]![0].toString()).searchParams.get("amount"))
      .toBe(cappedAmountRaw);
    expect(result.checks.find((check) =>
      check.name === "trade size within MAX_TRADE_USD"
    )).toMatchObject({ passed: true, actual: 5, limit: 5 });
  });

  it("floors the input then reduces it when the quoted USD value is 5.002797", async () => {
    const cappedAmountRaw = "10000000";
    const connection = new Connection(config.rpcUrl);
    vi.spyOn(connection, "simulateTransaction").mockResolvedValue({
      context: { slot: 1 },
      value: { err: null, logs: [], accounts: null, unitsConsumed: 100_000, returnData: null },
    });
    const amounts: string[] = [];
    const quoteFetch = vi.fn<typeof fetch>(async (input) => {
      const requestUrl = new URL(input.toString());
      const amount = requestUrl.searchParams.get("amount") ?? "";
      amounts.push(amount);
      return Response.json({
        ...(quoteFixture as Record<string, unknown>),
        inAmount: amount,
        outAmount: amount === cappedAmountRaw ? "5002797" : "4950000",
        outUsdValue: amount === cappedAmountRaw ? 5.002797 : 4.95,
      });
    });
    const buildFetch = vi.fn<typeof fetch>(async (input) => {
      const requestUrl = new URL(input.toString());
      const amount = requestUrl.searchParams.get("amount") ?? "";
      return Response.json({
        ...(buildFixture as Record<string, unknown>),
        inAmount: amount,
        outAmount: amount === cappedAmountRaw ? "5002797" : "4950000",
      });
    });
    const result = await simulateLiveExit({
      mint,
      report: { ...reportWithPrice(0.5), verdict: "WATCH" },
      config,
      connection,
      state: { trades: [] },
      dependencies: {
        readBalance: async () => 20_000_000n,
        readTokenDecimals: async () => 6,
        quote: (token, amount, slippage, executionConfig) =>
          quoteExit(token, amount, slippage, executionConfig, quoteFetch),
        build: (exitQuote, wallet, executionConfig, _fetch, buildOptions) =>
          buildExitTx(exitQuote, wallet, executionConfig, buildFetch, buildOptions),
      },
    });
    const record = createLiveSimulationRecord(
      mint,
      "2026-12-08T12:00:00.000Z",
      config,
      result,
    );

    expect(amounts).toEqual(["10000000", "9900000"]);
    expect(result.quote?.tradeSizeUsd).toBe(4.95);
    expect(result.clampedAmountRaw).toBe("9900000");
    expect(result.clampedUsdValue).toBeLessThanOrEqual(config.maxTradeUsd);
    expect(record.riskVerdictInformational).toBe("WATCH");
    expect(record.simulationVerdict).toBe("PASS");
    expect(record.liveSendStatus).toBe("BLOCKED");
    expect(result.checks.some((check) => check.name === "risk verdict is EXIT")).toBe(false);
  });

  it("fails closed when the CoinGecko token price is missing", async () => {
    const reportWithoutPrice = { ...reportWithPrice(1) };
    delete reportWithoutPrice.priceUsd;
    await expect(simulateLiveExit({
      mint,
      report: reportWithoutPrice,
      config,
      connection: new Connection(config.rpcUrl),
      state: { trades: [] },
    })).rejects.toThrow("CoinGecko token price is missing or invalid");
  });

  it("retries with a lower build maxAccounts and falls back to a separate memo transaction", async () => {
    const connection = new Connection(config.rpcUrl);
    const simulate = vi.spyOn(connection, "simulateTransaction")
      .mockResolvedValue({
        context: { slot: 1 },
        value: { err: null, logs: [], accounts: null, unitsConsumed: 100_000, returnData: null },
      });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(quoteFixture))
      .mockResolvedValueOnce(Response.json(buildFixtureWithDataSize(1000)))
      .mockResolvedValueOnce(Response.json(quoteFixture))
      .mockResolvedValueOnce(Response.json(buildFixtureWithDataSize(1000)));
    const result = await simulateLiveExit({
      mint,
      report: reportWithPrice(1),
      config,
      connection,
      state: { trades: [] },
      dependencies: {
        readBalance: async () => 1_000_000n,
        readTokenDecimals: async () => 6,
        quote: (token, amount, slippage, executionConfig) =>
          quoteExit(token, amount, slippage, executionConfig, fetchImpl),
        build: (quote, wallet, executionConfig, _fetch, buildOptions) =>
          buildExitTx(quote, wallet, executionConfig, fetchImpl, buildOptions),
      },
    });

    expect(result.status).toBe("simulated");
    expect(result.memoSeparate).toBe(true);
    expect(result.memoSimulation?.ok).toBe(true);
    expect(result.memoTransactionSizeBytes).toBeDefined();
    expect(result.transactionSizeBytes).toBeLessThanOrEqual(1232);
    expect(result.built?.instructions.at(-1)?.programId.toBase58())
      .not.toBe("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
    expect(simulate).toHaveBeenCalledTimes(3);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(new URL(fetchImpl.mock.calls[0]![0].toString()).pathname).toBe("/swap/v2/order");
    expect(new URL(fetchImpl.mock.calls[2]![0].toString()).pathname).toBe("/swap/v2/order");
    expect(new URL(fetchImpl.mock.calls[2]![0].toString()).searchParams.has("maxAccounts"))
      .toBe(false);
    expect(new URL(fetchImpl.mock.calls[3]![0].toString()).searchParams.get("maxAccounts"))
      .toBe("32");
    expect(result.evidence.some((item) =>
      item.endpoint === "internal:solana-transaction-size" &&
      item.paramsWithoutKey.kind === "memo-only" &&
      item.rawValue === result.memoTransactionSizeBytes
    )).toBe(true);
  });

  it("fails closed if the reduced-account swap still exceeds Solana's transaction limit", async () => {
    const connection = new Connection(config.rpcUrl);
    const simulate = vi.spyOn(connection, "simulateTransaction");
    const oversizedBuild = buildFixtureWithDataSize(1300);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(quoteFixture))
      .mockResolvedValueOnce(Response.json(oversizedBuild))
      .mockResolvedValueOnce(Response.json(quoteFixture))
      .mockResolvedValueOnce(Response.json(oversizedBuild));

    await expect(simulateLiveExit({
      mint,
      report: reportWithPrice(1),
      config,
      connection,
      state: { trades: [] },
      dependencies: {
        readBalance: async () => 1_000_000n,
        readTokenDecimals: async () => 6,
        quote: (token, amount, slippage, executionConfig) =>
          quoteExit(token, amount, slippage, executionConfig, fetchImpl),
        build: (quote, wallet, executionConfig, _fetch, buildOptions) =>
          buildExitTx(quote, wallet, executionConfig, fetchImpl, buildOptions),
      },
    })).rejects.toThrow("Built exit transaction exceeds Solana's 1232-byte transaction limit");

    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(new URL(fetchImpl.mock.calls[3]![0].toString()).searchParams.get("maxAccounts"))
      .toBe("32");
    expect(simulate).not.toHaveBeenCalled();
  });
});
