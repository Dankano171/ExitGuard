import { mkdtemp, readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { exportWebData } from "../src/web/export.js";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const policy = parseRiskPolicy(
  JSON.parse(await readFile(new URL("../config/policy.json", import.meta.url), "utf8")) as unknown,
);
let directory = "";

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
    expect(name).not.toMatch(/key|secret|wallet|raw/i);
    assertNoSensitiveFieldNames(child);
  }
}

describe("static web data export", () => {
  it("exports an honest no-live-data state when the snapshot cache is empty", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-empty-"));
    const scenarioDirectory = join(process.cwd(), "scenarios");
    const snapshotRoot = join(directory, "snapshots");
    const outputDirectory = join(directory, "web", "data");
    await mkdir(outputDirectory, { recursive: true });
    const watchlistPath = join(directory, "watchlist.txt");
    await writeFile(watchlistPath, `${mint}\n`, "utf8");

    await exportWebData({
      watchlistPath,
      snapshotRoot,
      scenarioDirectory,
      outputDirectory,
      policy,
      evaluatedAt: "2026-12-06T00:00:00.000Z",
    });

    const summary = JSON.parse(await readFile(join(outputDirectory, "live-summary.json"), "utf8")) as {
      status: string;
      message: string;
      tokens: unknown[];
    };
    expect(summary.status).toBe("no-live-data");
    expect(summary.tokens).toEqual([]);
    expect(summary.message).toContain("No poll snapshot cache");
  });

  it("exports only derived live and synthetic replay data", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-web-export-"));
    const scenarioDirectory = join(process.cwd(), "scenarios");
    const snapshotRoot = join(directory, "snapshots");
    const outputDirectory = join(directory, "web", "data");
    await mkdir(snapshotRoot, { recursive: true });
    const watchlistPath = join(directory, "watchlist.txt");
    await writeFile(watchlistPath, `${mint}\n${mint}\n`, "utf8");

    await exportWebData({
      watchlistPath,
      snapshotRoot,
      scenarioDirectory,
      outputDirectory,
      policy,
      evaluatedAt: "2026-12-06T00:00:00.000Z",
    });

    const summary = JSON.parse(await readFile(join(outputDirectory, "live-summary.json"), "utf8")) as unknown;
    const slowRug = JSON.parse(await readFile(join(outputDirectory, "replay-slow-rug.json"), "utf8")) as unknown;
    const priceCrash = JSON.parse(await readFile(join(outputDirectory, "replay-price-crash.json"), "utf8")) as unknown;
    const bundledData = await readFile(join(directory, "web", "data.js"), "utf8");
    const outputs = { summary, slowRug, priceCrash, bundledData };

    expect(summary).toHaveProperty("tokens");
    expect(summary).toHaveProperty("exportedAt");
    expect((summary as { tokens: unknown[] }).tokens).toEqual([]);
    expect(slowRug).toHaveProperty("label", "SYNTHETIC");
    expect(priceCrash).toHaveProperty("label", "SYNTHETIC");
    expect(bundledData).toContain("window.EXITGUARD_DATA");
    assertNoSensitiveFieldNames(outputs);
    expect(JSON.stringify(outputs)).not.toContain("rawValue");
    expect(JSON.stringify(outputs)).not.toContain("excludedLabels");
  });
});
