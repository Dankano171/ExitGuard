import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { renderCompactReport } from "../src/risk/format.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { replayScenario, scenarioSchema } from "../src/replay/replay.js";

const SCENARIOS_DIR = new URL("../scenarios/", import.meta.url);
const POLICY_FILE = fileURLToPath(new URL("../config/policy.json", import.meta.url));

async function main(): Promise<void> {
  const id = process.argv[2];
  if (!id || !/^[a-z0-9-]+$/.test(id)) {
    throw new Error("Usage: npm run replay -- <healthy|slow-rug|price-crash> [--json]");
  }
  const scenarioFile = fileURLToPath(new URL(`${id}.json`, SCENARIOS_DIR));
  const [scenarioJson, policyJson] = await Promise.all([
    readFile(scenarioFile, "utf8"),
    readFile(POLICY_FILE, "utf8"),
  ]);
  const scenario = scenarioSchema.parse(JSON.parse(scenarioJson) as unknown);
  const policy = parseRiskPolicy(JSON.parse(policyJson) as unknown);
  const timeline = replayScenario(scenario, policy);
  const output = {
    label: "SYNTHETIC",
    scenario: scenario.id,
    description: "SYNTHETIC time-compressed data; no live CoinGecko observations.",
    timeline,
    exitEvidence: timeline.find((event) => event.verdict === "EXIT")?.report.evidence ?? [],
  };
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(`SYNTHETIC scenario replay: ${scenario.id}`);
  console.log("Time | holder trend (24h/72h) | concentration drift | liquidity decay | verdict");
  for (const event of timeline) {
    console.log([
      event.ts,
      `${event.holderTrend.change24hPct?.value.toFixed(2) ?? "n/a"}%/${event.holderTrend.change72hPct?.value.toFixed(2) ?? "n/a"}% ${event.holderTrend.breached ? "BREACH" : "OK"}`,
      `${event.concentrationDrift.changeTop10PctPoints?.value.toFixed(2) ?? "n/a"}pp ${event.concentrationDrift.breached ? "BREACH" : "OK"}`,
      `${event.liquidityDecay.changeReservePct?.value.toFixed(2) ?? "n/a"}% ${event.liquidityDecay.breached ? "BREACH" : "OK"}`,
      event.verdict,
      `source=synthetic:scenario/${scenario.id}@${event.ts}`,
    ].join(" | "));
  }
  const firstExit = timeline.find((event) => event.verdict === "EXIT");
  if (firstExit) {
    console.log(`SYNTHETIC evidence trace at EXIT (${firstExit.ts}):`);
    console.log(renderCompactReport(
      firstExit.report,
      "SYNTHETIC scenario data; no live CoinGecko observations.",
    ));
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "SYNTHETIC scenario replay failed");
  process.exitCode = 1;
});
