import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import {
  findCandidates,
  parseCandidatesConfig,
  type CandidatesConfig,
} from "../src/candidates/candidates.js";

const now = Date.parse("2026-06-01T00:00:00.000Z");
const fileConfig: CandidatesConfig = parseCandidatesConfig(
  JSON.parse(readFileSync(new URL("../config/candidates.json", import.meta.url), "utf8")),
);

function configWith(overrides: Partial<CandidatesConfig> = {}): CandidatesConfig {
  return parseCandidatesConfig({ ...fileConfig, ...overrides });
}

function makePool(
  index: number,
  overrides: { symbol?: string; name?: string; pool?: Record<string, unknown> } = {},
) {
  const address = `pool-${index}`;
  const mint = `mint-${index}`;
  return {
    data: {
      id: `solana_${address}`,
      type: "pool",
      attributes: {
        address,
        pool_created_at: new Date(now - 45 * 24 * 60 * 60 * 1000).toISOString(),
        reserve_in_usd: "250000",
        volume_usd: { h24: "600000" },
        ...overrides.pool,
      },
      relationships: {
        base_token: { data: { id: `solana_${mint}`, type: "token" } },
      },
    },
    token: {
      id: `solana_${mint}`,
      type: "token",
      attributes: {
        address: mint,
        symbol: overrides.symbol ?? `T${index}`,
        name: overrides.name ?? `Token ${index}`,
      },
    },
  };
}

interface MockOptions {
  holderCounts?: Record<string, number>;
  changes?: Record<string, number>;
  categories?: Record<string, string[]>;
  chartBody?: unknown;
}

function createClient(
  poolEntries: ReturnType<typeof makePool>[],
  options: MockOptions = {},
  maxRequests = 14,
) {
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

    const pathParts = url.pathname.split("/");
    const address = decodeURIComponent(pathParts.at(-2) ?? "");
    if (url.pathname.endsWith("/holders_chart")) {
      if (options.chartBody !== undefined) {
        return new Response(JSON.stringify(options.chartBody), { status: 200 });
      }
      const lastCount = options.holderCounts?.[address] ?? 10_000;
      const changePct = options.changes?.[address] ?? -5;
      const firstCount = Math.round(lastCount / (1 + changePct / 100));
      return new Response(JSON.stringify({
        data: {
          attributes: {
            token_holders_list: [
              [new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString(), firstCount],
              [new Date(now).toISOString(), lastCount],
            ],
          },
        },
      }), { status: 200 });
    }

    return new Response(JSON.stringify({
      data: {
        attributes: {
          address,
          symbol: poolEntries.find((entry) => entry.token.attributes.address === address)?.token.attributes.symbol,
          name: poolEntries.find((entry) => entry.token.attributes.address === address)?.token.attributes.name,
          categories: options.categories?.[address] ?? [],
          holders: { count: options.holderCounts?.[address] ?? 10_000 },
        },
      },
    }), { status: 200 });
  });
  const client = new CoinGeckoClient({
    baseUrl: "https://api.example.test/api/v3",
    apiKey: "test-secret",
    keyHeader: "x-test-key",
    maxRequests,
    maxRetries: 0,
    fetchImpl: fetchImpl as typeof fetch,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  return { client, calls };
}

describe("candidate discovery", () => {
  it("uses requested filter bounds and the configurable denylist", async () => {
    const entries = [
      makePool(1),
      makePool(2, { symbol: "USDT" }),
      makePool(3, { symbol: "CRCLx", name: "Circle xStock" }),
      makePool(4, { symbol: "STONK", name: "STONK" }),
      makePool(5, { symbol: "ALT5", name: "Alt Token" }),
      makePool(6, { symbol: "WNEAR", name: "Wrapped NEAR" }),
      makePool(7, { pool: { reserve_in_usd: "99999" } }),
      makePool(8, { pool: { volume_usd: { h24: "2000001" } } }),
      makePool(9, { pool: { pool_created_at: new Date(now - 181 * 86400000).toISOString() } }),
    ];
    const { client, calls } = createClient(entries, {
      categories: { "mint-1": ["Stablecoins"] },
    });

    const result = await findCandidates(client, { now, config: fileConfig });

    expect(calls[0]?.searchParams.get("reserve_in_usd_min")).toBe("100000");
    expect(calls[0]?.searchParams.get("reserve_in_usd_max")).toBe("3000000");
    expect(calls[0]?.searchParams.get("h24_volume_usd_min")).toBe("30000");
    expect(calls[0]?.searchParams.get("h24_volume_usd_max")).toBe("2000000");
    expect(calls[0]?.searchParams.get("pool_created_hour_min")).toBe("336");
    expect(calls[0]?.searchParams.get("pool_created_hour_max")).toBe("4320");
    expect(result.candidates.map((candidate) => candidate.mintAddress)).toEqual(["mint-5"]);
    expect(result.requestsUsed).toBeLessThan(15);
  });

  it("reports seven-day holder change and sorts declining holders first", async () => {
    const entries = [makePool(1), makePool(2), makePool(3)];
    const { client } = createClient(entries, {
      changes: { "mint-1": 10, "mint-2": -20, "mint-3": -5 },
    });

    const result = await findCandidates(client, { now, config: fileConfig });

    expect(result.candidates.map((candidate) => candidate.mintAddress))
      .toEqual(["mint-2", "mint-3", "mint-1"]);
    expect(result.candidates[0]?.holderChange7dPct).toBeCloseTo(-20);
    expect(result.candidates[1]?.holderChange7dPct).toBeCloseTo(-5);
    expect(result.candidates[2]?.holderChange7dPct).toBeCloseTo(10);
    expect(result.candidates[0]).toMatchObject({
      holderChange: { firstCount: 12500, lastCount: 10000 },
    });
    expect(result.candidates[0]?.evidence.holderChange7dPct).toMatchObject({
      endpoint: "/onchain/networks/solana/tokens/mint-2/holders_chart",
      paramsWithoutKey: { days: "7" },
      jsonPointer: "/data/attributes/token_holders_list",
    });
    expect(client.requestsMade).toBe(7);
  });

  it("filters holder count limits and categories before requesting holder charts", async () => {
    const entries = [makePool(1), makePool(2), makePool(3)];
    const { client, calls } = createClient(entries, {
      holderCounts: { "mint-1": 999, "mint-2": 150001, "mint-3": 12000 },
      categories: { "mint-3": ["Liquid Staking Tokens"] },
    });

    const result = await findCandidates(client, { now, config: fileConfig });

    expect(result.candidates).toHaveLength(0);
    expect(calls.filter((url) => url.pathname.endsWith("/holders_chart"))).toHaveLength(0);
    expect(client.requestsMade).toBe(4);
  });

  it("parses real pool and holders-chart fixtures within the request budget", async () => {
    const poolFixture = readFileSync(
      new URL("../fixtures/candidates-pools-response.json", import.meta.url),
      "utf8",
    );
    const chartFixture = JSON.parse(readFileSync(
      new URL("../fixtures/holders-chart.json", import.meta.url),
      "utf8",
    )) as unknown;
    const fixture = JSON.parse(poolFixture) as {
      data: unknown[];
      included: unknown[];
    };
    const calls: URL[] = [];
    const client = new CoinGeckoClient({
      baseUrl: "https://api.example.test/api/v3",
      apiKey: "test-secret",
      keyHeader: "x-test-key",
      maxRequests: 14,
      maxRetries: 0,
      fetchImpl: vi.fn(async (input: URL | RequestInfo) => {
        const url = new URL(input.toString());
        calls.push(url);
        if (url.pathname.endsWith("/pools/megafilter")) {
          return new Response(poolFixture, { status: 200 });
        }
        const address = decodeURIComponent(url.pathname.split("/").at(-2) ?? "");
        if (url.pathname.endsWith("/holders_chart")) {
          return new Response(JSON.stringify(chartFixture), { status: 200 });
        }
        return new Response(JSON.stringify({
          data: { attributes: { address, symbol: "FIXTURE", name: "Fixture", categories: [], holders: { count: 10000 } } },
        }), { status: 200 });
      }) as typeof fetch,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });
    const fixtureConfig = configWith({
      maximumVolume24hUsd: 50_000_000,
      maximumPoolAgeDays: 800,
      maxCandidates: 6,
      denylist: { categorySubstrings: [], symbolExact: [], symbolSubstrings: [], nameSubstrings: [] },
    });

    expect(fixture.data.length).toBe(20);
    expect(fixture.included.length).toBe(13);

    const result = await findCandidates(client, {
      now: Date.parse("2026-12-06T00:00:00.000Z"),
      config: fixtureConfig,
    });

    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates[0]?.holderChange7dPct).toBeLessThan(0);
    expect(calls.filter((url) => url.pathname.endsWith("/holders_chart")).length).toBeLessThanOrEqual(6);
    expect(client.requestsMade).toBeLessThan(15);
  });

  it("does not include tokens without enough seven-day history", async () => {
    const shortHistory = {
      data: {
        attributes: {
          token_holders_list: [
            [new Date(now - 2 * 86400000).toISOString(), 10000],
            [new Date(now).toISOString(), 9000],
          ],
        },
      },
    };
    const { client } = createClient([makePool(1)], { chartBody: shortHistory });

    const result = await findCandidates(client, { now, config: fileConfig });

    expect(result.candidates).toHaveLength(0);
    expect(result.notices).toContain("Candidates with incomplete seven-day holder history were omitted.");
  });

  it("never spends more than fourteen requests with six tokens", async () => {
    const entries = Array.from({ length: 10 }, (_, index) => makePool(index));
    const { client } = createClient(entries);

    const result = await findCandidates(client, { now, config: configWith({ maxCandidates: 6 }) });

    expect(result.requestsMaximum).toBe(33);
    expect(result.requestsUsed).toBe(13);
    expect(result.requestsUsed).toBeLessThan(15);
  });

  it("screens up to sixteen candidates within the measured 33-call ceiling", async () => {
    const entries = Array.from({ length: 20 }, (_, index) => makePool(index));
    const { client } = createClient(entries, {}, 33);
    const result = await findCandidates(client, {
      now,
      config: configWith({ maxCandidates: 16 }),
    });

    expect(result.candidates).toHaveLength(16);
    expect(result.requestsUsed).toBe(33);
    expect(result.requestsMaximum).toBe(33);
  });
});
