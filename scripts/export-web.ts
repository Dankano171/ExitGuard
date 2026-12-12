import "dotenv/config";

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { exportWebData } from "../src/web/export.js";

const root = new URL("../", import.meta.url);
const policyFile = fileURLToPath(new URL("config/policy.json", root));
const pollHealthFile = fileURLToPath(new URL(".exitguard/poll-health.json", root));
const trackedUniverseFile = fileURLToPath(new URL(".exitguard/tracked-universe.json", root));
const policy = parseRiskPolicy(JSON.parse(await readFile(policyFile, "utf8")) as unknown);
const exportTimestamp = await stableExportTimestamp([
  { path: pollHealthFile, property: "at" },
  { path: trackedUniverseFile, property: "updatedAt" },
]);

await exportWebData({
  watchlistPath: fileURLToPath(new URL("watchlist.txt", root)),
  snapshotRoot: fileURLToPath(new URL(".exitguard/snapshots", root)),
  trackedUniversePath: trackedUniverseFile,
  pollerStatePath: fileURLToPath(new URL(".exitguard/poller-state.json", root)),
  pollResultsPath: fileURLToPath(new URL(".exitguard/poll-once-results.json", root)),
  pollHealthPath: pollHealthFile,
  incidentLedgerPath: fileURLToPath(new URL(".exitguard/incidents.json", root)),
  simulationPath: fileURLToPath(new URL("docs/live-simulation.json", root)),
  scenarioDirectory: fileURLToPath(new URL("scenarios/", root)),
  outputDirectory: fileURLToPath(new URL("web/data/", root)),
  snapshotHtmlPath: fileURLToPath(new URL("web/index.html", root)),
  policy,
  evaluatedAt: exportTimestamp,
  exportedAt: exportTimestamp,
});
console.log("Exported derived live and synthetic replay data to web/data/.");

async function stableExportTimestamp(
  candidates: Array<{ path: string; property: "at" | "updatedAt" }>,
): Promise<string> {
  for (const candidate of candidates) {
    let contents: string;
    try {
      contents = await readFile(candidate.path, "utf8");
    } catch (error) {
      if (
        typeof error === "object" && error !== null && "code" in error &&
        error.code === "ENOENT"
      ) {
        continue;
      }
      throw error;
    }

    let value: unknown;
    try {
      value = JSON.parse(contents) as unknown;
    } catch {
      throw new Error(`Persisted export timestamp source is invalid JSON: ${candidate.path}`);
    }
    if (!isRecord(value)) {
      throw new Error(`Persisted export timestamp source is invalid: ${candidate.path}`);
    }
    const timestampValue = value[candidate.property];
    if (typeof timestampValue !== "string") {
      throw new Error(`Persisted export timestamp source is invalid: ${candidate.path}`);
    }
    const timestamp = Date.parse(timestampValue);
    if (!Number.isFinite(timestamp)) {
      throw new Error(`Persisted export timestamp source is invalid: ${candidate.path}`);
    }
    return new Date(timestamp).toISOString();
  }
  return "1970-01-01T00:00:00.000Z";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
