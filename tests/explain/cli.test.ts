import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("evidence explainer command", () => {
  it.each([
    { enabled: "false", apiKey: "" },
    { enabled: "true", apiKey: "" },
  ])("exits quietly before reading export or cache for $enabled/$apiKey", ({ enabled, apiKey }) => {
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("../../node_modules/tsx/dist/cli.mjs", import.meta.url)),
      fileURLToPath(new URL("../../scripts/explain.ts", import.meta.url)),
    ], {
      encoding: "utf8",
      env: {
        ...process.env,
        LLM_ENABLED: enabled,
        LLM_API_KEY: apiKey,
      },
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });
});
