import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

interface PortfolioApi {
  searchTrackedMints(
    tokens: Array<{ tokenAddress: string; verdict: string }>,
    query: string,
  ): Array<{ tokenAddress: string; verdict: string }>;
  rollupPortfolio(
    tokens: Array<{ tokenAddress: string; verdict: string }>,
    selectedMints: string[],
  ): Record<"SAFE" | "WATCH" | "EXIT" | "INSUFFICIENT_DATA", number>;
  defaultExecutorPreview(
    previews: Array<{ snapshotEvaluation: { verdict: string } }>,
  ): { snapshotEvaluation: { verdict: string } } | null;
}

function loadPortfolioApi(): PortfolioApi {
  const context: { window: Record<string, unknown> } = { window: {} };
  runInNewContext(
    readFileSync(new URL("../web/portfolio.js", import.meta.url), "utf8"),
    context,
  );
  return context.window.EXITGUARD_PORTFOLIO as PortfolioApi;
}

describe("exported portfolio helpers", () => {
  it("searches only tracked mints and reports untracked selections as absent", () => {
    const api = loadPortfolioApi();
    const tokens = [
      { tokenAddress: "MintExit", verdict: "EXIT" },
      { tokenAddress: "MintSafe", verdict: "SAFE" },
    ];

    expect(api.searchTrackedMints(tokens, "exit")).toEqual([tokens[0]]);
    expect(api.searchTrackedMints(tokens, "NotTracked")).toEqual([]);
    const fullMint = `${"A".repeat(32)}9`;
    expect(api.searchTrackedMints([{ tokenAddress: fullMint, verdict: "EXIT" }], fullMint))
      .toHaveLength(1);
    expect(api.searchTrackedMints([{ tokenAddress: fullMint, verdict: "EXIT" }], fullMint.toLowerCase()))
      .toEqual([]);
  });

  it("rolls up only selected tracked verdicts from exported data", () => {
    const api = loadPortfolioApi();
    const tokens = [
      { tokenAddress: "MintSafe", verdict: "SAFE" },
      { tokenAddress: "MintWatch", verdict: "WATCH" },
      { tokenAddress: "MintExit", verdict: "EXIT" },
      { tokenAddress: "MintUnknown", verdict: "INSUFFICIENT_DATA" },
    ];

    expect(api.rollupPortfolio(tokens, [
      "MintSafe",
      "MintExit",
      "MintUnknown",
      "NotTracked",
    ])).toEqual({
      SAFE: 1,
      WATCH: 0,
      EXIT: 1,
      INSUFFICIENT_DATA: 1,
    });
  });

  it("defaults the executor mint to EXIT, then WATCH, then the first tracked mint", () => {
    const api = loadPortfolioApi();
    const previews = [
      { snapshotEvaluation: { verdict: "SAFE" } },
      { snapshotEvaluation: { verdict: "WATCH" } },
      { snapshotEvaluation: { verdict: "EXIT" } },
    ];
    expect(api.defaultExecutorPreview(previews)).toBe(previews[2]!);
    expect(api.defaultExecutorPreview(previews.slice(0, 2))).toBe(previews[1]!);
    expect(api.defaultExecutorPreview([previews[0]!])).toBe(previews[0]!);
    expect(api.defaultExecutorPreview([])).toBeNull();
  });
});
