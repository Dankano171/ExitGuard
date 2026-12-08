import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { loadDotEnvVariables } from "../src/config/env.js";

let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

describe("allowlisted dotenv loading", () => {
  it("loads requested values without parsing or copying wallet secrets", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-env-"));
    const filePath = join(directory, ".env");
    const env: NodeJS.ProcessEnv = {};
    await writeFile(filePath, [
      "JUPITER_API_KEY=fixture-key",
      "AGENT_WALLET_SECRET=must-not-be-loaded",
    ].join("\n"));

    await loadDotEnvVariables(["JUPITER_API_KEY"], filePath, env);

    expect(env.JUPITER_API_KEY).toBe("fixture-key");
    expect(env).not.toHaveProperty("AGENT_WALLET_SECRET");
  });

  it("does not overwrite values already provided by the process environment", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-env-"));
    const filePath = join(directory, ".env");
    const env: NodeJS.ProcessEnv = { JUPITER_API_KEY: "process-key" };
    await writeFile(filePath, "JUPITER_API_KEY=file-key");

    await loadDotEnvVariables(["JUPITER_API_KEY"], filePath, env);

    expect(env.JUPITER_API_KEY).toBe("process-key");
  });
});
