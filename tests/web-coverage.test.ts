import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { evidenced, type EvidenceContext } from "../src/evidence/evidence.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { SnapshotStore } from "../src/store/snapshot-store.js";
import { exportWebData } from "../src/web/export.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const base58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const policy = parseRiskPolicy(
  JSON.parse(await readFile(new URL("../config/policy.json", import.meta.url), "utf8")) as unknown,
);
const app = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
const appAst = ts.createSourceFile("app.js", app, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

function trackedMint(index: number): string {
  return index === 0 ? mint : `${mint.slice(0, -1)}${base58[index]}`;
}

function extractFunction(name: string): string {
  let source = "";
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      source = node.getText(appAst);
    }
    ts.forEachChild(node, visit);
  };
  visit(appAst);
  if (!source) throw new Error(`Missing ${name} in web/app.js`);
  return source;
}

function appFunction<T>(name: string, context: Record<string, unknown> = {}): T {
  return runInNewContext(`${extractFunction(name)}; ${name}`, context) as T;
}

function evidence<T>(value: T, context: EvidenceContext, pointer: string) {
  return evidenced(value, context, value, pointer);
}

async function writeObservations(
  store: SnapshotStore,
  tokenMint: string,
  index: number,
  baseTime: number,
): Promise<void> {
  if (index === 3) return;
  const offsets = [-96, -72, -48, -24, 0];
  const holders = index === 1
    ? [10_000, 9_950, 9_900, 9_850, 7_600]
    : [10_000, 10_000, 10_000, 10_000, 10_000];
  const concentrations = index === 2 ? [40, 40, 40, 40, 47] : [40, 40, 40, 40, 40];
  const liquidities = index === 1
    ? [1_000_000, 1_000_000, 1_000_000, 1_000_000, 700_000]
    : [1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000];
  for (let position = 0; position < offsets.length; position += 1) {
    const timestamp = new Date(baseTime + offsets[position]! * 60 * 60_000).toISOString();
    const holderContext: EvidenceContext = {
      endpoint: `/onchain/networks/solana/tokens/${tokenMint}/holders_chart`,
      paramsWithoutKey: { days: "7" },
      fetchedAt: timestamp,
    };
    await store.appendHolderHistory(tokenMint, [{
      ts: evidence(timestamp, holderContext, `/holder/${position}/ts`),
      holderCount: evidence(holders[position]!, holderContext, `/holder/${position}/count`),
    }]);

    const concentrationContext: EvidenceContext = {
      endpoint: `/onchain/networks/solana/tokens/${tokenMint}/top_holders`,
      paramsWithoutKey: { holders: "40" },
      fetchedAt: timestamp,
    };
    await store.appendConcentration(tokenMint, {
      ts: evidence(timestamp, concentrationContext, `/concentration/${position}/ts`),
      top10Pct: evidence(concentrations[position]!, concentrationContext, `/concentration/${position}/top10`),
      top1Pct: evidence(4, concentrationContext, `/concentration/${position}/top1`),
      excludedLabels: evidence([], concentrationContext, `/concentration/${position}/excluded`),
    });

    const liquidityContext: EvidenceContext = {
      endpoint: `/onchain/networks/solana/pools/pool-${index}`,
      paramsWithoutKey: { include_composition: "true" },
      fetchedAt: timestamp,
    };
    await store.appendLiquidity(tokenMint, {
      ts: evidence(timestamp, liquidityContext, `/liquidity/${position}/ts`),
      poolAddress: evidence(`pool-${index}`, liquidityContext, `/liquidity/${position}/pool`),
      reserveUsd: evidence(liquidities[position]!, liquidityContext, `/liquidity/${position}/reserve`),
      baseLiqUsd: evidence(liquidities[position]! / 2, liquidityContext, `/liquidity/${position}/base`),
      quoteLiqUsd: evidence(liquidities[position]! / 2, liquidityContext, `/liquidity/${position}/quote`),
    });
  }
}

describe("poll coverage and portfolio reconciliation", () => {
  it("exports aligned verdict, poll-health, and portfolio totals for all tracked mints", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-coverage-"));
    const mints = Array.from({ length: 17 }, (_, index) => trackedMint(index));
    const watchlistPath = join(directory, "watchlist.txt");
    const trackedUniversePath = join(directory, "tracked-universe.json");
    const snapshotRoot = join(directory, "snapshots");
    const outputDirectory = join(directory, "web", "data");
    const snapshotHtmlPath = join(directory, "index.html");
    const pollResultsPath = join(directory, "poll-results.json");
    const pollHealthPath = join(directory, "poll-health.json");
    const baseTime = Date.now() - 10 * 60_000;
    await mkdir(outputDirectory, { recursive: true });
    await copyFile(join(process.cwd(), "web", "index.html"), snapshotHtmlPath);
    await writeFile(watchlistPath, `${mints[0]}\n`, "utf8");
    await writeFile(trackedUniversePath, JSON.stringify({
      updatedAt: new Date(baseTime).toISOString(),
      trackedMints: mints.map((mintAddress, index) => ({
        mintAddress,
        source: index === 0 ? "watchlist" : "megafilter",
        trackingSince: new Date(baseTime - 100 * 60 * 60_000).toISOString(),
      })),
    }), "utf8");
    const snapshotStore = new SnapshotStore(snapshotRoot);
    for (let index = 0; index < mints.length; index += 1) {
      await writeObservations(snapshotStore, mints[index]!, index, baseTime);
    }
    await writeFile(pollResultsPath, JSON.stringify(mints.map((tokenMint, index) => {
      const status = index === 4 ? "failed" : index === 5 ? "partial" : index === 3 ? "warming_up" : "ok";
      return {
        mint: tokenMint,
        status,
        errorCount: status === "failed" || status === "partial" ? 1 : 0,
        errorCategories: status === "failed"
          ? ["poll_failed"]
          : status === "partial" ? ["pool_discovery_incomplete"] : [],
        requestsUsed: status === "failed" ? 0 : 3,
      };
    })), "utf8");
    await writeFile(pollHealthPath, JSON.stringify({
      status: "partial",
      at: new Date(baseTime).toISOString(),
      polledCount: 16,
      failedCount: 2,
      totalWatchlist: 17,
      errorCategories: ["pool_discovery_incomplete", "poll_failed"],
    }), "utf8");

    await exportWebData({
      watchlistPath,
      trackedUniversePath,
      snapshotRoot,
      pollResultsPath,
      pollHealthPath,
      pollerStatePath: join(directory, "missing-poller-state.json"),
      incidentLedgerPath: join(directory, "missing-incidents.json"),
      simulationPath: join(directory, "missing-simulation.json"),
      simulationsDirectoryPath: join(directory, "missing-simulations"),
      scenarioDirectory: join(process.cwd(), "scenarios"),
      outputDirectory,
      snapshotHtmlPath,
      policy,
      evaluatedAt: new Date(baseTime).toISOString(),
      exportedAt: new Date(baseTime).toISOString(),
    });

    const summary = JSON.parse(
      await readFile(join(outputDirectory, "live-summary.json"), "utf8"),
    ) as {
      tokens: Array<{ verdict: string; pollStatus: string; pollErrorCategories: string[] }>;
      watchlistCounts: { tracked: number; scored: number; warming: number; errored: number };
      pollHealth: {
        status: string;
        polledCount: number;
        failedCount: number;
        totalWatchlist: number;
        errorCategories: string[];
      };
    };
    const verdicts = summary.tokens.reduce<Record<string, number>>((counts, token) => {
      counts[token.verdict] = (counts[token.verdict] ?? 0) + 1;
      return counts;
    }, {});
    expect(summary.tokens).toHaveLength(17);
    expect(verdicts).toEqual({
      SAFE: 14,
      WATCH: 1,
      EXIT: 1,
      INSUFFICIENT_DATA: 1,
    });
    expect(summary.watchlistCounts).toEqual({
      tracked: 17,
      scored: 16,
      warming: 1,
      errored: 2,
    });
    expect(summary.watchlistCounts.scored + summary.watchlistCounts.warming)
      .toBe(summary.watchlistCounts.tracked);
    expect(summary.pollHealth).toEqual({
      status: "partial",
      polledCount: 16,
      failedCount: 2,
      totalWatchlist: 17,
      errorCategories: ["pool_discovery_incomplete", "poll_failed"],
    });
    expect(summary.tokens[4]).toMatchObject({
      pollStatus: "failed",
      pollErrorCategories: ["poll_failed"],
    });
    expect(summary.tokens[5]).toMatchObject({
      pollStatus: "partial",
      pollErrorCategories: ["pool_discovery_incomplete"],
    });

    const htmlOutput = await readFile(snapshotHtmlPath, "utf8");
    expect(htmlOutput).toContain('<dd id="portfolio-safe">14</dd>');
    expect(htmlOutput).toContain('<dd id="portfolio-watch">1</dd>');
    expect(htmlOutput).toContain('<dd id="portfolio-exit">1</dd>');
    expect(htmlOutput).toContain('<dd id="portfolio-insufficient">1</dd>');
    expect(htmlOutput).toContain(
      'id="status-watchlist" class="mono">17 tracked · 16 scored · 1 warming up · 2 errored</span>',
    );
  });

  it("renders all exported verdicts in the dashboard distribution and reports poll reasons", () => {
    const tokens = [
      ...Array.from({ length: 14 }, (_, index) => ({
        tokenAddress: trackedMint(index),
        verdict: "SAFE",
      })),
      { tokenAddress: trackedMint(14), verdict: "WATCH" },
      { tokenAddress: trackedMint(15), verdict: "EXIT" },
      { tokenAddress: trackedMint(16), verdict: "INSUFFICIENT_DATA" },
    ];
    let chartHtml = "";
    const renderDistribution = appFunction<(items: typeof tokens) => void>(
      "renderDistribution",
      {
        portfolio: {
          rollupPortfolio: (items: typeof tokens) => items.reduce((counts, token) => {
            if (token.verdict === "SAFE") counts.SAFE += 1;
            else if (token.verdict === "WATCH") counts.WATCH += 1;
            else if (token.verdict === "EXIT") counts.EXIT += 1;
            else counts.INSUFFICIENT_DATA += 1;
            return counts;
          }, { SAFE: 0, WATCH: 0, EXIT: 0, INSUFFICIENT_DATA: 0 }),
        },
        summary: { dataAsOf: "2026-12-13T00:00:00.000Z" },
        esc: (value: unknown) => String(value).replace(/[&<>"']/g, (character) => ({
          "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
        })[character] ?? character),
        document: { querySelector: () => ({ set innerHTML(value: string) { chartHtml = value; } }) },
      },
    );
    renderDistribution(tokens);
    expect(chartHtml).toContain("Distribution of 17 tracked mints");
    expect(chartHtml).toContain("<strong>14</strong>");
    expect(chartHtml).toContain("<strong>1</strong>");

    const selected = new Set<string>();
    const portfolioCountElements = {
      SAFE: { textContent: "" },
      WATCH: { textContent: "" },
      EXIT: { textContent: "" },
      INSUFFICIENT_DATA: { textContent: "" },
    };
    const renderPortfolio = appFunction<() => void>("renderPortfolio", {
      summary: { tokens },
      portfolioInitialized: false,
      selectedPortfolioMints: selected,
      trackedMintSearch: { value: "" },
      trackedMintSearchStatus: { textContent: "" },
      trackedMintResults: { innerHTML: "" },
      portfolioCounts: portfolioCountElements,
      portfolio: {
        searchTrackedMints: (items: typeof tokens) => items,
        rollupPortfolio: (items: typeof tokens, selectedMints: Set<string>) =>
          items.reduce((counts, token) => {
            if (!selectedMints.has(token.tokenAddress)) return counts;
            if (token.verdict === "SAFE") counts.SAFE += 1;
            else if (token.verdict === "WATCH") counts.WATCH += 1;
            else if (token.verdict === "EXIT") counts.EXIT += 1;
            else counts.INSUFFICIENT_DATA += 1;
            return counts;
          }, { SAFE: 0, WATCH: 0, EXIT: 0, INSUFFICIENT_DATA: 0 }),
      },
      sortTokens: (items: typeof tokens) => items,
      esc: (value: unknown) => String(value),
      copyMintButton: () => "",
      verdictClass: () => "safe",
    });
    renderPortfolio();
    expect(selected.size).toBe(17);
    expect(portfolioCountElements).toEqual({
      SAFE: { textContent: "14" },
      WATCH: { textContent: "1" },
      EXIT: { textContent: "1" },
      INSUFFICIENT_DATA: { textContent: "1" },
    });

    const pollCoverageLine = appFunction<(token: {
      pollStatus: string;
      pollErrorCategories: string[];
    }) => string>("pollCoverageLine", {
      esc: (value: unknown) => String(value).replace(/[&<>"']/g, (character) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
      })[character] ?? character),
    });
    expect(pollCoverageLine({
      pollStatus: "partial",
      pollErrorCategories: ["pool_discovery_incomplete"],
    })).toContain("Pool discovery was incomplete");
  });

  it("renders archived incident transitions with shortened mint, times, factors, and evidence action", () => {
    const incident = {
      incidentId: "incident-id",
      tokenMint: mint,
      symbol: "TOKEN",
      status: "RECOVERED",
      detectedAt: "2026-12-12T08:07:22.378Z",
      confirmedAt: "2026-12-12T08:07:22.378Z",
      resolvedAt: "2026-12-12T09:07:27.463Z",
      triggeringFactors: [{
        factor: "holderTrend.change72hPct",
        value: -30,
        threshold: -20,
        phase: "CONFIRMATION",
      }],
      thresholdsAtDetection: { holderTrend: { change72hPct: -20 } },
      evidenceRefs: [{
        metric: "holderCount",
        endpoint: "/onchain/networks/solana/tokens/mint/holders_chart",
        params: { days: "7" },
        timestamp: "2026-12-12T08:07:22.378Z",
        observationId: "observation-1",
      }],
      archivedSeries: [{
        observationId: "observation-1",
        timestamp: "2026-12-12T08:07:22.378Z",
        metric: "holderCount",
        value: 7000,
      }],
    };
    const context: Record<string, unknown> = {
      esc: (value: unknown) => String(value).replace(/[&<>"']/g, (character) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
      })[character] ?? character),
      formatIncidentTime: (value: string) => `formatted:${value}`,
      incidentStatusClass: () => "safe",
      thresholdRows: () => "<li>Holder threshold</li>",
      evidenceButton: () => '<a href="#evidence">Evidence trace</a>',
      copyMintButton: () => "",
    };
    const renderIncidentCard = appFunction<(value: typeof incident) => string>(
      "renderIncidentCard",
      context,
    );
    let rendered = "";
    const ledgerContext: Record<string, unknown> = {
      ...context,
      summary: { incidentLedger: { activeConfirmedCount: 0, recoveredCount: 1 } },
      incidentRecords: () => [incident],
      archivedIncidents: () => [incident],
      incidentHistoryCount: { textContent: "" },
      incidentReplayModeButton: { disabled: false },
      incidentHistoryNote: { textContent: "" },
      incidentHistoryList: { set innerHTML(value: string) { rendered = value; } },
      renderIncidentCard,
    };
    appFunction<() => void>("renderIncidentLedger", ledgerContext)();

    expect(rendered).toContain("RECOVERED");
    expect(rendered).toContain(`${mint.slice(0, 5)}…${mint.slice(-5)}`);
    expect(rendered).not.toContain(`<code title="${mint}">${mint}</code>`);
    expect(rendered).toContain("Original EXIT timestamp");
    expect(rendered).toContain("2026-12-12T08:07:22.378Z");
    expect(rendered).toContain("Holder Trend Change72h Pct");
    expect(rendered).toContain("Evidence trace");
    expect(html).toContain('id="incident-history-list"');
    for (const route of ["dashboard", "watchlist", "agent-report", "dry-run-gate", "evidence"]) {
      expect(html).toContain(`href="#${route}"`);
    }
  });
});
