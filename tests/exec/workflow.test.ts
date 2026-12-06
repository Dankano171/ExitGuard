import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("poll workflow execution separation", () => {
  it("never configures live trading or a wallet secret in GitHub Actions", async () => {
    const workflow = await readFile(
      new URL("../../.github/workflows/poll.yml", import.meta.url),
      "utf8",
    );
    expect(workflow).not.toContain("AGENT_WALLET_SECRET");
    expect(workflow).not.toContain("EXECUTE_LIVE");
  });
});
