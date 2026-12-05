import "dotenv/config";

import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CoinGeckoClient, configFromEnv } from "../src/coingecko/client.js";
import { parseRiskPolicy } from "../src/risk/policy.js";
import { SnapshotStore, validateSolanaAddress } from "../src/store/snapshot-store.js";
import { runPollCycle } from "../src/poller/poller.js";
import { CreditCapReached, PollerStateStore } from "../src/poller/state-store.js";

const POLICY_FILE = fileURLToPath(new URL("../config/policy.json", import.meta.url));

function positiveInteger(raw: string | undefined, fallback: number, name: string): number {
  const value = Number(raw ?? fallback);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function safeErrorMessage(error: unknown): string {
  if (error instanceof CreditCapReached) return error.message;
  return error instanceof Error ? error.message.replace(/https?:\/\/\S+/gi, "[REDACTED_URL]") : "Unknown poller error";
}

async function main(): Promise<void> {
  const tokenAddresses = (process.argv[2] ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  if (tokenAddresses.length === 0) {
    throw new Error("Usage: npm run watch -- <addr1,addr2>");
  }
  for (const address of tokenAddresses) validateSolanaAddress(address);

  const cap = positiveInteger(process.env.COINGECKO_CREDIT_CAP, 20_000, "COINGECKO_CREDIT_CAP");
  const cycleMs = positiveInteger(process.env.WATCH_CYCLE_INTERVAL_MS, 60_000, "WATCH_CYCLE_INTERVAL_MS");
  const policy = parseRiskPolicy(JSON.parse(await readFile(POLICY_FILE, "utf8")) as unknown);
  const stateStore = new PollerStateStore();
  const snapshotStore = new SnapshotStore();
  const client = new CoinGeckoClient({
    ...configFromEnv(),
    maxRequests: Number.MAX_SAFE_INTEGER,
    maxRetries: 0,
    cacheTtlMs: 60_000,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    onRequest: async () => {
      await stateStore.reserveRequest(cap);
    },
  });

  console.info("Starting persistent watch with a configured CoinGecko request cap. Data provided by CoinGecko / GeckoTerminal.");
  while (true) {
    for (const tokenAddress of tokenAddresses) {
      try {
        const cycle = await runPollCycle({
          tokenAddress,
          client,
          snapshotStore,
          stateStore,
          policy,
          creditCap: cap,
        });
        console.info(
          `${new Date().toISOString()} ${tokenAddress} ${cycle.report.verdict}`,
        );
      } catch (error) {
        if (error instanceof CreditCapReached) {
          console.error(error.message);
          return;
        }
        console.error(`${tokenAddress}: ${safeErrorMessage(error)}`);
      }
    }
    await sleep(cycleMs);
  }
}

main().catch((error: unknown) => {
  console.error(safeErrorMessage(error));
  process.exitCode = 1;
});
