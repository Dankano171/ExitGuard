import { readFileSync } from "node:fs";
import {
  ComputeBudgetInstruction,
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  TransactionMessage,
} from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
  appendMemoInstruction,
  buildExitTx,
  finalizeExitTx,
  quoteExit,
  simulateTx,
} from "../../src/exec/jupiter.js";
import { executionConfigFromEnv, type ExecutionConfig } from "../../src/exec/guards.js";

const key = "do-not-log-jupiter-key";
const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const config = { jupiterApiKey: key } satisfies Pick<ExecutionConfig, "jupiterApiKey">;
const quoteBody = JSON.parse(readFileSync(
  new URL("../../fixtures/jupiter-order-simulation.json", import.meta.url),
  "utf8",
)) as unknown;
const buildBody = JSON.parse(readFileSync(
  new URL("../../fixtures/jupiter-build-simulation.json", import.meta.url),
  "utf8",
)) as unknown;

describe("Jupiter V2 exit requests", () => {
  it("quotes through the documented path and sends the key only in x-api-key", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(quoteBody),
    );
    const quote = await quoteExit(mint, "1000000", 100, config, fetchImpl);
    const [url, options] = fetchImpl.mock.calls[0]!;

    const requestUrl = new URL(url.toString());
    expect(requestUrl.origin).toBe("https://api.jup.ag");
    expect(requestUrl.pathname).toBe("/swap/v2/order");
    expect(requestUrl.searchParams.get("amount")).toBe("1000000");
    expect(requestUrl.searchParams.has("api-key")).toBe(false);
    expect(new Headers(options?.headers).get("x-api-key")).toBe(key);
    expect(quote.tradeSizeUsd).toBe(1.5);
    expect(quote.impactPct).toBe(0.2);
    expect(quote.router).toBe("metis");
    expect(quote.routeSummary).toEqual(["Raydium"]);
    expect(quote.evidence.every((item) => item.paramsWithoutKey !== undefined)).toBe(true);
    expect(JSON.stringify(quote)).not.toContain(key);
  });

  it("rejects order error codes and unexpected assembled transactions", async () => {
    for (const body of [
      { ...(quoteBody as object), errorCode: "NO_ROUTE" },
      { ...(quoteBody as object), transaction: "unexpected" },
    ]) {
      await expect(quoteExit(
        mint,
        "1000000",
        100,
        config,
        async () => Response.json(body),
      )).rejects.toThrow(/errorCode|transaction/);
    }
  });

  it("never exposes Jupiter's API key in request errors", async () => {
    const executionConfig = executionConfigFromEnv({
      JUPITER_API_KEY: key,
      SOLANA_RPC_URL: "https://rpc.example.test",
      AGENT_WALLET_PUBKEY: "11111111111111111111111111111111",
      EXECUTE_LIVE: "false",
      MAX_TRADE_USD: "5",
      MAX_IMPACT_PCT: "3",
      MAX_SLIPPAGE_BPS: "300",
      EXIT_COOLDOWN_HOURS: "6",
      MAX_TRADES_PER_DAY: "2",
    });
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error(`echo ${key}`));
    const error = await quoteExit(mint, "1000000", 100, executionConfig, fetchImpl)
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(key);
    expect(JSON.stringify(error)).not.toContain(key);
  });

  it("includes a truncated 400 response body for /order and /build with the key redacted", async () => {
    const responseBody = `bad request ${key} ${"x".repeat(600)}`;
    const expectedBody = responseBody.split(key).join("[REDACTED]").slice(0, 500);
    const errorResponse = () => new Response(responseBody, { status: 400 });
    const orderError = await quoteExit(
      mint,
      "1000000",
      100,
      config,
      async () => errorResponse(),
    ).catch((error: unknown) => error);

    expect(orderError).toBeInstanceOf(Error);
    expect((orderError as Error).message).toContain("HTTP 400");
    expect((orderError as Error).message).toContain(expectedBody);
    expect((orderError as Error).message).not.toContain(key);
    expect((orderError as Error).message).not.toContain("x-api-key");

    const quote = await quoteExit(mint, "1000000", 100, config, async () =>
      Response.json(quoteBody)
    );
    const buildError = await buildExitTx(
      quote,
      "11111111111111111111111111111111",
      config,
      async () => errorResponse(),
    ).catch((error: unknown) => error);

    expect(buildError).toBeInstanceOf(Error);
    expect((buildError as Error).message).toContain("HTTP 400");
    expect((buildError as Error).message).toContain(expectedBody);
    expect((buildError as Error).message).not.toContain(key);
    expect((buildError as Error).message).not.toContain("x-api-key");
  });

  it("rejects an invalid slippage limit before making a request", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(quoteExit(mint, "1000000", 10_001, config, fetchImpl))
      .rejects.toThrow(/Slippage must be an integer/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("builds and size-checks a V0 transaction from the documented response fields", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json(buildBody));
    const holderWallet = new PublicKey(Buffer.alloc(32, 7)).toBase58();
    const quote = await quoteExit(mint, "1000000", 100, config, async () =>
      Response.json(quoteBody)
    );
    const built = await buildExitTx(
      quote,
      holderWallet,
      config,
      fetchImpl,
    );

    expect(built.impactPct).toBe(1.2);
    expect(built.tradeSizeUsd).toBe(1.5);
    expect(built.slippageBps).toBe(100);
    expect(built.outAmountRaw).toBe("1400000");
    expect(built.priceImpactPct).toBe("-0.012");
    expect(built.computeUnitPriceMicroLamports).toBe("0");
    expect(new URL(fetchImpl.mock.calls[0]![0].toString()).searchParams.get("transactionVersion")).toBe("0");
    expect(built.transaction.serialize().byteLength).toBeLessThanOrEqual(1232);
    expect(built.evidence.some((item) => item.jsonPointer === "/priceImpactPct")).toBe(true);
    const finalized = finalizeExitTx(built, 100_000);
    const finalizedInstructions = TransactionMessage.decompile(finalized.transaction.message, {
      addressLookupTableAccounts: built.lookupTables,
    }).instructions;
    const unitLimitInstruction = finalizedInstructions.find((instruction) =>
      instruction.programId.equals(ComputeBudgetProgram.programId) &&
      ComputeBudgetInstruction.decodeInstructionType(instruction) === "SetComputeUnitLimit"
    );
    expect(unitLimitInstruction).toBeDefined();
    expect(ComputeBudgetInstruction.decodeSetComputeUnitLimit(unitLimitInstruction!).units)
      .toBe(120_000);
    const cappedUnits = finalizeExitTx(built, 2_000_000);
    const cappedInstructions = TransactionMessage.decompile(cappedUnits.transaction.message, {
      addressLookupTableAccounts: built.lookupTables,
    }).instructions;
    const cappedLimit = cappedInstructions.find((instruction) =>
      instruction.programId.equals(ComputeBudgetProgram.programId) &&
      ComputeBudgetInstruction.decodeInstructionType(instruction) === "SetComputeUnitLimit"
    );
    expect(ComputeBudgetInstruction.decodeSetComputeUnitLimit(cappedLimit!).units)
      .toBe(1_400_000);
    expect(() => finalizeExitTx(built, Number.NaN)).toThrow(/invalid unitsConsumed/);

    const capped = await buildExitTx(
      quote,
      "11111111111111111111111111111111",
      { ...config, maxComputeUnitPriceMicroLamports: 1_000 },
      async () => Response.json(buildBody),
    );
    expect(capped.computeUnitPriceMicroLamports).toBe("1000");

    const reducedAccountsFetch = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(buildBody),
    );
    await buildExitTx(
      quote,
      holderWallet,
      config,
      reducedAccountsFetch,
      { maxAccounts: 32 },
    );
    expect(
      new URL(reducedAccountsFetch.mock.calls[0]![0].toString()).searchParams.get("maxAccounts"),
    ).toBe("32");

    const invalidCapFetch = vi.fn<typeof fetch>();
    await expect(buildExitTx(
      quote,
      "11111111111111111111111111111111",
      { ...config, maxComputeUnitPriceMicroLamports: -1 },
      invalidCapFetch,
    )).rejects.toThrow(/Maximum compute unit price/);
    expect(invalidCapFetch).not.toHaveBeenCalled();

    const invalidAccountsFetch = vi.fn<typeof fetch>();
    await expect(buildExitTx(
      quote,
      holderWallet,
      config,
      invalidAccountsFetch,
      { maxAccounts: 65 },
    )).rejects.toThrow(/maxAccounts must be an integer from 1 to 64/);
    expect(invalidAccountsFetch).not.toHaveBeenCalled();
  });

  it("rejects an oversized recorded build before Solana serialization overflows", async () => {
    const quote = await quoteExit(mint, "1000000", 100, config, async () =>
      Response.json(quoteBody)
    );
    const recordedBuild = buildBody as Record<string, unknown>;
    const recordedSwap = recordedBuild.swapInstruction as Record<string, unknown>;
    const oversizedBuild = {
      ...recordedBuild,
      swapInstruction: {
        ...recordedSwap,
        data: Buffer.alloc(1300).toString("base64"),
      },
    };
    const holderWallet = new PublicKey(Buffer.alloc(32, 7)).toBase58();

    await expect(buildExitTx(
      quote,
      holderWallet,
      config,
      async () => Response.json(oversizedBuild),
    )).rejects.toThrow("Built exit transaction exceeds Solana's 1232-byte transaction limit");
  });

  it("appends a bounded Memo instruction to the unsigned built transaction", async () => {
    const quote = await quoteExit(mint, "1000000", 100, config, async () =>
      Response.json(quoteBody)
    );
    const built = await buildExitTx(
      quote,
      "11111111111111111111111111111111",
      config,
      async () => Response.json(buildBody),
    );
    const withMemo = appendMemoInstruction(built, "ExitGuard\nsha256=fixture");

    expect(withMemo.instructions.at(-1)?.programId.toBase58())
      .toBe("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
    expect(withMemo.transaction.signatures.every((signature) =>
      signature.every((byte) => byte === 0)
    )).toBe(true);
    expect(() => appendMemoInstruction(built, "x".repeat(566))).not.toThrow();
    expect(() => appendMemoInstruction(built, "x".repeat(567)))
      .toThrow(/566-byte/);
  });

  it("reports simulation success without sending", async () => {
    const connection = new Connection("https://rpc.example.test");
    const simulation = vi.spyOn(connection, "simulateTransaction").mockResolvedValue({
      context: { slot: 1 },
      value: {
        err: null,
        logs: [],
        accounts: null,
        unitsConsumed: 10,
        returnData: null,
      },
    });
    const built = await buildExitTx(
      {
        mint,
        amountRaw: "1000000",
        outAmountRaw: "1000000",
        router: "metis",
        tradeSizeUsd: 1,
        impactPct: 0,
        slippageBps: 100,
        routeSummary: [],
        endpoint: "/swap/v2/order",
        fetchedAt: new Date().toISOString(),
        evidence: [],
      },
      "11111111111111111111111111111111",
      config,
      async () => Response.json(buildBody),
    );
    const result = await simulateTx(built.transaction, connection);

    expect(result.ok).toBe(true);
    expect(simulation).toHaveBeenCalledOnce();
    expect(simulation).toHaveBeenCalledWith(built.transaction, {
      sigVerify: false,
      replaceRecentBlockhash: true,
    });
  });
});
