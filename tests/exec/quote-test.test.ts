import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchReadOnlyQuote,
  formatReadOnlyQuoteOutput,
} from "../../src/exec/quote-test.js";
import { USDC_MINT } from "../../src/exec/jupiter.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const secret = "never-output-jupiter-secret";
const environmentKeys = [
  "JUPITER_API_KEY",
  "COINGECKO_BASE_URL",
  "COINGECKO_API_KEY",
  "COINGECKO_KEY_HEADER",
  "COINGECKO_MAX_REQUESTS",
  "COINGECKO_CREDIT_CAP",
  "EXECUTE_LIVE",
  "AGENT_WALLET_PUBKEY",
  "AGENT_WALLET_SECRET",
] as const;

beforeEach(() => {
  for (const name of environmentKeys) vi.stubEnv(name, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("read-only Jupiter quote test", () => {
  it("uses price decimals to size a requested USD amount and makes one quote request", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        [mint]: {
          usdPrice: 2,
          decimals: 6,
          blockId: 123,
          priceChange24h: 1.2,
          liquidity: 1_000_000,
          createdAt: "2025-01-01T00:00:00.000Z",
        },
      }))
      .mockResolvedValueOnce(Response.json({
        inputMint: mint,
        outputMint: USDC_MINT,
        inAmount: "5000000",
        outAmount: "9900000",
        priceImpact: -0.1,
        routePlan: [{
          swapInfo: {
            label: "Raydium",
            ammKey: "pool",
            inputMint: mint,
            outputMint: USDC_MINT,
            inAmount: "5000000",
            outAmount: "9900000",
          },
          percent: 100,
          bps: 10_000,
        }],
        router: "metis",
        mode: "manual",
        transaction: null,
      }));

    const result = await fetchReadOnlyQuote(mint, "10", secret, fetchImpl);
    const secondUrl = new URL(fetchImpl.mock.calls[1]![0].toString());
    const headers = new Headers(fetchImpl.mock.calls[0]![1]?.headers);

    expect(result.inputAmountRaw).toBe("5000000");
    expect(result.estimatedInputAmount).toBe("5");
    expect(result.requestCount).toBe(2);
    expect(result.priceImpact).toBe(-0.1);
    expect(result.routeSummary).toEqual(["Raydium"]);
    expect(secondUrl.pathname).toBe("/swap/v2/order");
    expect(secondUrl.searchParams.get("amount")).toBe("5000000");
    expect(secondUrl.searchParams.get("taker")).toBeNull();
    expect(headers.get("x-api-key")).toBe(secret);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("supports keyless, read-only quote requests without wallet configuration", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ [mint]: { usdPrice: 0.5, decimals: 9 } }))
      .mockResolvedValueOnce(Response.json({
        inputMint: mint,
        outputMint: USDC_MINT,
        inAmount: "20000000000",
        outAmount: "9800000",
        priceImpact: 0.2,
        routePlan: [],
      }));
    const result = await fetchReadOnlyQuote(mint, "10", undefined, fetchImpl);
    const options = fetchImpl.mock.calls[0]![1];

    expect(result.requestCount).toBe(2);
    expect(new Headers(options?.headers).has("x-api-key")).toBe(false);
    expect(options?.method).toBe("GET");
  });

  it("sends a stubbed Jupiter key only in the header and never in output or errors", async () => {
    const stubbedKey = "dummy-jupiter-key-never-print";
    vi.stubEnv("JUPITER_API_KEY", stubbedKey);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ [mint]: { usdPrice: 1, decimals: 6 } }))
      .mockResolvedValueOnce(Response.json({
        inputMint: mint,
        outputMint: USDC_MINT,
        inAmount: "10000000",
        outAmount: "9900000",
        priceImpact: -0.1,
        routePlan: [{ swapInfo: { label: "Raydium" } }],
      }));
    const result = await fetchReadOnlyQuote(mint, "10", undefined, fetchImpl);
    const output = formatReadOnlyQuoteOutput(result);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const [, options] of fetchImpl.mock.calls) {
      expect(new Headers(options?.headers).get("x-api-key")).toBe(stubbedKey);
    }
    expect(output).not.toContain(stubbedKey);
    expect(JSON.stringify(result)).not.toContain(stubbedKey);

    const failingFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(`upstream echoed ${stubbedKey}`, { status: 401 }),
    );
    const error = await fetchReadOnlyQuote(mint, "10", undefined, failingFetch)
      .catch((cause: unknown) => cause);
    const errorOutput = error instanceof Error ? error.message : String(error);
    expect(errorOutput).not.toContain(stubbedKey);
    expect(errorOutput).not.toContain("upstream echoed");
  });

  it("does not expose server error bodies or API key in surfaced errors", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("denied", { status: 401 }));
    const error = await fetchReadOnlyQuote(mint, "10", secret, fetchImpl)
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(secret);
    expect((error as Error).message).not.toContain("denied");
  });

  it("rejects amounts below token granularity and avoids a quote call", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ [mint]: { usdPrice: 1000, decimals: 0 } }));
    await expect(fetchReadOnlyQuote(mint, "0.01", undefined, fetchImpl))
      .rejects.toThrow(/below one raw token unit/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
