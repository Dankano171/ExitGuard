import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeExit } from "../../src/exec/execute.js";
import type { ExecutionConfig } from "../../src/exec/guards.js";
import type { BuiltExitTransaction, ExitQuote } from "../../src/exec/jupiter.js";
import { parseRiskPolicy } from "../../src/risk/policy.js";
import { replayScenario, scenarioSchema } from "../../src/replay/replay.js";
import { ExecutionStateStore } from "../../src/exec/state-store.js";

const policy = parseRiskPolicy(
  JSON.parse(await readFile(new URL("../../config/policy.json", import.meta.url), "utf8")) as unknown,
);
const scenario = scenarioSchema.parse(
  JSON.parse(await readFile(new URL("../../scenarios/slow-rug.json", import.meta.url), "utf8")) as unknown,
);
const report = replayScenario(scenario, policy).find((event) => event.verdict === "EXIT")!.report;
const now = new Date("2026-12-06T12:00:00.000Z");
const keypair = new PublicKey("11111111111111111111111111111111");
const transaction = new VersionedTransaction(
  new TransactionMessage({
    payerKey: keypair,
    recentBlockhash: keypair.toBase58(),
    instructions: [],
  }).compileToV0Message(),
);
const quote: ExitQuote = {
  mint: scenario.tokenAddress,
  amountRaw: "1",
  outAmountRaw: "1000000",
  router: "synthetic",
  tradeSizeUsd: 1,
  impactPct: 0.1,
  slippageBps: 100,
  routeSummary: ["mock"],
  endpoint: "synthetic:quote",
  fetchedAt: now.toISOString(),
  evidence: [],
};
const built: BuiltExitTransaction = {
  transaction,
  recentBlockhash: keypair.toBase58(),
  lastValidBlockHeight: 100,
  impactPct: 0.1,
  slippageBps: 100,
  tradeSizeUsd: 1,
  outAmountRaw: "1000000",
  priceImpactPct: "-0.001",
  computeUnitPriceMicroLamports: "0",
  routeSummary: ["mock"],
  evidence: [],
  instructions: [],
  lookupTables: [],
  payer: keypair,
};
const config: ExecutionConfig = {
  executeLive: false,
  jupiterApiKey: "mock",
  rpcUrl: "https://rpc.example.test",
  walletPubkey: keypair.toBase58(),
  maxTradeUsd: 5,
  maxImpactPct: 3,
  maxSlippageBps: 300,
  maxComputeUnitPriceMicroLamports: 0,
  cooldownHours: 6,
  maxTradesPerDay: 2,
  stopFile: join(tmpdir(), "exitguard-no-STOP-file"),
};
let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

function options(overrides: Partial<Parameters<typeof executeExit>[0]> = {}) {
  return {
    mint: scenario.tokenAddress,
    report,
    quote,
    built,
    simulation: { ok: true, error: null, unitsConsumed: 10 },
    holdsMint: true,
    config,
    state: { trades: [] },
    now,
    ...overrides,
  };
}

describe("executeExit", () => {
  it("never loads the secret or calls send in dry-run mode", async () => {
    const loadSecret = vi.fn(() => "should-not-be-read");
    const sendLive = vi.fn();
    const result = await executeExit(options({ loadSecret, sendLive }));

    expect(result.status).toBe("dry-run");
    expect(loadSecret).not.toHaveBeenCalled();
    expect(sendLive).not.toHaveBeenCalled();
  });

  it("refuses live execution when simulation failed", async () => {
    const sendLive = vi.fn();
    const result = await executeExit(options({
      config: { ...config, executeLive: true },
      simulation: { ok: false, error: "simulation failed", unitsConsumed: null },
      sendLive,
    }));
    expect(result.status).toBe("refused");
    expect(sendLive).not.toHaveBeenCalled();
  });

  it("still refuses live execution when the risk verdict is not EXIT", async () => {
    const sendLive = vi.fn();
    const result = await executeExit(options({
      report: { ...report, verdict: "WATCH" },
      config: { ...config, executeLive: true },
      loadSecret: () => "never-read",
      sendLive,
    }));

    expect(result.status).toBe("refused");
    expect(result.checks.find((check) => check.name === "risk verdict is EXIT")?.passed)
      .toBe(false);
    expect(sendLive).not.toHaveBeenCalled();
  });

  it("does not let a valid build impact mask an invalid or excessive order impact", async () => {
    for (const impactPct of [-5, Number.NaN]) {
      const result = await executeExit(options({
        config: { ...config, executeLive: true },
        quote: { ...quote, impactPct },
        loadSecret: () => "never-read",
        sendLive: vi.fn(),
      }));
      expect(result.status).toBe("refused");
      expect(result.checks.find((check) =>
        check.name === "price impact within MAX_IMPACT_PCT"
      )?.passed).toBe(false);
    }
  });

  it("checks the STOP file on disk and refuses before loading the secret", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-stop-"));
    const stopFile = join(directory, "STOP");
    await writeFile(stopFile, "paused");
    const loadSecret = vi.fn(() => "never-read");
    const sendLive = vi.fn();
    const result = await executeExit(options({
      config: { ...config, executeLive: true, stopFile },
      loadSecret,
      sendLive,
    }));

    expect(result.status).toBe("refused");
    expect(result.checks.find((check) => check.name === "STOP file absent")?.passed).toBe(false);
    expect(loadSecret).not.toHaveBeenCalled();
    expect(sendLive).not.toHaveBeenCalled();
  });

  it("names the missing wallet secret and does not send", async () => {
    const sendLive = vi.fn();
    await expect(executeExit(options({
      config: { ...config, executeLive: true },
      loadSecret: () => "",
      sendLive,
    }))).rejects.toThrow("Missing AGENT_WALLET_SECRET");
    expect(sendLive).not.toHaveBeenCalled();
  });

  it("redacts a wallet secret echoed by a failed live sender", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-secret-"));
    const secret = "this-wallet-secret-must-not-escape";
    const error = await executeExit(options({
      config: { ...config, executeLive: true },
      reportDirectory: directory,
      loadSecret: () => secret,
      sendLive: async () => {
        throw new Error(`RPC echoed ${secret}`);
      },
    })).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(secret);
  });

  it("records a confirmed exit and writes the full report before memo completion", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-live-mock-"));
    const stateStore = new ExecutionStateStore(join(directory, "state.json"));
    const sendLive = vi.fn(async (
      _built: BuiltExitTransaction,
      _secret: string,
      _memo: string,
      afterSwapConfirmed: (signature: string) => Promise<void>,
    ) => {
      await afterSwapConfirmed("mock-signature");
      return { signature: "mock-signature", memoSignature: "mock-memo-signature" };
    });
    const result = await executeExit(options({
      config: { ...config, executeLive: true },
      stateStore,
      reportDirectory: join(directory, "reports"),
      loadSecret: () => "never-logged",
      sendLive,
    }));

    expect(result.status).toBe("executed");
    expect(result.reportPath).toBeDefined();
    expect(result.memoSignature).toBe("mock-memo-signature");
    expect((await stateStore.read()).trades).toHaveLength(1);
  });
});
