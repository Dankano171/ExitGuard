import { readFile, writeFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { runPollCycle } from "../src/poller/poller.js";
import { CreditCapReached, PollerStateStore } from "../src/poller/state-store.js";
import { SnapshotStore } from "../src/store/snapshot-store.js";

const tokenAddress = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const policy = parseRiskPolicy(
  JSON.parse(await readFile(new URL("../config/policy.json", import.meta.url), "utf8")) as unknown,
);
const fixtureNames = new Map([
  ["top_holders", "top-holders"],
  ["holders_chart", "holders-chart"],
  ["tokens/", "top-pools"],
  ["pools/", "pool-details"],
]);
let directory = "";

async function makeClient(stateStore: PollerStateStore, cap: number) {
  let requests = 0;
  const fetchImpl: typeof fetch = async (input) => {
    requests += 1;
    const url = new URL(input.toString());
    const fixtureKey = [...fixtureNames].find(([needle]) => url.pathname.includes(needle))?.[1];
    if (!fixtureKey) throw new Error("Unmapped fake request");
    const body = await readFile(new URL(`../fixtures/${fixtureKey}.json`, import.meta.url), "utf8");
    return new Response(body, { status: 200 });
  };
  const client = new CoinGeckoClient({
    baseUrl: "https://example.test/api/v3",
    apiKey: "test-key",
    keyHeader: "x-test-key",
    maxRequests: Math.max(cap, 10),
    maxRetries: 0,
    cacheTtlMs: 1,
    fetchImpl,
    onRequest: async () => {
      await stateStore.reserveRequest(cap);
    },
  });
  return { client, getFetchCount: () => requests };
}

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

describe("poller persistence and credit cap", () => {
  it("bootstraps chart history, polls the tiers, and resumes schedules after restart", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-poller-"));
    const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
    const statePath = join(directory, "state.json");
    const stateStore = new PollerStateStore(statePath);
    const fakeNow = Date.parse("2026-12-05T23:40:00.000Z");
    const first = await makeClient(stateStore, 100);
    const firstResult = await runPollCycle({
      tokenAddress,
      client: first.client,
      snapshotStore,
      stateStore,
      policy,
      creditCap: 100,
      now: fakeNow,
    });

    expect(first.getFetchCount()).toBe(4);
    expect(firstResult.requestsUsed).toBe(4);
    expect((await snapshotStore.readHolderHistory(tokenAddress)).length).toBe(404);
    expect((await snapshotStore.readConcentration(tokenAddress)).length).toBe(1);
    expect((await snapshotStore.readLiquidity(tokenAddress)).length).toBe(1);

    const restartedState = new PollerStateStore(statePath);
    const restarted = await makeClient(restartedState, 100);
    const resumed = await runPollCycle({
      tokenAddress,
      client: restarted.client,
      snapshotStore,
      stateStore: restartedState,
      policy,
      creditCap: 100,
      now: fakeNow + 60_000,
    });

    expect(restarted.getFetchCount()).toBe(0);
    expect(resumed.requestsUsed).toBe(4);

    const laterState = new PollerStateStore(statePath);
    const later = await makeClient(laterState, 100);
    const laterCycle = await runPollCycle({
      tokenAddress,
      client: later.client,
      snapshotStore,
      stateStore: laterState,
      policy,
      creditCap: 100,
      now: fakeNow + 6 * 60_000,
    });
    expect(later.getFetchCount()).toBe(1);
    expect(laterCycle.requestsUsed).toBe(5);
  });

  it("stops exactly at the persisted request cap", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-credit-cap-"));
    const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
    const stateStore = new PollerStateStore(join(directory, "state.json"));
    const fakeNow = Date.parse("2026-12-05T23:40:00.000Z");
    const { client, getFetchCount } = await makeClient(stateStore, 1);

    await expect(runPollCycle({
      tokenAddress,
      client,
      snapshotStore,
      stateStore,
      policy,
      creditCap: 1,
      now: fakeNow,
    })).rejects.toBeInstanceOf(CreditCapReached);
    expect(getFetchCount()).toBe(1);
    expect((await stateStore.read()).requestsUsed).toBe(1);
  });

  it("enforces the monthly cap and starts a fresh budget in the next UTC month", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-monthly-credit-cap-"));
    const statePath = join(directory, "state.json");
    const stateStore = new PollerStateStore(statePath);
    await writeFile(statePath, JSON.stringify({
      requestsUsed: 500_000,
      creditMonth: "2026-12",
      requestsThisMonth: 500_000,
      tokens: {},
    }));

    await expect(stateStore.reserveRequest(500_000, new Date("2026-12-31T23:59:59.000Z")))
      .rejects.toBeInstanceOf(CreditCapReached);
    expect(await stateStore.reserveRequest(500_000, new Date("2027-01-01T00:00:00.000Z"))).toBe(500_001);
    await expect(stateStore.read()).resolves.toMatchObject({
      requestsUsed: 500_001,
      creditMonth: "2027-01",
      requestsThisMonth: 1,
    });
  });

  it("uses the legacy cumulative count as a conservative first-month budget", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-monthly-credit-migration-"));
    const statePath = join(directory, "legacy-state.json");
    await writeFile(statePath, JSON.stringify({ requestsUsed: 250, tokens: {} }));
    const stateStore = new PollerStateStore(statePath);

    await stateStore.reserveRequest(500_000, new Date("2026-12-08T00:00:00.000Z"));

    await expect(stateStore.read()).resolves.toMatchObject({
      requestsUsed: 251,
      creditMonth: "2026-12",
      requestsThisMonth: 251,
    });
  });
});
