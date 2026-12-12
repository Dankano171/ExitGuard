import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("poll workflow execution separation", () => {
  it("never enables live trading or configures a wallet secret in GitHub Actions", async () => {
    const workflow = await readFile(
      new URL("../../.github/workflows/poll.yml", import.meta.url),
      "utf8",
    );
    expect(workflow).not.toContain("AGENT_WALLET_SECRET");
    expect(workflow).toContain('EXECUTE_LIVE: "false"');
    expect(workflow).not.toContain('EXECUTE_LIVE: "true"');
  });

  it("polls and deploys on schedule and dispatch within the request budgets", async () => {
    const workflow = await readFile(
      new URL("../../.github/workflows/poll.yml", import.meta.url),
      "utf8",
    );
    expect(workflow).toContain('cron: "17 * * * *"');
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain('COINGECKO_RUN_REQUEST_CAP: "133"');
    expect(workflow).toContain('COINGECKO_CREDIT_CAP: "100000"');
    expect(workflow).toContain("npm run simulate:watchlist");
    expect(workflow).toContain("continue-on-error: true");
    expect(workflow).toContain("JUPITER_API_KEY: ${{ secrets.JUPITER_API_KEY }}");
    expect(workflow).toContain("SOLANA_RPC_URL: ${{ secrets.SOLANA_RPC_URL }}");
    expect(workflow).toContain('EXECUTE_LIVE: "false"');
    expect(workflow).not.toContain("AGENT_WALLET_SECRET");
    expect(workflow).toContain("npm run poll:once");
    expect(workflow).toContain("npm run export-web");
    expect(workflow).toContain("poll-health.json");
    expect(workflow).toContain("actions/upload-pages-artifact@v5");
    expect(workflow).toContain("actions/deploy-pages@v5");
    expect(workflow).toContain("needs: build");
  });
});

describe("Pages workflow separation", () => {
  it("never configures live trading, wallet, Jupiter, or CoinGecko API secrets", async () => {
    const workflow = await readFile(
      new URL("../../.github/workflows/deploy-web.yml", import.meta.url),
      "utf8",
    );
    for (const forbidden of [
      "AGENT_WALLET",
      "EXECUTE_LIVE",
      "JUPITER",
      "COINGECKO_API_KEY",
    ]) {
      expect(workflow).not.toContain(forbidden);
    }
  });

  it("publishes only web assets and does not trigger pull requests", async () => {
    const workflow = await readFile(
      new URL("../../.github/workflows/deploy-web.yml", import.meta.url),
      "utf8",
    );
    expect(workflow).toContain("path: web");
    expect(workflow).not.toContain("pull_request");
    expect(workflow).not.toContain("workflow_run:");
  });
});
