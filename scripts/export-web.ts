import "dotenv/config";

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { exportWebData } from "../src/web/export.js";

const root = new URL("../", import.meta.url);
const policyFile = fileURLToPath(new URL("config/policy.json", root));
const policy = parseRiskPolicy(JSON.parse(await readFile(policyFile, "utf8")) as unknown);

await exportWebData({
  watchlistPath: fileURLToPath(new URL("watchlist.txt", root)),
  snapshotRoot: fileURLToPath(new URL(".exitguard/snapshots", root)),
  trackedUniversePath: fileURLToPath(new URL(".exitguard/tracked-universe.json", root)),
  pollerStatePath: fileURLToPath(new URL(".exitguard/poller-state.json", root)),
  pollResultsPath: fileURLToPath(new URL(".exitguard/poll-once-results.json", root)),
  pollHealthPath: fileURLToPath(new URL(".exitguard/poll-health.json", root)),
  simulationPath: fileURLToPath(new URL("docs/live-simulation.json", root)),
  scenarioDirectory: fileURLToPath(new URL("scenarios/", root)),
  outputDirectory: fileURLToPath(new URL("web/data/", root)),
  snapshotHtmlPath: fileURLToPath(new URL("web/index.html", root)),
  policy,
});
console.log("Exported derived live and synthetic replay data to web/data/.");
