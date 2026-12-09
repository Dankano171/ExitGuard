import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeTopHolders } from "../../src/data/normalizers.js";
import { SnapshotStore } from "../../src/store/snapshot-store.js";
import { runWatchlistSimulations } from "../../scripts/simulate-watchlist.js";
import { parseRiskPolicy } from "../../src/risk/policy.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const apiKey = "jup_test_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const topHolderFixture = JSON.parse(
  await readFile(new URL("../../fixtures/top-holders.json", import.meta.url), "utf8"),
) as unknown;
const policy = parseRiskPolicy(JSON.parse(
  await readFile(new URL("../../config/policy.json", import.meta.url), "utf8"),
) as unknown);
let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

async function setup(mints = [mint]) {
  directory = await mkdtemp(join(tmpdir(), "exitguard-simulate-watchlist-"));
  const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
  const watchlistPath = join(directory, "watchlist.txt");
  const cacheDirectory = join(directory, "simulations");
  await writeFile(watchlistPath, `${mints.join("\n")}\n`, "utf8");
  const concentration = normalizeTopHolders(topHolderFixture, {
    endpoint: "/onchain/networks/solana/tokens/{token_address}/top_holders",
    paramsWithoutKey: { holders: "40" },
    fetchedAt: "2026-12-09T00:00:00.000Z",
  }, policy.excludedLabelTerms);
  for (const token of mints) await snapshotStore.appendConcentration(token, concentration);
  return { snapshotStore, watchlistPath, cacheDirectory };
}

function passingAttempt(input: {
  candidate: { address: string };
  amountRaw: string;
  clampedUsdValue: number;
}) {
  return {
    success: true,
    reason: null,
    clampedAmountRaw: input.amountRaw,
    clampedUsdValue: input.clampedUsdValue,
    unitsConsumed: 100_000,
    serializedByteLength: 900,
    outUsdValue: 4.9,
    priceImpactPct: "0.01",
    logLines: [
      `taker ${input.candidate.address}`,
      `key ${apiKey}`,
      "safe program log",
    ],
  };
}

describe("simulate:watchlist", () => {
  it("falls back from a failed first holder and stops at the first successful simulation", async () => {
    const setupOptions = await setup();
    const addresses: string[] = [];
    const result = await runWatchlistSimulations({
      ...setupOptions,
      policy,
      config: { maxTradeUsd: 5 },
      now: new Date("2026-12-09T01:00:00.000Z"),
      redactSecrets: [apiKey],
      dependencies: {
        readTokenDecimals: async () => 6,
        simulateCandidate: async (input) => {
          addresses.push(input.candidate.address);
          if (input.candidate.rank === 1) throw new Error("no route");
          return passingAttempt(input);
        },
      },
    });

    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({
      simulationVerdict: "PASS",
      verdict: "PASS",
      liveSendStatus: "LOCKED",
      attemptsMade: 2,
      reason: null,
      takerAddress: {
        first4: addresses[1]?.slice(0, 4),
        last4: addresses[1]?.slice(-4),
      },
    });
    expect(addresses).toHaveLength(2);
    expect(result.records[0]?.clampedUsdValue).toBeLessThanOrEqual(5);
    expect(JSON.stringify(result.records)).not.toContain(addresses[0]);
    expect(JSON.stringify(result.records)).not.toContain(addresses[1]);
    expect(JSON.stringify(result.records)).not.toContain(apiKey);
    expect(result.records[0]?.logLines).toEqual([
      "taker [redacted]",
      "key [redacted]",
      "safe program log",
    ]);
  });

  it("records all-fail results honestly without quote or wallet details", async () => {
    const setupOptions = await setup();
    const result = await runWatchlistSimulations({
      ...setupOptions,
      policy,
      config: { maxTradeUsd: 5 },
      now: new Date("2026-12-09T01:00:00.000Z"),
      dependencies: {
        readTokenDecimals: async () => 6,
        simulateCandidate: async () => {
          throw new Error("Jupiter /swap/v2/order returned errorCode; no usable quote was produced");
        },
      },
    });
    const record = result.records[0]!;
    const files = await readdir(setupOptions.cacheDirectory);
    const cached = await readFile(join(setupOptions.cacheDirectory, files[0]!), "utf8");

    expect(record).toMatchObject({
      simulationVerdict: "FAIL",
      verdict: "FAIL",
      reason: "no route",
      attemptsMade: 8,
      clampedAmountRaw: expect.any(String),
      clampedUsdValue: expect.any(Number),
      outUsdValue: null,
      takerAddress: { first4: expect.any(String), last4: expect.any(String) },
    });
    const fullWallets = topHolderFixture as {
      data: { attributes: { holders: Array<{ address: string }> } };
    };
    for (const holder of fullWallets.data.attributes.holders) {
      expect(cached).not.toContain(holder.address);
    }
    expect(cached).not.toContain(apiKey);
    expect(cached).not.toContain("outUsdValue\": 0");
  });

  it("skips a fresh cached result while the risk verdict is unchanged", async () => {
    const setupOptions = await setup();
    const dependencies = {
      readTokenDecimals: async () => 6,
      simulateCandidate: vi.fn(async (input) => {
        throw new Error(`no route for ${input.candidate.address}`);
      }),
    };
    const first = await runWatchlistSimulations({
      ...setupOptions,
      policy,
      config: { maxTradeUsd: 5 },
      now: new Date("2026-12-09T01:00:00.000Z"),
      dependencies,
    });
    const second = await runWatchlistSimulations({
      ...setupOptions,
      policy,
      config: { maxTradeUsd: 5 },
      now: new Date("2026-12-09T02:59:00.000Z"),
      dependencies,
    });

    expect(first.records[0]?.timestamp).toBe("2026-12-09T01:00:00.000Z");
    expect(second.records[0]?.timestamp).toBe(first.records[0]?.timestamp);
    expect(dependencies.simulateCandidate).toHaveBeenCalledTimes(8);
    expect(second.jupiterCalls).toBe(0);
    expect(second.rpcCalls).toBe(0);
  });

  it("enforces 40-call Jupiter and RPC budgets across the watchlist", async () => {
    const mints = Array.from({ length: 21 }, () =>
      Keypair.generate().publicKey.toBase58()
    );
    const setupOptions = await setup(mints);
    const simulateCandidate = vi.fn(async (input) => passingAttempt(input));
    const readTokenDecimals = vi.fn(async () => 6);
    const result = await runWatchlistSimulations({
      ...setupOptions,
      policy,
      config: { maxTradeUsd: 5 },
      now: new Date("2026-12-09T01:00:00.000Z"),
      dependencies: { readTokenDecimals, simulateCandidate },
    });

    expect(result.jupiterCalls).toBeLessThanOrEqual(40);
    expect(result.rpcCalls).toBeLessThanOrEqual(40);
    expect(simulateCandidate.mock.calls.length * 2).toBeLessThanOrEqual(40);
    expect(readTokenDecimals.mock.calls.length + simulateCandidate.mock.calls.length)
      .toBeLessThanOrEqual(40);
    expect(result.records).toHaveLength(21);
    expect(result.records.at(-1)?.reason).toBe("simulation call budget reached");
  });
});
