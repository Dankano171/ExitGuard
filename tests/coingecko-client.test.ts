import { describe, expect, it, vi } from "vitest";
import { CoinGeckoClient } from "../src/coingecko/client.js";

const apiKey = "test-secret-api-key";

function clientWith(
  fetchImpl: typeof fetch,
  logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
): CoinGeckoClient {
  return new CoinGeckoClient({
    baseUrl: "https://example.test/api/v3",
    apiKey,
    keyHeader: "x-cg-pro-api-key",
    maxRequests: 10,
    fetchImpl,
    logger,
    retryBaseMs: 0,
  });
}

describe("CoinGeckoClient", () => {
  it("counts network attempts and caches the result by URL", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('{"ok":true}', { status: 200 }),
    );
    const client = clientWith(fetchImpl);

    const first = await client.get("/coins/markets", { vs_currency: "usd" });
    const second = await client.get("coins/markets", { vs_currency: "usd" });

    expect(first.body).toEqual({ ok: true });
    expect(second.body).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(client.requestsMade).toBe(1);
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toMatchObject({
      "x-cg-pro-api-key": apiKey,
    });
  });

  it("retries 429 and server errors with exponential backoff", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
    const client = clientWith(fetchImpl);

    const result = await client.get("/probe");

    expect(result.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(client.requestsMade).toBe(2);
  });

  it("never includes the API key in logs, surfaced body, or errors", async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(`{"echo":"${apiKey}"}`, { status: 503 }),
    );
    const client = new CoinGeckoClient({
      baseUrl: "https://example.test/api/v3",
      apiKey,
      keyHeader: "x-cg-pro-api-key",
      maxRequests: 1,
      maxRetries: 0,
      fetchImpl,
      logger,
    });

    const result = await client.get("/probe");
    const allLogs = [
      ...logger.info.mock.calls,
      ...logger.warn.mock.calls,
      ...logger.error.mock.calls,
    ].flat().join("\n");
    const exposed = `${allLogs}\n${JSON.stringify(result.body)}`;

    expect(exposed).not.toContain(apiKey);
    expect(JSON.stringify(result.body)).toContain("[REDACTED]");

    const failingClient = clientWith(
      vi.fn<typeof fetch>().mockRejectedValue(new Error(`failed for ${apiKey}`)),
      logger,
    );
    const networkError = await failingClient.get("/probe").catch((error: unknown) => error);
    expect(networkError).toBeInstanceOf(Error);
    expect((networkError as Error).message).not.toContain(apiKey);
    expect(
      [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls]
        .flat()
        .join("\n"),
    ).not.toContain(apiKey);
  });

  it("preserves JSON URLs while redacting keys and reports safe response debug data", async () => {
    const onResponse = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          image_url: "https://assets.example.test/token.png",
          echoed: apiKey,
          padding: "x".repeat(400),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new CoinGeckoClient({
      baseUrl: "https://example.test/api/v3",
      apiKey,
      keyHeader: "x-cg-pro-api-key",
      maxRequests: 1,
      maxRetries: 0,
      fetchImpl,
      onResponse,
    });

    const result = await client.get("/onchain/pools/megafilter");

    expect(result.body).toEqual({
      image_url: "https://assets.example.test/token.png",
      echoed: "[REDACTED]",
      padding: "x".repeat(400),
    });
    expect(onResponse).toHaveBeenCalledWith(expect.objectContaining({
      path: "/onchain/pools/megafilter",
      status: 200,
      contentType: "application/json",
    }));
    expect(onResponse.mock.calls[0]?.[0].bodyPreview).toHaveLength(300);
    expect(JSON.stringify(onResponse.mock.calls)).not.toContain(apiKey);
  });
});
