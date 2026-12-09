import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evidenced, type EvidenceContext } from "../src/evidence/evidence.js";
import {
  generateTriageReport,
  renderTriageMarkdown,
  validateTriageMarkdown,
  validateTriageReport,
  writeTriageReport,
} from "../src/agent/triage.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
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

async function setupTriage(): Promise<Awaited<ReturnType<typeof generateTriageReport>>> {
  directory = await mkdtemp(join(tmpdir(), "exitguard-triage-"));
  const watchlistPath = join(directory, "watchlist.txt");
  const snapshotRoot = join(directory, "snapshots");
  const candidateCachePath = join(directory, "candidate-screening.json");
  const store = new SnapshotStore(snapshotRoot);
  const latest = Date.parse("2026-12-09T12:00:00.000Z");
  await writeFile(watchlistPath, `${mint}\n`, "utf8");

  const holderSamples = [
    { hours: -72, count: 10_000 },
    { hours: -24, count: 8_000 },
    { hours: 0, count: 7_000 },
  ];
  for (const sample of holderSamples) {
    const timestamp = new Date(latest + sample.hours * 3_600_000).toISOString();
    const context: EvidenceContext = {
      endpoint: `/onchain/networks/solana/tokens/${mint}/holders_chart`,
      paramsWithoutKey: { days: "7" },
      fetchedAt: timestamp,
    };
    await store.appendHolderHistory(mint, [{
      ts: evidenced(timestamp, context, timestamp, `/chart/${sample.hours}/0`),
      holderCount: evidenced(sample.count, context, sample.count, `/chart/${sample.hours}/1`),
    }]);
  }

  for (const sample of [
    { hours: -24, share: 15 },
    { hours: 0, share: 22 },
  ]) {
    const timestamp = new Date(latest + sample.hours * 3_600_000).toISOString();
    const context: EvidenceContext = {
      endpoint: `/onchain/networks/solana/tokens/${mint}/top_holders`,
      paramsWithoutKey: { holders: "40" },
      fetchedAt: timestamp,
    };
    const members = Array.from({ length: 10 }, (_, index) => ({
      address: `holder-${index}`,
      rank: index + 1,
      percentage: sample.share / 10,
    }));
    await store.appendConcentration(mint, {
      ts: evidenced(timestamp, context, timestamp, `/holders/${sample.hours}/ts`),
      top10Pct: evidenced(sample.share, context, sample.share, `/holders/${sample.hours}/top10Pct`),
      top1Pct: evidenced(sample.share / 10, context, sample.share / 10, `/holders/${sample.hours}/top1Pct`),
      excludedLabels: evidenced([], context, [], `/holders/${sample.hours}/excluded`),
      members: evidenced(members, context, members, `/holders/${sample.hours}/members`),
    });
    const poolContext: EvidenceContext = {
      endpoint: "/onchain/networks/solana/pools/pool-address",
      paramsWithoutKey: { include_composition: "true" },
      fetchedAt: timestamp,
    };
    const reserve = sample.hours < 0 ? 500_000 : 350_000;
    await store.appendLiquidity(mint, {
      ts: evidenced(timestamp, poolContext, timestamp, `/pool/${sample.hours}/ts`),
      poolAddress: evidenced("pool-address", poolContext, "pool-address", `/pool/${sample.hours}/address`),
      reserveUsd: evidenced(reserve, poolContext, reserve, `/pool/${sample.hours}/reserveUsd`),
      baseLiqUsd: evidenced(reserve / 2, poolContext, reserve / 2, `/pool/${sample.hours}/base`),
      quoteLiqUsd: evidenced(reserve / 2, poolContext, reserve / 2, `/pool/${sample.hours}/quote`),
    });
  }

  return generateTriageReport({
    watchlistPath,
    snapshotRoot,
    candidateCachePath,
    policy,
    generatedAt: new Date(latest).toISOString(),
  });
}

describe("grounded agent triage", () => {
  it("reports stored EXIT evidence with endpoint and fetch time without live requests", async () => {
    const { report, sources } = await setupTriage();
    const [mintReport] = report.mints;

    expect(mintReport?.verdict).toBe("EXIT");
    expect(mintReport?.breachedFactors).toEqual([
      "Holder trend",
      "Concentration drift",
      "Pinned-pool liquidity",
    ]);
    expect(mintReport?.figures.length).toBeGreaterThan(0);
    expect(mintReport?.figures.every((figure) =>
      figure.endpoint && Number.isFinite(Date.parse(figure.fetchedAt)) &&
      figure.evidence.some((item) =>
        item.endpoint === figure.endpoint && item.fetchedAt === figure.fetchedAt
      )
    )).toBe(true);
    expect(mintReport?.candidateScreening.status).toBe("NOT_CACHED");
    validateTriageMarkdown(renderTriageMarkdown(report), report, sources);
  });

  it("fails closed when a figure is changed to an invented value", async () => {
    const { report, sources } = await setupTriage();
    const firstFigure = report.mints[0]!.figures[0]!;
    const invented = structuredClone(report);
    invented.mints[0]!.figures[0]!.value = firstFigure.value + 123_456;
    const markdownPath = join(directory, "out", "triage-report.md");
    const jsonPath = join(directory, "out", "triage-report.json");

    expect(() => validateTriageReport(invented, sources))
      .toThrow("Triage report contains ungrounded data");
    expect(() => validateTriageMarkdown(
      renderTriageMarkdown(invented),
      invented,
      sources,
    )).toThrow("Triage report contains ungrounded data");
    await expect(writeTriageReport(invented, sources, markdownPath, jsonPath))
      .rejects.toThrow("Triage report contains ungrounded data");
    await expect(readFile(markdownPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(jsonPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("includes matching cached candidate screening without fetching new data", async () => {
    const generated = await setupTriage();
    const candidateCachePath = join(directory, "candidate-screening.json");
    const timestamp = "2026-12-09T11:00:00.000Z";
    await writeFile(candidateCachePath, JSON.stringify({
      generatedAt: timestamp,
      candidates: [{
        mintAddress: mint,
        symbol: "TEST",
        evidence: {
          holderCount: {
            endpoint: `/onchain/networks/solana/tokens/${mint}/info`,
            paramsWithoutKey: {},
            fetchedAt: timestamp,
            rawValue: 5000,
            jsonPointer: "/data/attributes/holders/count",
          },
        },
      }],
    }), "utf8");
    const report = await generateTriageReport({
      watchlistPath: join(directory, "watchlist.txt"),
      snapshotRoot: join(directory, "snapshots"),
      candidateCachePath,
      policy,
      generatedAt: generated.report.generatedAt,
    });

    expect(report.report.mints[0]?.candidateScreening).toMatchObject({
      status: "MATCHED",
      symbol: "TEST",
      evidence: [{
        endpoint: `/onchain/networks/solana/tokens/${mint}/info`,
        fetchedAt: timestamp,
      }],
    });
    validateTriageReport(report.report, report.sources);
  });
});
