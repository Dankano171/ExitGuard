import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFile as readSourceFile } from "node:fs/promises";
import {
  createMemoMessage,
  hashReport,
  saveEvidenceReport,
  verifyEvidenceReport,
} from "../../src/exec/report.js";
import { parseRiskPolicy } from "../../src/risk/policy.js";
import { replayScenario, scenarioSchema } from "../../src/replay/replay.js";

const policy = parseRiskPolicy(
  JSON.parse(await readSourceFile(new URL("../../config/policy.json", import.meta.url), "utf8")) as unknown,
);
const scenario = scenarioSchema.parse(
  JSON.parse(await readSourceFile(new URL("../../scenarios/slow-rug.json", import.meta.url), "utf8")) as unknown,
);
const exitReport = replayScenario(scenario, policy).find((event) => event.verdict === "EXIT")!.report;

describe("evidence report and memo", () => {
  it("hashes, saves, and verifies a report", async () => {
    const directory = await mkdtemp(join(tmpdir(), "exitguard-report-"));
    try {
      const saved = await saveEvidenceReport({
        ...exitReport,
        evaluatedAt: "2026-12-06T00:00:00.000Z",
      }, "test", directory, new Date("2026-12-06T00:00:00.000Z"));

      expect(hashReport(saved.serialized)).toBe(saved.hash);
      expect(await verifyEvidenceReport(saved.path, saved.hash)).toBe(true);
      expect(await readFile(saved.path, "utf8")).toBe(saved.serialized);
      expect(await verifyEvidenceReport(saved.path, "0".repeat(64))).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps the memo below the documented 566-byte limit", () => {
    const message = createMemoMessage(
      "0.1.0",
      "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump",
      "EXIT",
      "a".repeat(64),
      ["/onchain/networks/solana/tokens/{address}/top_holders"],
    );
    expect(Buffer.byteLength(message, "utf8")).toBeLessThanOrEqual(566);
    expect(message).toContain("evidence_sha256=");
    expect(() => createMemoMessage("0.1.0", "mint", "EXIT", "hash", ["x".repeat(600)]))
      .toThrow(/566-byte/);
  });
});
