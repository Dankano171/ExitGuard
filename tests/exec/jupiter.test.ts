import { Connection } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { buildExitTx, finalizeExitTx, quoteExit, simulateTx, USDC_MINT } from "../../src/exec/jupiter.js";
import { executionConfigFromEnv, type ExecutionConfig } from "../../src/exec/guards.js";

const key = "do-not-log-jupiter-key";
const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const config = { jupiterApiKey: key } satisfies Pick<ExecutionConfig, "jupiterApiKey">;

const quoteBody = {
  inputMint: mint,
  outputMint: USDC_MINT,
  inAmount: "1000000",
  outAmount: "1500000",
  outUsdValue: 1.5,
  priceImpact: -0.2,
  slippageBps: 100,
  routePlan: [{ swapInfo: { label: "Raydium" } }],
};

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
    expect(quote.routeSummary).toEqual(["Raydium"]);
    expect(quote.evidence.every((item) => item.paramsWithoutKey !== undefined)).toBe(true);
    expect(JSON.stringify(quote)).not.toContain(key);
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

  it("rejects an invalid slippage limit before making a request", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(quoteExit(mint, "1000000", 10_001, config, fetchImpl))
      .rejects.toThrow(/Slippage must be an integer/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("builds and size-checks a V0 transaction from the documented response fields", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      inputMint: mint,
      outputMint: USDC_MINT,
      inAmount: "1000000",
      outAmount: "1400000",
      slippageBps: 100,
      priceImpactPct: "-0.012",
      routePlan: [{ swapInfo: { label: "Raydium" } }],
      computeBudgetInstructions: [],
      setupInstructions: [],
      swapInstruction: {
        programId: "11111111111111111111111111111111",
        accounts: [],
        data: "",
      },
      cleanupInstruction: null,
      otherInstructions: [],
      addressesByLookupTableAddress: null,
      blockhashWithMetadata: {
        blockhash: Array.from({ length: 32 }, () => 0),
        lastValidBlockHeight: 100,
      },
    }));
    const quote = await quoteExit(mint, "1000000", 100, config, async () =>
      Response.json(quoteBody)
    );
    const built = await buildExitTx(
      quote,
      "11111111111111111111111111111111",
      config,
      fetchImpl,
    );

    expect(built.impactPct).toBe(1.2);
    expect(built.tradeSizeUsd).toBe(1.5);
    expect(built.slippageBps).toBe(100);
    expect(built.transaction.serialize().byteLength).toBeLessThanOrEqual(1232);
    expect(built.evidence.some((item) => item.jsonPointer === "/priceImpactPct")).toBe(true);
    expect(finalizeExitTx(built, 100_000).transaction).toBeDefined();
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
      async () => Response.json({
        inputMint: mint,
        outputMint: USDC_MINT,
        inAmount: "1000000",
        outAmount: "1000000",
        slippageBps: 100,
        priceImpactPct: "0",
        routePlan: [],
        computeBudgetInstructions: [],
        setupInstructions: [],
        swapInstruction: {
          programId: "11111111111111111111111111111111",
          accounts: [],
          data: "",
        },
        cleanupInstruction: null,
        otherInstructions: [],
        addressesByLookupTableAddress: null,
        blockhashWithMetadata: {
          blockhash: Array.from({ length: 32 }, () => 0),
          lastValidBlockHeight: 100,
        },
      }),
    );
    const result = await simulateTx(built.transaction, connection);

    expect(result.ok).toBe(true);
    expect(simulation).toHaveBeenCalledOnce();
  });
});
