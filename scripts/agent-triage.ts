import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateTriageReport, writeTriageReport } from "../src/agent/triage.js";
import { parseRiskPolicy } from "../src/risk/policy.js";

const root = new URL("../", import.meta.url);
const policy = parseRiskPolicy(JSON.parse(
  await readFile(fileURLToPath(new URL("config/policy.json", root)), "utf8"),
) as unknown);
const { report, sources } = await generateTriageReport({
  watchlistPath: fileURLToPath(new URL("watchlist.txt", root)),
  snapshotRoot: fileURLToPath(new URL(".exitguard/snapshots", root)),
  candidateCachePath: resolve(fileURLToPath(root), ".exitguard", "candidate-screening.json"),
  policy,
});
await writeTriageReport(report, sources);
console.log(`Grounded triage written for ${report.mints.length} watched mint(s).`);
