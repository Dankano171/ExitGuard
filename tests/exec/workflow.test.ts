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

  it("records explicit poll coverage counts and categorized reasons", async () => {
    const workflow = await readFile(
      new URL("../../.github/workflows/poll.yml", import.meta.url),
      "utf8",
    );
    const healthStep = workflow.slice(
      workflow.indexOf("- name: Record poll health"),
      workflow.indexOf("\n      - name:", workflow.indexOf("- name: Record poll health") + 1),
    );
    expect(healthStep).toContain("polledCount");
    expect(healthStep).toContain("failedCount");
    expect(healthStep).toContain("totalWatchlist");
    expect(healthStep).toContain("errorCategories");
    expect(healthStep).toContain('status = "partial"');
    expect(healthStep).toContain('status = "failure"');
  });

  it("restores and saves incident archives with the persistent poll state", async () => {
    const workflow = await readFile(
      new URL("../../.github/workflows/poll.yml", import.meta.url),
      "utf8",
    );
    const restoreIndex = workflow.indexOf("- name: Restore poll state");
    const saveIndex = workflow.indexOf("- name: Save poll state");
    const exportIndex = workflow.indexOf("- name: Export static demo data");
    const restoreBlock = workflow.slice(restoreIndex, workflow.indexOf("\n      - name:", restoreIndex + 1));
    const saveBlock = workflow.slice(saveIndex, workflow.indexOf("\n      - name:", saveIndex + 1));
    expect(restoreIndex).toBeGreaterThanOrEqual(0);
    expect(saveIndex).toBeGreaterThan(restoreIndex);
    expect(exportIndex).toBeGreaterThan(saveIndex);
    expect(restoreBlock).toContain("path: .exitguard");
    expect(saveBlock).toContain("path: .exitguard");
  });

  it("runs the optional explainer after export with its own narrow cache and credentials", async () => {
    const workflow = await readFile(
      new URL("../../.github/workflows/poll.yml", import.meta.url),
      "utf8",
    );
    const exportIndex = workflow.indexOf("- name: Export static demo data");
    const explainIndex = workflow.indexOf("- name: Generate optional evidence narratives");
    const cacheSaveIndex = workflow.indexOf("- name: Save narrative cache");
    const uploadIndex = workflow.indexOf("- name: Upload Pages artifact");
    const explainBlock = workflow.slice(explainIndex, workflow.indexOf("\n      - name:", explainIndex + 1));
    const cacheSaveBlock = workflow.slice(
      cacheSaveIndex,
      workflow.indexOf("\n      - name:", cacheSaveIndex + 1),
    );

    expect(exportIndex).toBeGreaterThanOrEqual(0);
    expect(explainIndex).toBeGreaterThan(exportIndex);
    expect(cacheSaveIndex).toBeGreaterThan(explainIndex);
    expect(uploadIndex).toBeGreaterThan(explainIndex);
    expect(uploadIndex).toBeGreaterThan(cacheSaveIndex);
    expect(explainBlock).toContain("id: explain");
    expect(explainBlock).toContain("if: always()");
    expect(explainBlock).toContain("continue-on-error: true");
    expect(explainBlock).toContain("timeout-minutes: 3");
    expect(explainBlock).toContain("run: npm run explain");
    expect(explainBlock).toContain("LLM_ENABLED: ${{ vars.LLM_ENABLED }}");
    expect(explainBlock).toContain("LLM_PROVIDER: ${{ vars.LLM_PROVIDER }}");
    expect(explainBlock).toContain("LLM_MODEL: ${{ vars.LLM_MODEL }}");
    expect(explainBlock).toContain("LLM_API_KEY: ${{ secrets.LLM_API_KEY }}");
    expect(explainBlock).not.toContain("JUPITER_API_KEY");
    expect(explainBlock).not.toContain("SOLANA_RPC_URL");
    expect([...explainBlock.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((match) => match[1]))
      .toEqual(["LLM_API_KEY"]);
    expect(cacheSaveBlock).toContain("if: always()");
    expect(cacheSaveBlock).toContain("continue-on-error: true");
    expect(workflow).toContain("exitguard-narr-${{ runner.os }}-${{ github.run_id }}");
    expect(workflow).toContain("restore-keys: |\n            exitguard-narr-${{ runner.os }}-");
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
