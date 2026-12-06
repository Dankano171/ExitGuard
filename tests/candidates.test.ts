import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { candidateQuery, findCandidates } from "../src/candidates/candidates.js";

const now = Date.parse("2026-06-01T00:00:00.000Z");

function makePool(index: number, overrides: Record<string, unknown> = {}) {
  const address = `pool-${index}`;
  const mint = `mint-${index}`;
  return {
    data: {
      id: `solana_${address}`,
      type: "pool",
      attributes: {
        address,
        pool_created_at: new Date(now - 15 * 24 * 60 * 60 * 1000).toISOString(),
        reserve_in_usd: "250000",
        volume_usd: { h24: "60000" },
        ...overrides,
      },
      relationships: {
        base_token: { data: { id: `solana_${mint}`, type: "token" } },
      },
    },
    token: {
      id: `solana_${mint}`,
      type: "token",
      attributes: { address: mint, symbol: `T${index}` },
    },
  };
}

function createClient(poolEntries: ReturnType<typeof makePool>[]) {
  const calls: URL[] = [];
  const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
    const url = new URL(input.toString());
    calls.push(url);
    if (url.pathname.endsWith("/pools/megafilter")) {
      return new Response(JSON.stringify({
        data: poolEntries.map((entry) => entry.data),
        included: poolEntries.map((entry) => entry.token),
      }), { status: 200 });
    }

    const address = decodeURIComponent(url.pathname.split("/").at(-2) ?? "");
    const isMissingCount = address === "mint-0";
    return new Response(JSON.stringify({
      data: {
        attributes: {
          address,
          symbol: "TOKEN",
          ...(isMissingCount ? { holders: {} } : { holders: { count: 4321 } }),
        },
      },
    }), { status: 200 });
  });
  const client = new CoinGeckoClient({
    baseUrl: "https://api.example.test",
    apiKey: "test-secret",
    keyHeader: "x-test-key",
    maxRequests: 9,
    maxRetries: 0,
    fetchImpl: fetchImpl as typeof fetch,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  return { client, calls };
}

describe("candidate discovery", () => {
  it("parses the captured live pool response fixture", async () => {
    const rawFixture = readFileSync(
      new URL("../fixtures/candidates-pools-response.json", import.meta.url),
      "utf8",
    );
    const fixture: unknown = JSON.parse(rawFixture);
    const calls: URL[] = [];
    const client = new CoinGeckoClient({
      baseUrl: "https://api.example.test/api/v3",
      apiKey: "test-secret",
      keyHeader: "x-test-key",
      maxRequests: 9,
      maxRetries: 0,
      fetchImpl: vi.fn(async (input: URL | RequestInfo) => {
        const url = new URL(input.toString());
        calls.push(url);
        if (url.pathname.endsWith("/pools/megafilter")) {
          return new Response(rawFixture, { status: 200 });
        }
        const address = decodeURIComponent(url.pathname.split("/").at(-2) ?? "");
        return new Response(JSON.stringify({
          data: { attributes: { address, symbol: "FIXTURE", holders: { count: 100 } } },
        }), { status: 200 });
      }) as typeof fetch,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });

    expect(fixture).toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({ type: "pool" }),
      ]),
      included: expect.arrayContaining([
        expect.objectContaining({ type: "token" }),
      ]),
    });

    const result = await findCandidates(client, {
      now: Date.parse("2026-12-06T00:00:00.000Z"),
    });

    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates.length).toBeLessThanOrEqual(8);
    expect(result.candidates.every((candidate) => candidate.holderCount === 100)).toBe(true);
    expect(calls.length).toBeLessThan(10);
  });

  it("uses documented filters and stays below ten requests while excluding missing holder data", async () => {
    const entries = Array.from({ length: 10 }, (_, index) => makePool(index));
    const { client, calls } = createClient(entries);

    const result = await findCandidates(client, { now });

    expect(candidateQuery).toEqual({
      networks: "solana",
      include: "base_token,quote_token",
      page: "1",
      sort: "h24_volume_usd_desc",
      reserve_in_usd_min: "200000",
      reserve_in_usd_max: "5000000",
      h24_volume_usd_min: "50000",
      pool_created_hour_min: "336",
    });
    expect(calls[0]?.searchParams.get("reserve_in_usd_min")).toBe("200000");
    expect(result.candidates).toHaveLength(7);
    expect(result.notices).toContain("Candidates missing matching holder-count data were omitted.");
    expect(result.candidates[0]).toMatchObject({
      symbol: "TOKEN",
      mintAddress: "mint-1",
      liquidityUsd: 250000,
      volume24hUsd: 60000,
      holderCount: 4321,
    });
    expect(result.candidates[0]?.evidence.liquidityUsd).toMatchObject({
      endpoint: "/onchain/pools/megafilter",
      jsonPointer: "/data/1/attributes/reserve_in_usd",
      rawValue: "250000",
    });
    expect(client.requestsMade).toBe(9);
    expect(client.requestsMade).toBeLessThan(10);
  });

  it("filters pools outside the required age, reserve, and volume bounds", async () => {
    const valid = makePool(1);
    const tooYoung = makePool(2, {
      pool_created_at: new Date(now - 14 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const tooLittleLiquidity = makePool(3, { reserve_in_usd: "199999" });
    const tooMuchLiquidity = makePool(4, { reserve_in_usd: "5000001" });
    const tooLittleVolume = makePool(5, { volume_usd: { h24: "50000" } });
    const { client } = createClient([valid, tooYoung, tooLittleLiquidity, tooMuchLiquidity, tooLittleVolume]);

    const result = await findCandidates(client, { now });

    expect(result.candidates.map((candidate) => candidate.mintAddress)).toEqual(["mint-1"]);
  });

  it("deduplicates tokens and caps detail calls to the request budget", async () => {
    const entries = Array.from({ length: 9 }, (_, index) => makePool(index));
    entries[1] = {
      ...entries[1]!,
      data: {
        ...entries[1]!.data,
        relationships: { base_token: { data: { id: entries[0]!.token.id, type: "token" } } },
      },
      token: entries[0]!.token,
    };
    const { client } = createClient(entries);

    const result = await findCandidates(client, { now, maxCandidates: 10 });

    expect(result.candidates).toHaveLength(7);
    expect(client.requestsMade).toBeLessThan(10);
  });
});
