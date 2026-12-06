import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { formatPollOnceLine, runPollOnce } from "../src/poller/poll-once.js";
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

function createClient(apiKey: string, failTopHolders = false) {
  const paths: string[] = [];
  const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
    const url = new URL(input.toString());
    paths.push(url.pathname);
    if (failTopHolders && url.pathname.endsWith("/top_holders")) {
      return new Response("temporary error", { status: 503 });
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
    expect(paths.filter((path) => path.endsWith("/pools"))).toHaveLength(1);
    expect(paths.filter((path) => path.includes("/pools/"))).toHaveLength(1);
    expect(result.report.verdict).toBe("INSUFFICIENT_DATA");
    expect(result.errors).toEqual([]);
    expect(client.requestsMade).toBe(4);
    expect((await snapshotStore.readHolderHistory(mint)).length).toBe(404);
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
    expect(paths.filter((path) => path.endsWith("/pools"))).toHaveLength(1);
    expect(paths.filter((path) => path.includes("/pools/"))).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.report.verdict).toBe("INSUFFICIENT_DATA");
    expect(`${output}\n${result.errors.join("\n")}\n${logs}`).not.toContain(key);
  });
});
