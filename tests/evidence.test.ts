import { describe, expect, it } from "vitest";
import { renderEvidenceTrace } from "../src/evidence/evidence.js";

describe("evidence traces", () => {
  it("renders a compact trace with endpoint, keyless params, timestamp, pointer, and raw value", () => {
    const trace = renderEvidenceTrace([{
      endpoint: "/onchain/networks/solana/pools/pool",
      paramsWithoutKey: { include_composition: "true" },
      fetchedAt: "2026-12-05T23:00:00.000Z",
      rawValue: "2060754.7633",
      jsonPointer: "/data/attributes/reserve_in_usd",
    }]);

    expect(trace).toContain("/onchain/networks/solana/pools/pool");
    expect(trace).toContain('{"include_composition":"true"}');
    expect(trace).toContain("2026-12-05T23:00:00.000Z");
    expect(trace).toContain("/data/attributes/reserve_in_usd");
    expect(trace).toContain("2060754.7633");
  });

  it("truncates large raw values without dropping their source pointer", () => {
    const trace = renderEvidenceTrace([{
      endpoint: "/holders",
      paramsWithoutKey: {},
      fetchedAt: "2026-12-05T23:00:00.000Z",
      rawValue: ["public-holder-data".repeat(20)],
      jsonPointer: "/data/attributes/holders",
    }]);

    expect(trace.length).toBeLessThan(250);
    expect(trace).toContain("/data/attributes/holders");
    expect(trace).toContain("...");
  });

  it("de-duplicates the same labelled value regardless of fetch time", () => {
    const item = {
      endpoint: "/onchain/networks/solana/tokens/mint/holders_chart",
      paramsWithoutKey: { aggregate: "1" },
      fetchedAt: "2026-12-05T23:00:00.000Z",
      rawValue: 123,
      jsonPointer: "/data/attributes/holders",
    };
    const trace = renderEvidenceTrace([
      item,
      { ...item, fetchedAt: "2026-12-06T00:00:00.000Z" },
    ]);

    expect(trace.match(/\/data\/attributes\/holders/g)).toHaveLength(1);
  });
});
