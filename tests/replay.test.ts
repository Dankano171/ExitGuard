import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { replayScenario, scenarioSchema } from "../src/replay/replay.js";

const policy = parseRiskPolicy(
  JSON.parse(await readFile(new URL("../config/policy.json", import.meta.url), "utf8")) as unknown,
);

async function loadScenario(id: string) {
  const json = JSON.parse(
    await readFile(new URL(`../scenarios/${id}.json`, import.meta.url), "utf8"),
  ) as unknown;
  return scenarioSchema.parse(json);
}

describe("synthetic scenario replay", () => {
  it("keeps the healthy scenario SAFE throughout", async () => {
    const timeline = replayScenario(await loadScenario("healthy"), policy);
    expect(timeline.length).toBeGreaterThan(0);
    expect(timeline.every((event) => event.verdict === "SAFE")).toBe(true);
    expect(timeline.every((event) =>
      event.report.evidence.some((item) => item.endpoint === "synthetic:scenario/healthy"),
    )).toBe(true);
  });

  it("reaches EXIT for the multi-day slow-rug scenario with full evidence", async () => {
    const timeline = replayScenario(await loadScenario("slow-rug"), policy);
    const exit = timeline.find((event) => event.verdict === "EXIT");

    expect(exit).toBeDefined();
    expect(exit?.report.evidence.some((item) => item.endpoint === "synthetic:scenario/slow-rug"))
      .toBe(true);
    expect(exit?.report.evidence.some((item) => item.jsonPointer === "/history/6/reserveUsd"))
      .toBe(true);
  });

  it("never exits on a price crash without structural changes", async () => {
    const timeline = replayScenario(await loadScenario("price-crash"), policy);
    expect(timeline.every((event) => event.verdict !== "EXIT")).toBe(true);
    expect(timeline.at(-1)?.report.priceUsd?.value).toBe(0.01);
  });

  it("runs the synthetic exit preview through the dry-run executor only", () => {
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url)),
      fileURLToPath(new URL("../scripts/replay.ts", import.meta.url)),
      "slow-rug",
      "--execute",
    ], { encoding: "utf8" });
    const output = `${result.stdout}\n${result.stderr}`;

    expect(result.status).toBe(0);
    expect(output).toContain("SYNTHETIC executor preview: status=dry-run");
    expect(output).toContain("SYNTHETIC only: mocked quote and simulation; no wallet, network, signing, or send.");
  });
});
