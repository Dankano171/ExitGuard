import { copyFile, cp, mkdtemp, readFile, mkdir, readdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { evidenced, type EvidenceContext } from "../src/evidence/evidence.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { SnapshotStore } from "../src/store/snapshot-store.js";
import { exportWebData, sortTokensByVerdict } from "../src/web/export.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const pool = "PoolAddressForDashboardTest";
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const policy = parseRiskPolicy(
  JSON.parse(await readFile(new URL("../config/policy.json", import.meta.url), "utf8")) as unknown,
);
let directory = "";

function additionalMint(index: number): string {
  return `${mint.slice(0, -1)}${BASE58[index]}`;
}

async function writeTrackedUniverse(path: string, mints: string[]): Promise<void> {
  await writeFile(path, JSON.stringify({
    updatedAt: "2026-12-06T00:00:00.000Z",
    trackedMints: mints.map((mintAddress, index) => ({
      mintAddress,
      source: index === 0 ? "watchlist" : "megafilter",
      trackingSince: "2026-12-01T00:00:00.000Z",
    })),
  }), "utf8");
}

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

function assertNoSensitiveFieldNames(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertNoSensitiveFieldNames(item);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [name, child] of Object.entries(value)) {
    expect(name).not.toMatch(/key|secret|wallet|raw|report/i);
    assertNoSensitiveFieldNames(child);
  }
}

async function webFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? webFiles(path) : [path];
  }));
  return nested.flat();
}

interface PollStatusFixture {
  mints: [string, string, string];
  snapshotHtmlPath: string;
  outputDirectory: string;
  watchlistPath: string;
  trackedUniversePath: string;
  snapshotRoot: string;
  pollerStatePath: string;
  pollResultsPath: string;
  pollHealthPath: string;
  simulationPath: string;
  simulationsDirectoryPath: string;
}

async function createPollStatusFixture(
  directory: string,
  includeObservations: boolean,
): Promise<PollStatusFixture> {
  const mints: [string, string, string] = [
    mint,
    additionalMint(1),
    additionalMint(2),
  ];
  const fixture: PollStatusFixture = {
    mints,
    snapshotHtmlPath: join(directory, "index.html"),
    outputDirectory: join(directory, "web", "data"),
    watchlistPath: join(directory, "watchlist.txt"),
    trackedUniversePath: join(directory, "tracked-universe.json"),
    snapshotRoot: join(directory, "snapshots"),
    pollerStatePath: join(directory, "poller-state.json"),
    pollResultsPath: join(directory, "poll-results.json"),
    pollHealthPath: join(directory, "poll-health.json"),
    simulationPath: join(directory, "live-simulation.json"),
    simulationsDirectoryPath: join(directory, "simulations"),
  };
  const latest = Date.now() - 10 * 60_000;
  const trackingSince = new Date(latest - 100 * 60 * 60_000).toISOString();
  await mkdir(fixture.outputDirectory, { recursive: true });
  await copyFile(join(process.cwd(), "web", "index.html"), fixture.snapshotHtmlPath);
  await writeFile(fixture.watchlistPath, `${mints.join("\n")}\n`, "utf8");
  await writeFile(fixture.trackedUniversePath, JSON.stringify({
    updatedAt: new Date(latest).toISOString(),
    trackedMints: mints.map((mintAddress) => ({
      mintAddress,
      source: "watchlist",
      trackingSince,
    })),
  }), "utf8");

  if (includeObservations) {
    const store = new SnapshotStore(fixture.snapshotRoot);
    for (let mintIndex = 0; mintIndex < mints.length; mintIndex += 1) {
      const currentMint = mints[mintIndex]!;
      for (let hour = -80; hour <= 0; hour += 1) {
        const timestamp = new Date(latest + hour * 60 * 60_000).toISOString();
        const holderContext: EvidenceContext = {
          endpoint: `/onchain/networks/solana/tokens/${currentMint}/holders_chart`,
          paramsWithoutKey: { days: "7" },
          fetchedAt: timestamp,
        };
        const holderCount = mintIndex === 1 ? 1_000 - 5 * hour : 20_000;
        await store.appendHolderHistory(currentMint, [{
          ts: evidenced(timestamp, holderContext, timestamp, `/fixture/${mintIndex}/${hour}/ts`),
          holderCount: evidenced(
            holderCount,
            holderContext,
            holderCount,
            `/fixture/${mintIndex}/${hour}/holders`,
          ),
        }]);

        if (mintIndex === 2 || hour < -60) continue;
        const concentrationContext: EvidenceContext = {
          endpoint: `/onchain/networks/solana/tokens/${currentMint}/top_holders`,
          paramsWithoutKey: { holders: "40" },
          fetchedAt: timestamp,
        };
        const members = Array.from({ length: 10 }, (_, index) => ({
          address: `fixture-holder-${mintIndex}-${index}`,
          rank: index + 1,
          percentage: 5,
        }));
        await store.appendConcentration(currentMint, {
          ts: evidenced(timestamp, concentrationContext, timestamp, `/fixture/${mintIndex}/${hour}/ts`),
          top10Pct: evidenced(50, concentrationContext, 50, `/fixture/${mintIndex}/${hour}/top10`),
          top1Pct: evidenced(5, concentrationContext, 5, `/fixture/${mintIndex}/${hour}/top1`),
          excludedLabels: evidenced([], concentrationContext, [], `/fixture/${mintIndex}/${hour}/excluded`),
          members: evidenced(members, concentrationContext, members, `/fixture/${mintIndex}/${hour}/members`),
        });
        const liquidityContext: EvidenceContext = {
          endpoint: `/onchain/networks/solana/pools/${pool}`,
          paramsWithoutKey: { include_composition: "true" },
          fetchedAt: timestamp,
        };
        const reserveUsd = mintIndex === 1
          ? 500_000 * Math.pow(1.015, -hour)
          : 500_000;
        await store.appendLiquidity(currentMint, {
          ts: evidenced(timestamp, liquidityContext, timestamp, `/fixture/${mintIndex}/${hour}/ts`),
          poolAddress: evidenced(pool, liquidityContext, pool, `/fixture/${mintIndex}/${hour}/pool`),
          reserveUsd: evidenced(reserveUsd, liquidityContext, reserveUsd, `/fixture/${mintIndex}/${hour}/reserve`),
          baseLiqUsd: evidenced(250_000, liquidityContext, 250_000, `/fixture/${mintIndex}/${hour}/base`),
          quoteLiqUsd: evidenced(250_000, liquidityContext, 250_000, `/fixture/${mintIndex}/${hour}/quote`),
        });
      }
    }
  }
  return fixture;
}

async function addShortHistoryBlockerFixture(fixture: PollStatusFixture): Promise<void> {
  const currentMint = fixture.mints[0];
  const latest = Date.now() - 10 * 60_000;
  const trackingSince = new Date(latest - 100 * 60 * 60_000).toISOString();
  await writeFile(fixture.watchlistPath, `${currentMint}\n`, "utf8");
  await writeFile(fixture.trackedUniversePath, JSON.stringify({
    updatedAt: new Date(latest).toISOString(),
    trackedMints: [{ mintAddress: currentMint, source: "watchlist", trackingSince }],
  }), "utf8");

  const store = new SnapshotStore(fixture.snapshotRoot);
  for (const hour of [-25, 0]) {
    const timestamp = new Date(latest + hour * 60 * 60_000).toISOString();
    const context: EvidenceContext = {
      endpoint: `/onchain/networks/solana/tokens/${currentMint}/top_holders`,
      paramsWithoutKey: { holders: "40" },
      fetchedAt: timestamp,
    };
    const members = Array.from({ length: 10 }, (_, index) => ({
      address: `blocker-holder-${index}`,
      rank: index + 1,
      percentage: 5,
    }));
    await store.appendConcentration(currentMint, {
      ts: evidenced(timestamp, context, timestamp, `/blocker/${hour}/ts`),
      top10Pct: evidenced(50, context, 50, `/blocker/${hour}/top10`),
      top1Pct: evidenced(5, context, 5, `/blocker/${hour}/top1`),
      excludedLabels: evidenced([], context, [], `/blocker/${hour}/excluded`),
      members: evidenced(members, context, members, `/blocker/${hour}/members`),
    });
  }

  for (let hour = -12; hour <= 0; hour += 1) {
    const timestamp = new Date(latest + hour * 60 * 60_000).toISOString();
    const context: EvidenceContext = {
      endpoint: `/onchain/networks/solana/tokens/${currentMint}/holders_chart`,
      paramsWithoutKey: { days: "7" },
      fetchedAt: timestamp,
    };
    await store.appendHolderHistory(currentMint, [{
      ts: evidenced(timestamp, context, timestamp, `/blocker/${hour}/holder-ts`),
      holderCount: evidenced(20_000, context, 20_000, `/blocker/${hour}/holders`),
    }]);
  }
}

async function exportPollStatusFixture(
  fixture: PollStatusFixture,
  status: "success" | "partial" | "failure",
): Promise<string> {
  const lastPollAt = new Date().toISOString();
  const message = status === "partial"
    ? "1 of 3 mints errored"
    : status === "failure"
      ? "Poll step failed before exporting results"
      : undefined;
  await writeFile(fixture.pollHealthPath, JSON.stringify({
    status,
    at: lastPollAt,
    ...(message ? { message } : {}),
  }), "utf8");
  if (status !== "failure") {
    await writeFile(fixture.pollResultsPath, JSON.stringify(fixture.mints.map((mintAddress, index) => ({
      mint: mintAddress,
      verdict: index === 1 ? "EXIT" : index === 2 ? "INSUFFICIENT_DATA" : "SAFE",
      errorCount: status === "partial" && index === 0 ? 1 : 0,
    }))), "utf8");
  }
  await exportWebData({
    watchlistPath: fixture.watchlistPath,
    trackedUniversePath: fixture.trackedUniversePath,
    snapshotRoot: fixture.snapshotRoot,
    pollerStatePath: fixture.pollerStatePath,
    pollResultsPath: fixture.pollResultsPath,
    pollHealthPath: fixture.pollHealthPath,
    simulationPath: fixture.simulationPath,
    simulationsDirectoryPath: fixture.simulationsDirectoryPath,
    scenarioDirectory: join(process.cwd(), "scenarios"),
    outputDirectory: fixture.outputDirectory,
    snapshotHtmlPath: fixture.snapshotHtmlPath,
    policy,
  });
  return readFile(fixture.snapshotHtmlPath, "utf8");
}

async function addTurnoverEvidence(fixture: PollStatusFixture): Promise<void> {
  const store = new SnapshotStore(fixture.snapshotRoot);
  const currentMint = fixture.mints[0];
  const latest = Date.now() - 10 * 60_000;
  for (let hour = -80; hour <= 0; hour += 1) {
    const timestamp = new Date(latest + hour * 60 * 60_000).toISOString();
    const context: EvidenceContext = {
      endpoint: `/onchain/networks/solana/tokens/${currentMint}/holders_chart`,
      paramsWithoutKey: { days: "7" },
      fetchedAt: timestamp,
    };
    await store.appendHolderHistory(currentMint, [{
      ts: evidenced(timestamp, context, timestamp, `/turnover/${hour}/ts`),
      holderCount: evidenced(20_000, context, 20_000, `/turnover/${hour}/holders`),
    }]);
  }

  const firstWallets = Array.from({ length: 10 }, (_, index) => ({
    address: `turnover-old-${index}`,
    rank: index + 1,
    percentage: 5,
  }));
  const latestWallets = [
    ...firstWallets.slice(0, 4),
    ...Array.from({ length: 6 }, (_, index) => ({
      address: `turnover-new-${index}`,
      rank: index + 5,
      percentage: 0.5,
    })),
  ];
  for (const [hour, members] of [[-24, firstWallets], [0, latestWallets]] as const) {
    const timestamp = new Date(latest + hour * 60 * 60_000).toISOString();
    const context: EvidenceContext = {
      endpoint: `/onchain/networks/solana/tokens/${currentMint}/top_holders`,
      paramsWithoutKey: { holders: "40" },
      fetchedAt: timestamp,
    };
    const top10Pct = members.reduce((sum, member) => sum + member.percentage, 0);
    await store.appendConcentration(currentMint, {
      ts: evidenced(timestamp, context, timestamp, `/turnover/${hour}/concentration-ts`),
      top10Pct: evidenced(top10Pct, context, top10Pct, `/turnover/${hour}/top10`),
      top1Pct: evidenced(5, context, 5, `/turnover/${hour}/top1`),
      excludedLabels: evidenced([], context, [], `/turnover/${hour}/excluded`),
      members: evidenced(members, context, members, `/turnover/${hour}/members`),
    });

    const liquidityContext: EvidenceContext = {
      endpoint: `/onchain/networks/solana/pools/${pool}`,
      paramsWithoutKey: { include_composition: "true" },
      fetchedAt: timestamp,
    };
    const reserveUsd = hour === -24 ? 500_000 : 350_000;
    await store.appendLiquidity(currentMint, {
      ts: evidenced(timestamp, liquidityContext, timestamp, `/turnover/${hour}/liquidity-ts`),
      poolAddress: evidenced(pool, liquidityContext, pool, `/turnover/${hour}/pool`),
      reserveUsd: evidenced(reserveUsd, liquidityContext, reserveUsd, `/turnover/${hour}/reserve`),
      baseLiqUsd: evidenced(reserveUsd / 2, liquidityContext, reserveUsd / 2, `/turnover/${hour}/base`),
      quoteLiqUsd: evidenced(reserveUsd / 2, liquidityContext, reserveUsd / 2, `/turnover/${hour}/quote`),
    });
  }
}

describe("static web data export", () => {
  it("passes a tracked-universe path to every exporter call", async () => {
    const source = ts.createSourceFile(
      "web-export.test.ts",
      await readFile(new URL(import.meta.url), "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const exportCalls: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "exportWebData"
      ) {
        exportCalls.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);

    expect(exportCalls.length).toBeGreaterThan(0);
    for (const call of exportCalls) {
      const options = call.arguments[0];
      expect(options && ts.isObjectLiteralExpression(options)).toBe(true);
      if (!options || !ts.isObjectLiteralExpression(options)) continue;
      expect(options.properties.some((property) =>
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
        ts.isIdentifier(property.name) &&
        property.name.text === "trackedUniversePath"
      )).toBe(true);
    }
  });

  it("preserves status IDs when exporting the same web directory repeatedly", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-idempotent-"));
    const webDirectory = join(directory, "web");
    await cp(join(process.cwd(), "web"), webDirectory, { recursive: true });

    const watchlistPath = join(directory, "watchlist.txt");
    const trackedUniversePath = join(directory, "tracked-universe.json");
    await writeFile(watchlistPath, "", "utf8");
    await writeTrackedUniverse(trackedUniversePath, []);
    const snapshotHtmlPath = join(webDirectory, "index.html");
    const statusIdsBefore = [...(await readFile(snapshotHtmlPath, "utf8"))
      .matchAll(/\bid="(status-[^"]+)"/g)]
      .map((match) => match[1]);
    const exportOptions = {
      watchlistPath,
      trackedUniversePath,
      snapshotRoot: join(directory, "snapshots"),
      pollerStatePath: join(directory, "missing-poller-state.json"),
      pollResultsPath: join(directory, "missing-poll-results.json"),
      pollHealthPath: join(directory, "missing-poll-health.json"),
      simulationPath: join(directory, "missing-live-simulation.json"),
      simulationsDirectoryPath: join(directory, "missing-simulations"),
      scenarioDirectory: join(process.cwd(), "scenarios"),
      outputDirectory: join(webDirectory, "data"),
      snapshotHtmlPath,
      policy,
    };

    await exportWebData({ ...exportOptions, trackedUniversePath });
    await exportWebData({ ...exportOptions, trackedUniversePath });

    const secondExport = await readFile(snapshotHtmlPath, "utf8");
    const statusIdsAfter = [...secondExport.matchAll(/\bid="(status-[^"]+)"/g)]
      .map((match) => match[1]);
    expect(statusIdsBefore).toEqual([
      "status-age",
      "status-watchlist",
      "status-requests",
      "status-last-poll",
    ]);
    expect(statusIdsAfter).toEqual(statusIdsBefore);
    expect(secondExport).toContain(
      'id="status-watchlist" class="mono">0 tracked · 0 scored · 0 warming up · 0 errored</span>',
    );
  });

  it("sorts verdicts by urgency and preserves order within a verdict", () => {
    const tokens = [
      { mint: "safe-1", verdict: "SAFE" },
      { mint: "watch-1", verdict: "WATCH" },
      { mint: "exit-1", verdict: "EXIT" },
      { mint: "safe-2", verdict: "SAFE" },
      { mint: "warming-1", verdict: "INSUFFICIENT_DATA" },
      { mint: "exit-2", verdict: "EXIT" },
    ];

    expect(sortTokensByVerdict(tokens).map((token) => token.mint)).toEqual([
      "exit-1",
      "exit-2",
      "watch-1",
      "safe-1",
      "safe-2",
      "warming-1",
    ]);
  });

  it("exports an honest no-live-data state when the snapshot cache is empty", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-empty-"));
    const scenarioDirectory = join(process.cwd(), "scenarios");
    const snapshotRoot = join(directory, "snapshots");
    const outputDirectory = join(directory, "web", "data");
    const simulationsDirectory = join(directory, "simulations");
    const snapshotHtmlPath = join(directory, "index.html");
    const trackedMints = [mint, ...Array.from({ length: 10 }, (_, index) => additionalMint(index))];
    const takerWallet = "CLNEVwuSAiGsvPtE74yLhda4beNfd8qfZXVKkUcAJZDL";
    const apiKeyPattern = "jup_test_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    await mkdir(outputDirectory, { recursive: true });
    await mkdir(simulationsDirectory, { recursive: true });
    const watchlistPath = join(directory, "watchlist.txt");
    await writeFile(watchlistPath, `${mint}\n`, "utf8");
    const trackedUniversePath = join(directory, "tracked-universe.json");
    await writeTrackedUniverse(trackedUniversePath, trackedMints);
    await copyFile(join(process.cwd(), "web", "index.html"), snapshotHtmlPath);
    await writeFile(join(simulationsDirectory, "cached.json"), JSON.stringify({
      mint,
      timestamp: new Date(Date.now() - 10 * 60_000).toISOString(),
      simulationVerdict: "FAIL",
      liveSendStatus: "LOCKED",
      riskVerdictInformational: "INSUFFICIENT_DATA",
      gateResults: [{ name: "Solana RPC simulation succeeded with unitsConsumed", passed: false }],
      clampedAmountRaw: "5000000",
      clampedUsdValue: null,
      unitsConsumed: null,
      serializedByteLength: null,
      outUsdValue: null,
      priceImpactPct: null,
      logLines: [`taker ${takerWallet}`, `key ${apiKeyPattern}`],
      takerAddress: { first4: "CLNE", last4: "JZDL" },
      attemptsMade: 2,
      verdict: "FAIL",
      reason: "no route",
    }), "utf8");

    await exportWebData({
      watchlistPath,
      trackedUniversePath,
      snapshotRoot,
      pollerStatePath: join(directory, "missing-poller-state.json"),
      pollHealthPath: join(directory, "missing-poll-health.json"),
      simulationPath: join(directory, "missing-live-simulation.json"),
      simulationsDirectoryPath: simulationsDirectory,
      scenarioDirectory,
      outputDirectory,
      snapshotHtmlPath,
      policy,
      evaluatedAt: "2026-12-06T00:00:00.000Z",
    });

    const summary = JSON.parse(await readFile(join(outputDirectory, "live-summary.json"), "utf8")) as {
      status: string;
      message: string;
      lastPoll: { status: string; at: string | null };
      tokens: Array<{
        tokenAddress: string;
        verdict: string;
        factors: Record<string, { status: string }>;
      }>;
      executorPreviews: Array<{
        tokenAddress: string;
        snapshotEvaluation: { timestamp: string; verdict: string };
        simulation: {
          simulationVerdict: string;
          verdict: string;
          reason: string;
          ageMinutes: number;
          attemptsMade: number;
          clampedAmountBaseUnits: string;
        } | null;
      }>;
    };
    expect(summary.status).toBe("no-live-data");
    expect(summary.tokens).toHaveLength(trackedMints.length);
    expect(summary.tokens.map((token) => token.tokenAddress)).toEqual(trackedMints);
    expect(summary.tokens.every((token) =>
      token.verdict === "INSUFFICIENT_DATA" &&
      Object.values(token.factors).every((factor) => factor.status === "UNAVAILABLE")
    )).toBe(true);
    expect(summary.message).toContain("No poll snapshot cache");
    expect(summary.lastPoll).toEqual({ status: "unknown", at: null });
    expect(summary.executorPreviews).toHaveLength(trackedMints.length);
    expect(summary.executorPreviews.find((preview) => preview.tokenAddress === mint)).toMatchObject({
      tokenAddress: mint,
      snapshotEvaluation: { verdict: "INSUFFICIENT_DATA" },
      simulation: {
        simulationVerdict: "Simulation failed: no route",
        verdict: "FAIL",
        reason: "no route",
        ageMinutes: 10,
        attemptsMade: 2,
        clampedAmountBaseUnits: "5000000",
      },
    });
    expect(summary.executorPreviews
      .filter((preview) => preview.tokenAddress !== mint)
      .every((preview) => preview.simulation === null)).toBe(true);
    assertNoSensitiveFieldNames(summary);
    const html = await readFile(snapshotHtmlPath, "utf8");
    const liveSummary = await readFile(join(outputDirectory, "live-summary.json"), "utf8");
    const bundledData = await readFile(join(directory, "web", "data.js"), "utf8");
    const exportedPreview = JSON.parse(liveSummary) as {
      executorPreviews: Array<{ simulation: { logLines: string[] } }>;
    };
    expect(html).toContain("Dfh5&hellip;pump");
    expect(liveSummary).not.toContain(takerWallet);
    expect(liveSummary).not.toContain(apiKeyPattern);
    expect(bundledData).not.toContain(takerWallet);
    expect(bundledData).not.toContain(apiKeyPattern);
    expect(exportedPreview.executorPreviews[0]!.simulation.logLines).toEqual([
      "taker [redacted]",
      "key [redacted]",
    ]);
  });

  it("exports only derived live and synthetic replay data", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-export-"));
    const scenarioDirectory = join(process.cwd(), "scenarios");
    const snapshotRoot = join(directory, "snapshots");
    const outputDirectory = join(directory, "web", "data");
    const snapshotHtmlPath = join(directory, "index.html");
    await mkdir(snapshotRoot, { recursive: true });
    const watchlistPath = join(directory, "watchlist.txt");
    await writeFile(watchlistPath, `${mint}\n${mint}\n`, "utf8");
    const trackedMints = [mint, additionalMint(11)];
    const trackedUniversePath = join(directory, "tracked-universe.json");
    await writeTrackedUniverse(trackedUniversePath, trackedMints);
    await copyFile(join(process.cwd(), "web", "index.html"), snapshotHtmlPath);

    await exportWebData({
      watchlistPath,
      trackedUniversePath,
      snapshotRoot,
      pollerStatePath: join(directory, "missing-poller-state.json"),
      pollHealthPath: join(directory, "missing-poll-health.json"),
      simulationPath: join(directory, "missing-live-simulation.json"),
      simulationsDirectoryPath: join(directory, "missing-simulations"),
      scenarioDirectory,
      outputDirectory,
      snapshotHtmlPath,
      policy,
      evaluatedAt: "2026-12-06T00:00:00.000Z",
    });

    const summary = JSON.parse(await readFile(join(outputDirectory, "live-summary.json"), "utf8")) as unknown;
    const slowRug = JSON.parse(await readFile(join(outputDirectory, "replay-slow-rug.json"), "utf8")) as unknown;
    const priceCrash = JSON.parse(await readFile(join(outputDirectory, "replay-price-crash.json"), "utf8")) as unknown;
    const bundledData = await readFile(join(directory, "web", "data.js"), "utf8");
    const html = await readFile(snapshotHtmlPath, "utf8");
    const outputs = { summary, slowRug, priceCrash, bundledData };
    const replayTimeline = (slowRug as {
      timeline: Array<{ factors: Record<string, { status: string; unavailableReason: string | null }> }>;
    }).timeline;

    expect(summary).toHaveProperty("tokens");
    expect(summary).toHaveProperty("exportedAt");
    expect((summary as { tokens: unknown[] }).tokens).toHaveLength(trackedMints.length);
    expect(html).toContain("Dfh5&hellip;pump");
    expect(slowRug).toHaveProperty("label", "SYNTHETIC");
    expect(priceCrash).toHaveProperty("label", "SYNTHETIC");
    expect(replayTimeline.length).toBeGreaterThan(0);
    expect(replayTimeline.flatMap((point) => Object.values(point.factors))
      .every((factor) =>
        ["AVAILABLE", "UNAVAILABLE"].includes(factor.status) &&
        (factor.unavailableReason === null || typeof factor.unavailableReason === "string"),
      )).toBe(true);
    expect(bundledData).toContain("window.EXITGUARD_DATA");
    assertNoSensitiveFieldNames(outputs);
    expect(JSON.stringify(outputs)).not.toContain("rawValue");
    expect(JSON.stringify(outputs)).not.toMatch(/raw[\s_-]*(?:body|response|payload)/i);
    expect(JSON.stringify(outputs)).not.toContain("excludedLabels");
    expect(JSON.stringify(outputs)).not.toContain("test-holder-");
    expect(JSON.stringify(outputs)).not.toContain("AGENT_WALLET");
    expect(JSON.stringify(outputs)).not.toContain("reports/");
  });

  it("exports downsampled derived series and only the persisted request total", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-series-"));
    const snapshotRoot = join(directory, "snapshots");
    const outputDirectory = join(directory, "web", "data");
    const snapshotHtmlPath = join(directory, "index.html");
    const watchlistPath = join(directory, "watchlist.txt");
    const pollerStatePath = join(directory, "poller-state.json");
    const trackedMints = [mint];
    const trackedUniversePath = join(directory, "tracked-universe.json");
    await writeTrackedUniverse(trackedUniversePath, trackedMints);
    const store = new SnapshotStore(snapshotRoot);
    const latest = Date.now() - 12 * 60_000;
    await writeFile(watchlistPath, `${mint}\n`, "utf8");
    await writeFile(pollerStatePath, JSON.stringify({ requestsUsed: 321, tokens: {} }), "utf8");
    const pollResultsPath = join(directory, "poll-once-results.json");
    const pollHealthPath = join(directory, "poll-health.json");
    const simulationPath = join(directory, "live-simulation.json");
    const walletPubkey = "11111111111111111111111111111111";
    const apiKeyPattern = "jup_test_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    await copyFile(join(process.cwd(), "web", "index.html"), snapshotHtmlPath);
    await writeFile(simulationPath, JSON.stringify({
      mint,
      timestamp: new Date(Date.now() - 30 * 60_000).toISOString(),
      simulationVerdict: "PASS",
      liveSendStatus: "LOCKED",
      riskVerdictInformational: "EXIT",
      clampedAmountRaw: "5000000",
      walletPubkey,
      apiKey: apiKeyPattern,
      clampedUsdValue: 5,
      route: "must not be exported",
      signature: "must not be exported",
    }), "utf8");
    await writeFile(pollResultsPath, JSON.stringify([
      { mint, verdict: "INSUFFICIENT_DATA" },
    ]), "utf8");
    const lastPollAt = new Date(Date.now() - 12 * 60_000).toISOString();
    await writeFile(pollHealthPath, JSON.stringify({
      status: "partial",
      at: lastPollAt,
      message: "1 of 2 mints errored",
    }), "utf8");

    const evidence = (endpoint: string, fetchedAt: string): EvidenceContext => ({
      endpoint,
      paramsWithoutKey: { days: "7" },
      fetchedAt,
    });

    for (let hours = -80; hours <= 0; hours += 1) {
      const timestamp = new Date(latest + hours * 3_600_000).toISOString();
      const holderEvidence = evidence(
        `/onchain/networks/solana/tokens/${mint}/holders_chart`,
        timestamp,
      );
      await store.appendHolderHistory(mint, [{
        ts: evidenced(timestamp, holderEvidence, timestamp, `/chart/${hours + 80}/0`),
        holderCount: evidenced(20_000 + hours, holderEvidence, 20_000 + hours, `/chart/${hours + 80}/1`),
      }]);

      if (hours >= -60) {
        const concentrationEvidence = evidence(
          `/onchain/networks/solana/tokens/${mint}/top_holders`,
          timestamp,
        );
        const members = Array.from({ length: 10 }, (_, index) => ({
          address: `test-holder-${index}`,
          rank: index + 1,
          percentage: 1 + index / 100,
        }));
        await store.appendConcentration(mint, {
          ts: evidenced(timestamp, concentrationEvidence, timestamp, `/holders/${hours + 60}/ts`),
          top10Pct: evidenced(10.45, concentrationEvidence, 10.45, `/holders/${hours + 60}/top10Pct`),
          top1Pct: evidenced(1.09, concentrationEvidence, 1.09, `/holders/${hours + 60}/top1Pct`),
          excludedLabels: evidenced([], concentrationEvidence, [], `/holders/${hours + 60}/excluded`),
          members: evidenced(members, concentrationEvidence, members, `/holders/${hours + 60}/members`),
        });
        const poolEvidence = evidence(
          `/onchain/networks/solana/pools/${pool}/info`,
          timestamp,
        );
        await store.appendLiquidity(mint, {
          ts: evidenced(timestamp, poolEvidence, timestamp, `/pool/${hours + 60}/ts`),
          poolAddress: evidenced(pool, poolEvidence, pool, `/pool/${hours + 60}/address`),
          reserveUsd: evidenced(500_000 + hours, poolEvidence, 500_000 + hours, `/pool/${hours + 60}/reserveUsd`),
          baseLiqUsd: evidenced(250_000, poolEvidence, 250_000, `/pool/${hours + 60}/base`),
          quoteLiqUsd: evidenced(250_000, poolEvidence, 250_000, `/pool/${hours + 60}/quote`),
        });
      }
    }

    await exportWebData({
      watchlistPath,
      trackedUniversePath,
      snapshotRoot,
      pollerStatePath,
      pollResultsPath,
      pollHealthPath,
      simulationPath,
      simulationsDirectoryPath: join(directory, "missing-simulations"),
      scenarioDirectory: join(process.cwd(), "scenarios"),
      outputDirectory,
      snapshotHtmlPath,
      policy,
      evaluatedAt: new Date(latest).toISOString(),
    });
    const summary = JSON.parse(await readFile(join(outputDirectory, "live-summary.json"), "utf8")) as {
      tokensWatched: number;
      cumulativeRequests: number;
      exportedAt: string;
      dataAsOf: string | null;
      lastPoll: { status: "success" | "partial" | "failure" | "unknown"; at: string | null; message?: string };
      tokens: Array<{
        tokenAddress: string;
        verdict: string;
        dataAsOf: string | null;
        dataAgeMinutes: number | null;
        factors: {
          holderTrend: {
            status: string;
            evidence: Array<{ metric: string; endpoint: string; params: Record<string, string>; parsedValue: number | string | null; derivation: string }>;
          };
          concentrationDrift: {
            status: string;
            evidence: Array<{
              endpoint: string;
              params: Record<string, string>;
              timestamp: string;
              metric: string;
              parsedValue: number | string | null;
              derivation: string;
            }>;
          };
          liquidityDecay: {
            status: string;
            evidence: Array<{ metric: string; endpoint: string; params: Record<string, string>; parsedValue: number | string | null; derivation: string }>;
          };
        };
        factorSeriesStats: {
          holderTrend: {
            sampleCount: number;
            largestGapMinutes: number;
            evidence: Array<{ metric: string; parsedValue: number; derivation: string }>;
          };
          concentrationDrift: { sampleCount: number; largestGapMinutes: number; evidence: unknown[] };
          liquidityDecay: { sampleCount: number; largestGapMinutes: number; evidence: unknown[] };
        };
        series: {
          holders: Array<{
            timestamp: string;
            value: number;
            evidence: {
              endpoint: string;
              params: Record<string, string>;
              timestamp: string;
              parsedValue: number;
              derivation: string;
            };
          }>;
          liquidity: Array<{
            timestamp: string;
            value: number;
            evidence: { endpoint: string; params: Record<string, string>; timestamp: string; parsedValue: number; derivation: string };
          }>;
          top10Share: Array<{
            timestamp: string;
            value: number;
            evidence: { endpoint: string; params: Record<string, string>; timestamp: string; parsedValue: number; derivation: string };
          }>;
        };
      }>;
      executorPreviews: Array<{
        tokenAddress: string;
        snapshotEvaluation: { timestamp: string; verdict: string };
        simulation: {
          timestamp: string;
          ageMinutes: number;
          simulationVerdict: string;
          liveSendStatus: string;
          riskVerdictInformational: string;
          clampedAmountBaseUnits: string;
        } | null;
      }>;
    };
    const bundledData = await readFile(join(directory, "web", "data.js"), "utf8");
    const token = summary.tokens.find((item) => item.tokenAddress === mint)!;
    expect(summary.tokensWatched).toBe(trackedMints.length);
    expect(summary.tokens).toHaveLength(trackedMints.length);
    expect(summary.cumulativeRequests).toBe(321);
    expect(summary.lastPoll).toEqual({
      status: "partial",
      at: lastPollAt,
      message: "1 of 2 mints errored",
    });
    expect(summary.executorPreviews).toHaveLength(trackedMints.length);
    expect(summary.executorPreviews.find((preview) => preview.tokenAddress === mint)).toMatchObject({
      tokenAddress: mint,
      snapshotEvaluation: { verdict: token.verdict },
      simulation: {
        simulationVerdict: "PASS",
        liveSendStatus: "LOCKED",
        riskVerdictInformational: "EXIT",
        clampedAmountBaseUnits: "5000000",
      },
    });
    expect(summary.executorPreviews[0]!.simulation!.ageMinutes).toBeGreaterThanOrEqual(30);
    expect(bundledData).toContain('"executorPreviews"');
    expect(bundledData).toContain('"riskVerdictInformational":"EXIT"');
    expect(token.series.holders.length).toBe(48);
    expect(token.series.liquidity.length).toBeLessThanOrEqual(48);
    expect(token.series.top10Share.length).toBeLessThanOrEqual(48);
    expect(token.factorSeriesStats.holderTrend.sampleCount).toBeGreaterThan(0);
    expect(token.factorSeriesStats.holderTrend.largestGapMinutes).toBeGreaterThan(0);
    const largestHolderGap = token.factorSeriesStats.holderTrend.evidence.find((item) =>
      item.metric === "Holder largest sample gap (minutes)"
    );
    expect(largestHolderGap?.parsedValue).toBe(token.factorSeriesStats.holderTrend.largestGapMinutes);
    expect(largestHolderGap?.derivation).toContain("measured in minutes");
    expect(token.factorSeriesStats.concentrationDrift.sampleCount).toBeGreaterThan(0);
    expect(token.factorSeriesStats.liquidityDecay.sampleCount).toBeGreaterThan(0);
    const turnoverMetrics = [
      "departed wallet count",
      "entrant wallet count",
      "departed supply share (%)",
      "entrant supply share (%)",
      "net share leaving top 10 (percentage points)",
      "cohort comparison start timestamp",
      "cohort comparison end timestamp",
      "turnover minimum wallets threshold",
      "turnover minimum net share threshold (percentage points)",
    ];
    for (const metric of turnoverMetrics) {
      const evidence = token.factors.concentrationDrift.evidence.filter((entry) =>
        entry.metric === metric
      );
      expect(evidence.length).toBeGreaterThan(0);
      expect(evidence.every((entry) =>
        entry.endpoint === "/onchain/networks/solana/tokens/{token_address}/top_holders" &&
        entry.params.holders === "40" &&
        entry.params.comparisonStartTimestamp &&
        entry.params.comparisonEndTimestamp &&
        entry.timestamp &&
        entry.parsedValue !== undefined &&
        entry.derivation.length > 0
      )).toBe(true);
    }
    const factorEvidence = Object.values(token.factors)
      .flatMap((factor) => factor.evidence);
    const evidenceKeys = factorEvidence.map((entry) => JSON.stringify([
      entry.metric,
      entry.endpoint,
      Object.entries(entry.params).sort(([left], [right]) => left.localeCompare(right)),
      entry.parsedValue,
    ]));
    expect(new Set(evidenceKeys).size).toBe(evidenceKeys.length);
    const coverageEvidence = factorEvidence.filter((entry) =>
      entry.metric.endsWith("history coverage (hours)")
    );
    expect(coverageEvidence.find((entry) => entry.metric.startsWith("holder"))?.endpoint)
      .toContain("holders_chart");
    expect(coverageEvidence.find((entry) => entry.metric.startsWith("concentration"))?.endpoint)
      .toContain("top_holders");
    expect(coverageEvidence.find((entry) => entry.metric.startsWith("liquidity"))?.endpoint)
      .toContain("/pools/");
    expect(coverageEvidence.filter((entry) => entry.metric.endsWith("history coverage (hours)"))
      .every((entry) => /Sample count: \d+\./.test(entry.derivation))).toBe(true);
    for (const stats of Object.values(token.factorSeriesStats)) {
      expect(stats.sampleCount).toBeGreaterThanOrEqual(0);
      expect(stats.largestGapMinutes).toBeGreaterThanOrEqual(0);
      expect(stats.evidence).toBeInstanceOf(Array);
    }
    for (const series of Object.values(token.series)) {
      for (const point of series) {
        expect(point.evidence.endpoint).not.toContain(mint);
        expect(point.evidence.endpoint).not.toContain(pool);
        expect(point.evidence).toHaveProperty("parsedValue", point.value);
        expect(point.evidence.derivation).toBeTruthy();
      }
    }
    assertNoSensitiveFieldNames(summary);
    const html = await readFile(snapshotHtmlPath, "utf8");
    expect(html).toContain("Dfh5&hellip;pump");
    expect(html).not.toContain("Last poll: failure");
    expect(html).toContain("partial · 1 of 2 mints errored");
    expect(html).toContain(`datetime="${summary.exportedAt}"`);
    const staticAgeMinutes = Math.max(
      0,
      Math.floor((Date.parse(summary.exportedAt) - Date.parse(summary.dataAsOf!)) / 60_000),
    );
    const staticAge = `${Math.floor(staticAgeMinutes / 60)}h ${staticAgeMinutes % 60}m`;
    expect(html).toContain(`id="status-age" class="mono" title="Age of the latest exported observation" aria-label="Age of the latest exported observation">${staticAge}</span>`);
    expect(html).toContain(
      'id="status-watchlist" class="mono">1 tracked · 1 scored · 0 warming up · 1 errored</span>',
    );
    expect(html).toContain('id="status-last-poll" class="mono poll-health partial">partial · 1 of 2 mints errored at ');
    expect(html).toContain('id="stale-flag" class="badge safe">FRESH</span>');
    expect(html).toContain("Factors used");
    expect(html).toContain("Unavailable");
    const labels = [
      ["Holders", token.factors.holderTrend.status],
      ["Concentration", token.factors.concentrationDrift.status],
      ["Liquidity", token.factors.liquidityDecay.status],
    ] as const;
    expect(html).toContain(labels.filter(([, status]) => status === "AVAILABLE").map(([label]) => label).join(", "));
    expect(html).toContain(labels.filter(([, status]) => status === "UNAVAILABLE").map(([label]) => label).join(", ") || "None");
    expect(html).toContain(`<td>${staticAge}</td>`);
    expect(html).not.toContain("snapshot-poll-health");
    expect(token.dataAsOf).toBeTruthy();
    const exportedFiles = await webFiles(join(directory, "web"));
    const exportedText = [
      ...await Promise.all(exportedFiles.map((file) => readFile(file, "utf8"))),
      html,
    ].join("\n");
    expect(exportedText).not.toContain(walletPubkey);
    expect(exportedText).not.toMatch(/jup_test_[A-Za-z0-9]{20,}/);
    expect(exportedText).not.toContain("must not be exported");
  });

  it("exports every tracked mint and keeps all factors unavailable before 24 tracked hours", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-universe-"));
    const snapshotRoot = join(directory, "snapshots");
    const outputDirectory = join(directory, "web", "data");
    const snapshotHtmlPath = join(directory, "index.html");
    const watchlistPath = join(directory, "watchlist.txt");
    const trackedUniversePath = join(directory, "tracked-universe.json");
    const store = new SnapshotStore(snapshotRoot);
    const latest = Date.now() - 60 * 60_000;
    const trackingSince = new Date(latest - 12 * 60 * 60_000).toISOString();
    const candidateMint = "Bn9oW3GVKQdgNJG5w5P53dbuZfUtAehwFAniZYry68T8";
    await mkdir(outputDirectory, { recursive: true });
    await writeFile(watchlistPath, `${mint}\n`, "utf8");
    await writeFile(trackedUniversePath, JSON.stringify({
      updatedAt: new Date(latest).toISOString(),
      trackedMints: [
        { mintAddress: mint, source: "watchlist", trackingSince },
        {
          mintAddress: candidateMint,
          source: "megafilter",
          trackingSince: new Date(latest - 2 * 60 * 60_000).toISOString(),
        },
      ],
    }), "utf8");
    await copyFile(join(process.cwd(), "web", "index.html"), snapshotHtmlPath);

    for (const hours of [-72, -12, 0]) {
      const timestamp = new Date(latest + hours * 60 * 60_000).toISOString();
      const context: EvidenceContext = {
        endpoint: `/onchain/networks/solana/tokens/${mint}/holders_chart`,
        paramsWithoutKey: { days: "7" },
        fetchedAt: timestamp,
      };
      await store.appendHolderHistory(mint, [{
        ts: evidenced(timestamp, context, timestamp, `/chart/${hours}/0`),
        holderCount: evidenced(20_000 + hours, context, 20_000 + hours, `/chart/${hours}/1`),
      }]);
    }

    await exportWebData({
      watchlistPath,
      trackedUniversePath,
      snapshotRoot,
      pollerStatePath: join(directory, "missing-poller-state.json"),
      pollHealthPath: join(directory, "missing-poll-health.json"),
      simulationPath: join(directory, "missing-live-simulation.json"),
      simulationsDirectoryPath: join(directory, "missing-simulations"),
      scenarioDirectory: join(process.cwd(), "scenarios"),
      outputDirectory,
      snapshotHtmlPath,
      policy,
      evaluatedAt: new Date(latest).toISOString(),
    });

    const summary = JSON.parse(await readFile(join(outputDirectory, "live-summary.json"), "utf8")) as {
      tokensWatched: number;
      tokens: Array<{
        tokenAddress: string;
        trackingSince: string;
        verdict: string;
        factors: Record<string, { status: string }>;
        factorSeriesStats: Record<string, { sampleCount: number }>;
      }>;
    };
    const html = await readFile(snapshotHtmlPath, "utf8");
    expect(summary.tokensWatched).toBe(2);
    expect(summary.tokens.map((token) => token.tokenAddress)).toEqual([mint, candidateMint]);
    expect(summary.tokens[0]?.trackingSince).toBe(trackingSince);
    expect(summary.tokens.every((token) =>
      token.verdict === "INSUFFICIENT_DATA" &&
      Object.values(token.factors).every((factor) => factor.status === "UNAVAILABLE")
    )).toBe(true);
    expect(summary.tokens[0]?.factorSeriesStats.holderTrend?.sampleCount).toBeGreaterThan(0);
    expect(summary.tokens[1]?.factorSeriesStats.holderTrend?.sampleCount).toBe(0);
    expect(html).toContain("Bn9o&hellip;68T8");
    expect(html).toContain('<dd id="portfolio-insufficient">2</dd>');
    expect(html).toContain("INSUFFICIENT_DATA");
    expect(html).toContain("Warming up");
    expect(html).toContain("Collecting 24h-72h of history; fail-closed, never guessed");
  });

  it("exports incident factors without sensitive property names with populated token data", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-incident-factor-export-"));
    const fixture = await createPollStatusFixture(directory, true);
    const incidentLedgerPath = join(directory, "incidents.json");
    const detectedAt = new Date(Date.now() - 10 * 60_000).toISOString();
    const thresholds = {
      holderDecline24hPct: -10,
      holderDecline72hPct: -20,
      concentrationIncreasePctPoints: 10,
      liquidityDecayPct: -25,
    };
    await writeFile(incidentLedgerPath, JSON.stringify({
      incidents: [{
        incidentId: "a".repeat(64),
        tokenMint: fixture.mints[0],
        symbol: "TEST",
        status: "CONFIRMED",
        detectedAt,
        confirmedAt: detectedAt,
        resolvedAt: null,
        peakVerdict: "EXIT",
        triggeringFactors: [{
          key: "liquidityDecay.changeReservePct",
          value: -30,
          threshold: -25,
          phase: "CONFIRMATION",
        }],
        thresholdsAtDetection: thresholds,
        thresholdsAtConfirmation: thresholds,
        evidenceRefs: [],
        archivedSeries: [],
      }],
    }), "utf8");

    await exportWebData({
      watchlistPath: fixture.watchlistPath,
      trackedUniversePath: fixture.trackedUniversePath,
      snapshotRoot: fixture.snapshotRoot,
      incidentLedgerPath,
      scenarioDirectory: join(process.cwd(), "scenarios"),
      outputDirectory: fixture.outputDirectory,
      snapshotHtmlPath: fixture.snapshotHtmlPath,
      policy,
      evaluatedAt: detectedAt,
    });

    const summary = JSON.parse(await readFile(join(fixture.outputDirectory, "live-summary.json"), "utf8")) as {
      tokens: Array<{ verdict: string }>;
      incidentLedger: {
        incidents: Array<{
          triggeringFactors: Array<{ factor: string; value: number; threshold: number; phase: string }>;
        }>;
      };
    };
    expect(summary.tokens.some((token) => token.verdict !== "INSUFFICIENT_DATA")).toBe(true);
    expect(summary.incidentLedger.incidents[0]?.triggeringFactors).toEqual([{
      factor: "liquidityDecay.changeReservePct",
      value: -30,
      threshold: -25,
      phase: "CONFIRMATION",
    }]);
    assertNoSensitiveFieldNames(summary);
  });

  it("exports the actual blockers used by the not-yet-scorable drawer", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-warming-blockers-"));
    const fixture = await createPollStatusFixture(directory, false);
    await addShortHistoryBlockerFixture(fixture);
    const html = await exportPollStatusFixture(fixture, "success");
    const summary = JSON.parse(await readFile(join(fixture.outputDirectory, "live-summary.json"), "utf8")) as {
      tokens: Array<{
        verdict: string;
        coverage: {
          factors: {
            holderTrend: { status: string };
            concentrationDrift: { status: string };
            liquidityDecay: { status: string };
          };
        };
        factorSeriesStats: {
          holderTrend: { sampleCount: number };
          concentrationDrift: { sampleCount: number };
          liquidityDecay: { sampleCount: number };
        };
        notScorableBlockers: string[];
      }>;
    };
    const app = await readFile(join(process.cwd(), "web", "app.js"), "utf8");
    const token = summary.tokens[0]!;

    expect(summary.tokens).toHaveLength(1);
    expect(token.verdict).toBe("INSUFFICIENT_DATA");
    expect(token.coverage.factors).toMatchObject({
      holderTrend: { status: "UNAVAILABLE" },
      concentrationDrift: { status: "AVAILABLE" },
      liquidityDecay: { status: "UNAVAILABLE" },
    });
    expect(token.factorSeriesStats).toMatchObject({
      holderTrend: { sampleCount: 13 },
      concentrationDrift: { sampleCount: 2 },
      liquidityDecay: { sampleCount: 0 },
    });
    expect(token.notScorableBlockers).toEqual([
      "pool data missing",
      "holder history building",
    ]);
    expect(app).toContain(
      'Not yet scorable (${warmingTokens.length}): ${esc([...new Set(warmingTokens.flatMap((token) => token.notScorableBlockers ?? []))].join(", ") || "blocker details unavailable")}',
    );
    expect(html).toContain("INSUFFICIENT_DATA");
  });

  it("writes a stale export badge when the latest observation is over 90 minutes old", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-stale-"));
    const snapshotHtmlPath = join(directory, "index.html");
    const outputDirectory = join(directory, "web", "data");
    const watchlistPath = join(directory, "watchlist.txt");
    const trackedUniversePath = join(directory, "tracked-universe.json");
    const lastPollAt = new Date(Date.now() - 90 * 60_000 - 30_000).toISOString();
    await mkdir(outputDirectory, { recursive: true });
    await writeFile(watchlistPath, `${mint}\n`, "utf8");
    await writeTrackedUniverse(trackedUniversePath, [mint]);
    const snapshotStore = new SnapshotStore(join(directory, "snapshots"));
    const evidenceContext: EvidenceContext = {
      endpoint: `/onchain/networks/solana/tokens/${mint}/holders_chart`,
      paramsWithoutKey: { days: "7" },
      fetchedAt: lastPollAt,
    };
    await snapshotStore.appendHolderHistory(mint, [{
      ts: evidenced(lastPollAt, evidenceContext, lastPollAt, "/freshness/timestamp"),
      holderCount: evidenced(20_000, evidenceContext, 20_000, "/freshness/count"),
    }]);
    await writeFile(join(directory, "poll-health.json"), JSON.stringify({
      status: "success",
      at: lastPollAt,
    }), "utf8");
    await copyFile(join(process.cwd(), "web", "index.html"), snapshotHtmlPath);

    await exportWebData({
      watchlistPath,
      trackedUniversePath,
      snapshotRoot: join(directory, "snapshots"),
      pollerStatePath: join(directory, "missing-poller-state.json"),
      pollResultsPath: join(directory, "missing-poll-results.json"),
      pollHealthPath: join(directory, "poll-health.json"),
      simulationPath: join(directory, "missing-live-simulation.json"),
      simulationsDirectoryPath: join(directory, "missing-simulations"),
      scenarioDirectory: join(process.cwd(), "scenarios"),
      outputDirectory,
      snapshotHtmlPath,
      policy,
    });

    const html = await readFile(snapshotHtmlPath, "utf8");
    const summary = JSON.parse(await readFile(join(outputDirectory, "live-summary.json"), "utf8")) as {
      exportedAt: string;
      dataAsOf: string;
    };
    const ageMinutes = Math.floor(
      (Date.parse(summary.exportedAt) - Date.parse(summary.dataAsOf)) / 60_000,
    );
    const ageText = `${Math.floor(ageMinutes / 60)}h ${ageMinutes % 60}m`;
    expect(Date.parse(summary.exportedAt) - Date.parse(summary.dataAsOf))
      .toBeGreaterThan(90 * 60_000);
    expect(html).toContain('id="status-age" class="mono" title="Age of the latest exported observation" aria-label="Age of the latest exported observation">' + ageText + "</span>");
    expect(html).toContain('id="stale-flag" class="stale-flag">STALE</span>');
  });

  it("keeps a successful fresh poll out of the red failure state with fixture-derived portfolio counts", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-poll-status-"));
    const fixture = await createPollStatusFixture(directory, true);
    const html = await exportPollStatusFixture(fixture, "success");

    expect(html).toContain('class="mono poll-health success">success at ');
    expect(html).toContain('class="badge safe">FRESH</span>');
    expect(html).toContain('<dd id="portfolio-safe">1</dd>');
    expect(html).toContain('<dd id="portfolio-exit">1</dd>');
    expect(html).toContain('<dd id="portfolio-insufficient">1</dd>');
    expect(html).not.toContain('class="mono poll-health failure"');
  });

  it("keeps a partial fresh poll out of the red failure state with fixture-derived portfolio counts", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-partial-status-"));
    const fixture = await createPollStatusFixture(directory, true);
    const html = await exportPollStatusFixture(fixture, "partial");

    expect(html).toContain('class="mono poll-health partial">partial · 1 of 3 mints errored at ');
    expect(html).toContain('class="badge safe">FRESH</span>');
    expect(html).toContain('<dd id="portfolio-safe">1</dd>');
    expect(html).toContain('<dd id="portfolio-exit">1</dd>');
    expect(html).toContain('<dd id="portfolio-insufficient">1</dd>');
    expect(html).not.toContain('class="mono poll-health failure"');
  });

  it("renders a real poll failure when the export has no observations", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-failed-poll-"));
    const fixture = await createPollStatusFixture(directory, false);
    const html = await exportPollStatusFixture(fixture, "failure");

    expect(html).toContain(
      'class="mono poll-health failure">failure · Poll step failed before exporting results at ',
    );
    expect(html).toContain('class="badge">UNKNOWN</span>');
    expect(html).not.toContain('class="badge safe">FRESH</span>');
  });

  it("matches status counts to exported verdicts and reports poll errors separately", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-watchlist-counts-"));
    const fixture = await createPollStatusFixture(directory, true);
    const html = await exportPollStatusFixture(fixture, "partial");
    const summary = JSON.parse(await readFile(join(fixture.outputDirectory, "live-summary.json"), "utf8")) as {
      watchlistCounts: { tracked: number; scored: number; warming: number; errored: number };
      tokens: Array<{ tokenAddress: string; verdict: string }>;
    };

    expect(html).toContain(
      'id="status-watchlist" class="mono">3 tracked · 2 scored · 1 warming up · 1 errored</span>',
    );
    expect(summary.watchlistCounts).toEqual({
      tracked: 3,
      scored: 2,
      warming: 1,
      errored: 1,
    });
    expect(
      summary.watchlistCounts.scored + summary.watchlistCounts.warming,
    ).toBe(summary.watchlistCounts.tracked);
    expect(summary.watchlistCounts.scored).toBe(
      summary.tokens.filter((token) => ["SAFE", "WATCH", "EXIT"].includes(token.verdict)).length,
    );
    expect(summary.watchlistCounts.warming).toBe(
      summary.tokens.filter((token) => token.verdict === "INSUFFICIENT_DATA").length,
    );
  });

  it("labels cohort-turnover concentration breaches and shows evidenced figures", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-turnover-label-"));
    const fixture = await createPollStatusFixture(directory, false);
    await addTurnoverEvidence(fixture);
    const html = await exportPollStatusFixture(fixture, "success");
    const summary = JSON.parse(await readFile(join(fixture.outputDirectory, "live-summary.json"), "utf8")) as {
      tokens: Array<{
        tokenAddress: string;
        factors: {
          concentrationDrift: {
            reason: string | null;
            cohortTurnover: {
              departedCount: number | null;
              netShareLeavingPp: number | null;
            };
            evidence: Array<{ metric: string; parsedValue: number | string | null }>;
          };
        };
        factorSeriesStats: { concentrationDrift: { sampleCount: number } };
      }>;
    };
    const token = summary.tokens.find((item) => item.tokenAddress === fixture.mints[0])!;
    const concentration = token.factors.concentrationDrift;
    const turnoverEvidence = concentration.evidence.filter((item) =>
      item.metric === "departed wallet count" ||
      item.metric === "net share leaving top 10 (percentage points)"
    );
    const app = await readFile(join(process.cwd(), "web", "app.js"), "utf8");

    expect(concentration.reason).toBe("cohort turnover during liquidity decay");
    expect(concentration.cohortTurnover).toEqual({
      departedCount: 6,
      netShareLeavingPp: 27,
    });
    expect(token.factorSeriesStats.concentrationDrift.sampleCount).toBe(1);
    expect(turnoverEvidence.map((item) => item.parsedValue)).toEqual([6, 27]);
    expect(html).toContain("3 tracked · 1 scored · 2 warming up · 0 errored");
    expect(app).toContain('"BREACH · cohort turnover"');
    expect(app).toContain("Departed wallets:");
    expect(app).toContain("Net share leaving top 10:");
  });

  it("keeps warming verdicts, attribution, and browser assets truthful", async () => {
    const html = await readFile(join(process.cwd(), "web", "index.html"), "utf8");
    const app = await readFile(join(process.cwd(), "web", "app.js"), "utf8");
    const portfolio = await readFile(join(process.cwd(), "web", "portfolio.js"), "utf8");
    const css = await readFile(join(process.cwd(), "web", "styles.css"), "utf8");
    const footer = html.slice(html.indexOf("<footer>"));
    const scriptSources = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)]
      .map((match) => match[1]);
    const sectionOrder = [
      html.indexOf('id="live-cards"'),
      html.indexOf('id="replay-title"'),
      html.indexOf('id="executor-title"'),
      html.indexOf('id="portfolio-title"'),
      html.indexOf('class="section info-grid"'),
      html.indexOf("<footer>"),
    ];

    expect(html).toContain("A stop-loss watches price. ExitGuard watches structure.");
    expect(html).toMatch(
      /id="status-watchlist" class="mono">\d+ tracked · \d+ scored · \d+ warming up · \d+ errored<\/span>/,
    );
    expect(html).toContain("Tracks CoinGecko holder counts, top-10 concentration and pinned-pool liquidity. Price alone never triggers an exit.");
    expect(sectionOrder.every((position) => position >= 0)).toBe(true);
    expect(sectionOrder).toEqual([...sectionOrder].sort((left, right) => left - right));
    expect(footer).not.toContain("Attribution guide");
    expect(footer).toContain("On-chain data provided by <a");
    expect(footer).toContain(">GeckoTerminal</a>");
    expect(footer).toContain("Powered by <a");
    expect(footer).toContain(">CoinGecko API</a>");
    expect(footer).toContain('href="https://www.geckoterminal.com"');
    expect(footer).toContain('href="https://www.coingecko.com/en/api/"');
    expect(html).toContain("No browser API calls or keys");
    expect(scriptSources).toEqual(["data.js", "portfolio.js", "app.js"]);
    expect(app).toContain('fetchImpl("./data/narratives.json")');
    expect(app).not.toMatch(/\bfetch\s*\(\s*["'`]https?:\/\//);
    expect(portfolio).not.toMatch(/\bfetch\s*\(/);
    expect(app).toContain('<details class="warming-drawer">');
    expect(app).toContain('${esc(token.verdict)}');
    expect(app).toContain("Collecting 24h-72h of history; fail-closed, never guessed");
    expect(app).toContain('sortTokens(portfolio.searchTrackedMints(tokens, query))');
    expect(app).toContain('data-inspect-mint="${esc(token.tokenAddress)}"');
    expect(app).toContain('scrollIntoView({ behavior: "smooth", block: "start" })');
    expect(app).toContain("relativeAge(token.dataAsOf)");
    expect(css).toContain("grid-template-columns: repeat(2, minmax(0, 1fr));");
    expect(css).toContain("@media (max-width: 420px)");
  });

  it("keeps all web assets local except explicit attribution links", async () => {
    const files = await webFiles(join(process.cwd(), "web"));
    const externalUrl = /https?:\/\/[^\s"'<>`)]+/g;
    const allowedAttributionUrls = new Set([
      "https://www.geckoterminal.com",
      "https://www.coingecko.com/en/api/",
    ]);
    for (const file of files) {
      const content = await readFile(file, "utf8");
      for (const match of content.matchAll(externalUrl)) {
        if (match[0] === "http://www.w3.org/2000/svg") {
          expect(content).toContain("data:image/svg+xml");
          continue;
        }
        expect(allowedAttributionUrls.has(match[0])).toBe(true);
        expect(content.slice(Math.max(0, match.index! - 12), match.index!)).toMatch(/href=["']$/);
      }
    }
  });

  it("keeps the live quote message and command shrinkable and wrapping", async () => {
    const css = await readFile(join(process.cwd(), "web", "styles.css"), "utf8");

    expect(css).toContain(".gate-item.live-preview-item { display: block; min-width: 0; }");
    expect(css).toContain(".live-preview-item .gate-copy { width: 100%; min-width: 0; }");
    expect(css).toContain(".live-quote-missing p { width: 100%; min-width: 0; white-space: normal; overflow-wrap: anywhere; word-break: normal; }");
    expect(css).toContain(".copy-command { display: block; max-width: 100%; min-width: 0; overflow-x: auto; }");
    expect(css).toContain(".copy-command code { display: block; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; word-break: normal; }");
    expect(css).toContain(".executor-preview-controls > *, .badge-stack > *, .gate-list > * { min-width: 0; }");
  });

  it("includes the dark-theme toggle, live breach UI, replay panels, and terminal copy", async () => {
    const html = await readFile(join(process.cwd(), "web", "index.html"), "utf8");
    const css = await readFile(join(process.cwd(), "web", "styles.css"), "utf8");
    const app = await readFile(join(process.cwd(), "web", "app.js"), "utf8");

    expect(html).toContain('id="theme-toggle"');
    expect(html).toContain('data-preview-mode="live-watchlist"');
    expect(html).toContain('data-preview-mode="synthetic-replay"');
    expect(html).toContain('id="executor-mint-select"');
    expect(html).toContain("Dry-run gate trace (LIVE SNAPSHOT) – tap to expand");
    expect(app).toContain("localStorage.getItem");
    expect(app).toContain("localStorage.setItem");
    expect(app).toContain("function uniqueEvidence(items)");
    expect(app).toContain("evidence: [...holder.evidence, ...(holderStats?.evidence ?? [])]");
    expect(app).toContain("evidence: [...liquidity.evidence, ...(liquidityStats?.evidence ?? [])]");
    expect(app).not.toContain("holderPoints.map((point) => point.evidence)");
    expect(app).not.toContain("liquidityPoints.map((point) => point.evidence)");
    expect(app).not.toContain("(token.series.top10Share ?? []).map((point) => point.evidence)");
    expect(app).toContain("cardSummary");
    expect(app).toContain("not comparable");
    expect(app).toContain("Verdict ${event?.verdict ?? \"UNAVAILABLE\"} (required: EXIT)");
    expect(app).toContain("replay-exit-tag-bg");
    expect(app).toContain("Waiting for comparable history");
    expect(app).toContain("Top-10 holders changed between samples; not comparable, not used in this verdict");
    expect(app).toContain('Verdict used: ${used.join(", ") || "none"}. Unavailable: ${unavailable.join(", ") || "none"}.');
    expect(app).toContain("BREACH · ${esc(sampleCount ?? 0)} samples");
    expect(app).toContain("BREACH · ${esc(concentrationSampleCount(token))} samples");
    expect(app).toContain("by&nbsp;<a href=\"https://www.geckoterminal.com\"");
    expect(app).toContain(".&nbsp;Powered by&nbsp;<a href=\"https://www.coingecko.com/en/api/\"");
    expect(app).not.toContain("Attribution guide");
    expect(app).toContain("VERDICT: EXECUTION BLOCKED");
    expect(app).toContain("ALL GATES PASSED, LIVE SEND STILL LOCKED");
    expect(app).toContain("No live quote cached for ${esc(address.slice(0, 6))}…${esc(address.slice(-4))}.");
    expect(app).toContain("npm run simulate-live -- ${address}");
    expect(app).toContain("portfolio.defaultExecutorPreview(previews)");
    expect(app).toContain('let executorMode = "live-watchlist";');
    expect(app).toContain("Array.isArray(summary?.executorPreviews)");
    expect(app).toContain("Live previews unavailable until the next poll export");
    expect(app).toContain('executorMintSelect.disabled = previews.length === 0;');
    expect(app).toContain('preview?.simulation?.gateResults ?? preview?.gateResults');
    expect(app).toContain("No gate trace available for this mint; run simulate-live");
    expect(app).toContain("clipboard.writeText(command)");
    expect(app).toContain('<pre class="copy-command"><code>');
    expect(app).toContain("Dry-run gate trace (LIVE SNAPSHOT) – tap to expand");
    expect(app).toContain("Dry-run gate trace (SYNTHETIC) – tap to expand");
    expect(app).toContain("LIVE SNAPSHOT");
    expect(app).toContain("SYNTHETIC");
    expect(html).toContain("LIVE SIMULATION · NO TX SENT");
    expect(app).toContain("SYNTHETIC REPLAY · NO TX SENT");
    expect(css).toContain('.preview-mode-button[aria-pressed="true"]');
    expect(css).toContain(".badge[hidden] { display: none; }");
    expect(css).toContain(".gate-item.live-preview-item { display: block; min-width: 0; }");
    expect(css).toContain(".copy-command code { display: block; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; word-break: normal; }");
    expect(app).toContain('class="locked-badge">LOCKED</span>');
    expect(app).toContain("SYNTHETIC ENGINE LOG");
    expect(app).toContain("Holders 72h:");
    expect(app).toContain("Pool reserve:");
    expect(app).toContain("Concentration: not comparable");
    expect(app).toContain("Verdict ${verdict}: ${availableBreaches} of 3 factors");
    expect(app).toContain("engineLog(summary.exportedAt");
    expect(app).toContain("engineLog(event.timestamp, event.factors, event.verdict, {}, true)");
    expect(app).toContain("thresholdDirection: \"above\"");
    expect(app).toContain("thresholdDirection: \"below\"");
    expect(app).toContain("1200");
    expect(app).toContain("const staleAfterMs = 90 * 60 * 1000;");
    expect(app).toContain('className = `mono poll-health ${lastPoll.status}`');
    expect(css).toContain("body { margin: 0; background: var(--bg); color: var(--text); line-height: 1.6; }");
    expect(css).toContain(".poll-health.failure { color: var(--danger); font-weight: 800; }");
    expect(css).toContain(".poll-health.partial { color: var(--watch); font-weight: 800; }");
    expect(css).toContain(".status-bar.stale { border: 1px solid var(--danger); }");
    expect(css).toContain(".threshold-zone { fill: color-mix(in srgb, var(--danger) 10%, transparent); }");
    expect(css).toContain(".replay-threshold-zone { fill: color-mix(in srgb, var(--danger) 9%, transparent); }");
    expect(css).toContain(".locked-badge {");
    expect(css).toContain("scrollbar-width: thin");
    expect(css).toContain("*::-webkit-scrollbar { width: 8px; height: 8px; }");
    expect(css).toContain('--bg: #0D1117');
    expect(css).toContain(':root[data-theme="light"]');
    expect(css).toContain(".breach-tag");
    expect(css).toContain(".replay-area-chart { display: block; width: 100%; min-width: 0;");
  });

  it("separates replay fill polygons from stroked glow lines and shortens axis dates", async () => {
    const app = await readFile(join(process.cwd(), "web", "app.js"), "utf8");
    const css = await readFile(join(process.cwd(), "web", "styles.css"), "utf8");

    expect(app).toContain("M${samples[0].x.toFixed(1)},${plotBottom");
    expect(app).toContain("L${samples.at(-1).x.toFixed(1)},${plotBottom");
    expect(app).toContain("shortReplayDate");
    expect(app).toContain('month: "short"');
    expect(app).toContain('day: "2-digit"');
    expect(css).toContain(".replay-area { stroke: none;");
    expect(css).toContain(".replay-series-line { fill: none;");
    expect(css).not.toContain(".replay-area { filter:");
    expect(css).toContain("@media (prefers-reduced-motion: no-preference)");
    expect(css).toContain(".replay-series-line { filter: drop-shadow");
  });
});
