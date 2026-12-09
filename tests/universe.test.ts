import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildTrackedUniverse,
  candidateCacheIsFresh,
  parseCandidateScreenCache,
  parseTrackedUniverse,
} from "../src/candidates/universe.js";
import { parseCandidatesConfig } from "../src/candidates/candidates.js";

const now = Date.parse("2026-12-09T12:00:00.000Z");
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const mint = (index: number) => `${"A".repeat(32)}${alphabet[index % alphabet.length]}`;

describe("megafilter tracked universe", () => {
  it("uses the existing candidate filters with a sixteen-mint screen limit", () => {
    const config = parseCandidatesConfig(JSON.parse(
      readFileSync(new URL("../config/candidates.json", import.meta.url), "utf8"),
    ) as unknown);
    expect(config).toMatchObject({
      minimumLiquidityUsd: 100_000,
      minimumVolume24hUsd: 30_000,
      minimumPoolAgeDays: 14,
      maxCandidates: 16,
    });
  });

  it("reuses a candidate screen only while it is under 24 hours old", () => {
    const cache = parseCandidateScreenCache({
      generatedAt: new Date(now - 23 * 60 * 60 * 1000).toISOString(),
      candidates: [{ mintAddress: mint(1) }],
    });
    expect(candidateCacheIsFresh(cache, now)).toBe(true);
    expect(candidateCacheIsFresh(cache, now + 60 * 60 * 1000)).toBe(false);
  });

  it("keeps recent candidates for seven days and fills only the remaining sixteen slots", () => {
    const oldCandidate = mint(0);
    const screened = Array.from({ length: 16 }, (_, index) => mint(index + 1));
    const previous = parseTrackedUniverse({
      updatedAt: new Date(now - 6 * 24 * 60 * 60 * 1000).toISOString(),
      trackedMints: [{
        mintAddress: oldCandidate,
        source: "megafilter",
        trackingSince: new Date(now - 6 * 24 * 60 * 60 * 1000).toISOString(),
      }],
    });
    const universe = buildTrackedUniverse({
      watchlist: [mint(30)],
      candidates: screened,
      previous,
      now,
    });

    expect(universe.trackedMints).toHaveLength(17);
    expect(universe.trackedMints[0]).toMatchObject({
      mintAddress: mint(30),
      source: "watchlist",
    });
    expect(universe.trackedMints.some((entry) => entry.mintAddress === oldCandidate)).toBe(true);
    expect(universe.trackedMints.filter((entry) => entry.source === "megafilter")).toHaveLength(16);
    expect(universe.trackedMints.some((entry) => entry.mintAddress === mint(16))).toBe(false);
  });

  it("drops an unqualified candidate after seven days", () => {
    const oldCandidate = mint(0);
    const screened = Array.from({ length: 16 }, (_, index) => mint(index + 1));
    const previous = parseTrackedUniverse({
      updatedAt: new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString(),
      trackedMints: [{
        mintAddress: oldCandidate,
        source: "megafilter",
        trackingSince: new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString(),
      }],
    });
    const universe = buildTrackedUniverse({
      watchlist: [mint(30)],
      candidates: screened,
      previous,
      now,
    });

    expect(universe.trackedMints).toHaveLength(17);
    expect(universe.trackedMints.some((entry) => entry.mintAddress === oldCandidate)).toBe(false);
    expect(universe.trackedMints.some((entry) => entry.mintAddress === mint(16))).toBe(true);
  });
});
