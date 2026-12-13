import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import {
  fairPerMintRequestBudget,
  formatPollOnceLine,
  runPollOnce,
} from "../src/poller/poll-once.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { PollerStateStore } from "../src/poller/state-store.js";
import { SnapshotStore } from "../src/store/snapshot-store.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const policy = parseRiskPolicy(
  JSON.parse(await readFile(new URL("../config/policy.json", import.meta.url), "utf8")) as unknown,
);
let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

function createClient(
  apiKey: string,
  failTopHolders = false,
  firstPoolPage?: unknown,
  additionalPoolPages: Record<string, unknown> = {},
) {
  const paths: string[] = [];
  const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
    const url = new URL(input.toString());
    paths.push(url.pathname);
    if (failTopHolders && url.pathname.endsWith("/top_holders")) {
      return new Response("temporary error", { status: 503 });
    }
    if (url.pathname.includes("/tokens/") && url.pathname.endsWith("/pools")) {
      const page = url.searchParams.get("page") ?? "1";
      if (page !== "1") {
        const pageResult = additionalPoolPages[page];
        if (pageResult !== undefined) return Response.json(pageResult);
        return Response.json({ data: [] });
      }
      if (firstPoolPage !== undefined) return Response.json(firstPoolPage);
    }

    const fixtureKey = url.pathname.endsWith("/holders_chart")
      ? "holders-chart"
      : url.pathname.endsWith("/top_holders")
        ? "top-holders"
        : url.pathname.endsWith("/pools")
          ? "top-pools"
          : "pool-details";
    const body = await readFile(
      new URL(`../fixtures/${fixtureKey}.json`, import.meta.url),
      "utf8",
    );
    if (url.pathname.includes("/pools/")) {
      const poolDetails = JSON.parse(body) as {
        data: { attributes: { address: string } };
      };
      poolDetails.data.attributes.address = decodeURIComponent(url.pathname.split("/").at(-1)!);
      return Response.json(poolDetails);
    }
    return new Response(body, { status: 200 });
  });
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const client = new CoinGeckoClient({
    baseUrl: "https://example.test/api/v3",
    apiKey,
    keyHeader: "x-test-key",
    maxRequests: 10,
    maxRetries: 0,
    fetchImpl: fetchImpl as typeof fetch,
    logger,
  });
  return { client, paths, logger };
}

describe("runPollOnce", () => {
  it("allocates remaining requests evenly across all mints still to be polled", () => {
    expect(fairPerMintRequestBudget(100, 17)).toBe(5);
    expect(fairPerMintRequestBudget(95, 16)).toBe(5);
    expect(fairPerMintRequestBudget(8, 3)).toBe(2);
    expect(fairPerMintRequestBudget(8, 0)).toBe(0);
    expect(() => fairPerMintRequestBudget(-1, 3)).toThrow(
      "Fair polling budget inputs must be non-negative integers",
    );
  });

  it("runs one cycle, fetches the required data, and returns without polling again", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-poll-once-"));
    const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
    const stateStore = new PollerStateStore(join(directory, "poller-state.json"));
    const { client, paths } = createClient("secret-poll-key");

    const result = await runPollOnce({
      tokenAddress: mint,
      client,
      snapshotStore,
      stateStore,
      policy,
      now: Date.parse("2026-12-06T00:00:00.000Z"),
    });

    expect(paths.filter((path) => path.endsWith("/holders_chart"))).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/top_holders"))).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/pools"))).toHaveLength(2);
    expect(paths.filter((path) => path.includes("/pools/"))).toHaveLength(1);
    expect(result.report.verdict).toBe("INSUFFICIENT_DATA");
    expect(result.errors).toEqual([]);
    expect(client.requestsMade).toBe(5);
    expect(result.requestsUsed).toBe(5);
    expect((await snapshotStore.readHolderHistory(mint)).length).toBe(404);
    const topPools = JSON.parse(
      await readFile(new URL("../fixtures/top-pools.json", import.meta.url), "utf8"),
    ) as { data: Array<{ attributes: { address: string; reserve_in_usd: string } }> };
    const highestReservePool = [...topPools.data].sort(
      (left, right) => Number(right.attributes.reserve_in_usd) - Number(left.attributes.reserve_in_usd),
    )[0]!.attributes.address;
    expect((await stateStore.read()).tokens[mint]?.poolAddress).toBe(highestReservePool);
    expect((await snapshotStore.readLiquidity(mint))[0]?.poolAddress.value).toBe(highestReservePool);
  });

  it("reports three requests for an already-pinned mint", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-poll-pinned-count-"));
    const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
    const stateStore = new PollerStateStore(join(directory, "poller-state.json"));
    await stateStore.updateToken(mint, { poolAddress: "pinned-pool" });
    const { client, paths } = createClient("secret-poll-key");

    const result = await runPollOnce({
      tokenAddress: mint,
      client,
      snapshotStore,
      stateStore,
      policy,
      now: Date.parse("2026-12-06T00:00:00.000Z"),
    });

    expect(result.requestsUsed).toBe(3);
    expect(paths.filter((path) => path.endsWith("/holders_chart"))).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/top_holders"))).toHaveLength(1);
    expect(paths.filter((path) => path.includes("/pools/"))).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/pools"))).toHaveLength(0);
  });

  it("skips null-reserve pools and pins the highest-reserve usable pool", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-poll-null-reserve-"));
    const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
    const stateStore = new PollerStateStore(join(directory, "poller-state.json"));
    const { client } = createClient("secret-poll-key", false, {
      data: [
        { attributes: { address: "missing-reserve", reserve_in_usd: null } },
        { attributes: { address: "usable-pool", reserve_in_usd: "2500" } },
      ],
    });

    const result = await runPollOnce({
      tokenAddress: mint,
      client,
      snapshotStore,
      stateStore,
      policy,
      now: Date.parse("2026-12-06T00:00:00.000Z"),
    });

    expect(result.errorCategories).toEqual([]);
    expect(result.requestsUsed).toBe(4);
    expect((await stateStore.read()).tokens[mint]?.poolAddress).toBe("usable-pool");
  });

  it("pins the highest-reserve pool at first sight and never follows later top-pool changes", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-poll-pinned-pool-"));
    const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
    const stateStore = new PollerStateStore(join(directory, "poller-state.json"));
    const firstPool = {
      data: Array.from({ length: 20 }, (_, index) => ({
        attributes: { address: `page-one-pool-${index}`, reserve_in_usd: "1000" },
      })),
    };
    const secondPoolPage = {
      data: [
        { attributes: { address: "low-reserve-pool", reserve_in_usd: "2000" } },
        { attributes: { address: "high-reserve-pool", reserve_in_usd: "9000" } },
      ],
    };
    const { client, paths } = createClient(
      "secret-poll-key",
      false,
      firstPool,
      { "2": secondPoolPage },
    );

    await runPollOnce({
      tokenAddress: mint,
      client,
      snapshotStore,
      stateStore,
      policy,
      now: Date.parse("2026-12-06T00:00:00.000Z"),
    });

    const changedPoolPage = {
      data: [{ attributes: { address: "new-high-pool", reserve_in_usd: "100000" } }],
    };
    const laterClient = createClient("secret-poll-key", false, changedPoolPage).client;
    await runPollOnce({
      tokenAddress: mint,
      client: laterClient,
      snapshotStore,
      stateStore,
      policy,
      now: Date.parse("2026-12-06T01:00:00.000Z"),
    });

    const liquidity = await snapshotStore.readLiquidity(mint);
    expect(paths.filter((path) => path.endsWith("/pools"))).toHaveLength(2);
    expect(paths.some((path) => path.endsWith("/pools/high-reserve-pool"))).toBe(true);
    expect((await stateStore.read()).tokens[mint]?.poolAddress).toBe("high-reserve-pool");
    expect(liquidity.map((snapshot) => snapshot.poolAddress.value))
      .toEqual(["high-reserve-pool", "high-reserve-pool"]);
  });

  it("keeps pool discovery inside its fair budget and records incomplete coverage", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-poll-fair-budget-"));
    const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
    const stateStore = new PollerStateStore(join(directory, "poller-state.json"));
    const fullPage = (prefix: string, reserve: string) => ({
      data: Array.from({ length: 20 }, (_, index) => ({
        attributes: { address: `${prefix}-${index}`, reserve_in_usd: reserve },
      })),
    });
    const { client } = createClient(
      "secret-poll-key",
      false,
      fullPage("page-one", "1000"),
      { "2": fullPage("page-two", "2000") },
    );

    const result = await runPollOnce({
      tokenAddress: mint,
      client,
      snapshotStore,
      stateStore,
      policy,
      requestBudget: 5,
      now: Date.parse("2026-12-06T00:00:00.000Z"),
    });

    expect(result.requestsUsed).toBe(5);
    expect(result.errorCategories).toEqual(["pool_discovery_incomplete"]);
    expect((await stateStore.read()).tokens[mint]?.poolAddress).toBe("page-two-0");
    expect((await snapshotStore.readLiquidity(mint))).toHaveLength(1);
  });

  it("continues after one request fails and never exposes the API key in output", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-poll-once-failure-"));
    const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
    const stateStore = new PollerStateStore(join(directory, "poller-state.json"));
    const key = "do-not-print-this-key";
    const { client, paths, logger } = createClient(key, true);

    const result = await runPollOnce({
      tokenAddress: mint,
      client,
      snapshotStore,
      stateStore,
      policy,
      now: Date.parse("2026-12-06T00:00:00.000Z"),
    });
    const output = formatPollOnceLine(mint, result.report);
    const logs = [
      ...logger.info.mock.calls,
      ...logger.warn.mock.calls,
      ...logger.error.mock.calls,
    ].flat().join("\n");

    expect(paths.filter((path) => path.endsWith("/holders_chart"))).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/top_holders"))).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/pools"))).toHaveLength(2);
    expect(paths.filter((path) => path.includes("/pools/"))).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errorCategories).toEqual(["transient_api_error"]);
    expect(result.report.verdict).toBe("INSUFFICIENT_DATA");
    expect(`${output}\n${result.errors.join("\n")}\n${logs}`).not.toContain(key);
  });
});
