import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evidenced } from "../src/evidence/evidence.js";
import { SnapshotStore } from "../src/store/snapshot-store.js";

const tokenAddress = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
let directory = "";

function measured<T>(value: T, path: string) {
  return evidenced(
    value,
    {
      endpoint: "test",
      paramsWithoutKey: {},
      fetchedAt: "2026-12-05T23:00:00.000Z",
    },
    value,
    path,
  );
}

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

describe("SnapshotStore", () => {
  it("appends and reads per-token JSON snapshots", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-store-"));
    const store = new SnapshotStore(directory);
    const entry = {
      tokenAddress,
      recordedAt: "2026-12-05T23:00:00.000Z",
      concentration: {
        ts: measured("2026-12-05T23:00:00.000Z", "/ts"),
        top10Pct: measured(30, "/top10"),
        top1Pct: measured(10, "/top1"),
        excludedLabels: measured(["LP"], "/excluded"),
      },
      liquidity: {
        ts: measured("2026-12-05T23:00:00.000Z", "/ts"),
        poolAddress: measured("pool", "/pool"),
        reserveUsd: measured(100, "/reserve"),
        baseLiqUsd: measured(50, "/base"),
        quoteLiqUsd: measured(50, "/quote"),
      },
      price: {
        ts: measured("2026-12-05T23:00:00.000Z", "/ts"),
        tokenAddress: measured(tokenAddress, "/token"),
        priceUsd: measured(1, "/price"),
      },
    };

    await store.append(tokenAddress, entry);
    await store.append(tokenAddress, entry);

    const history = await store.read(tokenAddress);
    expect(history).toHaveLength(2);
    expect(history[0]?.concentration.top10Pct.value).toBe(30);
  });

  it("rejects token values that cannot safely identify a Solana snapshot file", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-store-"));
    const store = new SnapshotStore(directory);
    await expect(store.read("../invalid")).rejects.toThrow("valid-looking Solana base58");
  });
});
