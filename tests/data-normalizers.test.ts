import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  normalizeHoldersChart,
  normalizeOhlcv,
  normalizePoolDetails,
  normalizeTokenPrice,
  normalizeTopHolders,
} from "../src/data/normalizers.js";
import type { EvidenceContext, Evidenced } from "../src/evidence/evidence.js";

const context: EvidenceContext = {
  endpoint: "/fixture",
  paramsWithoutKey: {},
  fetchedAt: "2026-12-05T23:23:00.000Z",
};

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8")) as unknown;
}

function expectEvidenced(value: Evidenced<unknown>): void {
  expect(value.evidence.length).toBeGreaterThan(0);
  for (const evidence of value.evidence) {
    expect(evidence.endpoint).toBe(context.endpoint);
    expect(evidence.paramsWithoutKey).toEqual({});
    expect(evidence.fetchedAt).toBe(context.fetchedAt);
    expect(evidence.jsonPointer).toMatch(/^(\/.*)?$/);
  }
}

describe("CoinGecko fixture normalizers", () => {
  it("normalizes the top holders and excludes the observed LP label", () => {
    const snapshot = normalizeTopHolders(
      fixture("top-holders"),
      context,
      ["lp", "pool", "burn", "exchange"],
    );

    expect(snapshot.excludedLabels.value).toEqual(["LP"]);
    expect(snapshot.top1Pct.value).toBeCloseTo(18.0109);
    expect(snapshot.top1Pct.evidence[0]?.rawValue).toBe("18.0109");
    expect(snapshot.top10Pct.value).toBeGreaterThan(snapshot.top1Pct.value);
    expectEvidenced(snapshot.ts);
    expectEvidenced(snapshot.top1Pct);
    expectEvidenced(snapshot.top10Pct);
    expectEvidenced(snapshot.excludedLabels);
  });

  it("normalizes the full holder chart and preserves row pointers", () => {
    const snapshots = normalizeHoldersChart(fixture("holders-chart"), context);

    expect(snapshots.length).toBe(404);
    expect(snapshots[0]?.holderCount.value).toBe(49402);
    expect(snapshots[0]?.holderCount.evidence[0]?.jsonPointer)
      .toBe("/data/attributes/token_holders_list/0/1");
    expectEvidenced(snapshots[0]!.ts);
    expectEvidenced(snapshots[0]!.holderCount);
  });

  it("normalizes pool liquidity, minute candles, and the token price", () => {
    const liquidity = normalizePoolDetails(fixture("pool-details"), context);
    const candles = normalizeOhlcv(fixture("pool-ohlcv-minute"), context);
    const price = normalizeTokenPrice(
      fixture("onchain-token-price"),
      "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump",
      context,
    );

    expect(liquidity.poolAddress.value).toBe("8WwcNqdZjCY5Pt7AkhupAFknV2txca9sq6YBkGzLbvdt");
    expect(liquidity.reserveUsd.value).toBeCloseTo(2060754.7633);
    expect(liquidity.reserveUsd.evidence[0]?.rawValue).toBe("2060754.7633");
    expect(candles).toHaveLength(100);
    expect(candles[0]?.volume.value).toBeGreaterThan(0);
    expect(price.priceUsd.value).toBeGreaterThan(0);
    for (const value of [
      liquidity.ts,
      liquidity.poolAddress,
      liquidity.reserveUsd,
      liquidity.baseLiqUsd,
      liquidity.quoteLiqUsd,
      candles[0]!.ts,
      candles[0]!.open,
      candles[0]!.high,
      candles[0]!.low,
      candles[0]!.close,
      candles[0]!.volume,
      price.ts,
      price.tokenAddress,
      price.priceUsd,
    ]) {
      expectEvidenced(value);
    }
  });

  it("rejects malformed or incomplete endpoint payloads", () => {
    expect(() => normalizeTopHolders({}, context, ["lp"])).toThrow();
    expect(() => normalizeHoldersChart({ data: { attributes: { token_holders_list: [["bad", 1]] } } }, context))
      .toThrow();
  });
});
