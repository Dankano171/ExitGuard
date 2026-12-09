import "dotenv/config";

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { CoinGeckoClient, configFromEnv } from "../src/coingecko/client.js";
import { findCandidates, parseCandidatesConfig } from "../src/candidates/candidates.js";

let activeClient: CoinGeckoClient | undefined;

function compactEvidence(
  evidence: {
    endpoint: string;
    paramsWithoutKey: Record<string, string>;
    fetchedAt: string;
    rawValue: unknown;
    jsonPointer: string;
  },
): string {
  return `${evidence.endpoint} ${JSON.stringify(evidence.paramsWithoutKey)} ` +
    `@${evidence.fetchedAt} ${evidence.jsonPointer}=${JSON.stringify(evidence.rawValue)}`;
}

async function main(): Promise<void> {
  const debug = process.argv.includes("--debug");
  const config = parseCandidatesConfig(JSON.parse(await readFile("config/candidates.json", "utf8")));
  let savedPoolsResponse = false;
  const client = new CoinGeckoClient({
    ...configFromEnv(),
    maxRequests: 33,
    maxRetries: 0,
    cacheTtlMs: 60_000,
    logger: {
      info: (message) => { if (!debug) return; console.info(message); },
      warn: (message) => { if (!debug) return; console.warn(message); },
      error: (message) => { if (!debug) return; console.error(message); },
    },
    ...(debug
      ? {
        onResponse: async ({ path, status, contentType, bodyPreview, rawBody }) => {
          console.info(
            `[debug] ${path} HTTP ${status} content-type=${contentType ?? "(missing)"} ` +
            `body=${JSON.stringify(bodyPreview)}`,
          );
          if (path === "/onchain/pools/megafilter" && !savedPoolsResponse) {
            await writeFile("fixtures/candidates-pools-response.json", rawBody, "utf8");
            savedPoolsResponse = true;
            console.info("[debug] saved fixtures/candidates-pools-response.json");
          }
        },
      }
      : {}),
  });
  activeClient = client;
  const result = await findCandidates(client, { config });
  const cachePath = ".exitguard/candidate-screening.json";
  await mkdir(dirname(cachePath), { recursive: true });
  await writeFile(cachePath, `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    candidates: result.candidates,
  }, null, 2)}\n`, "utf8");

  console.log("Data provided by CoinGecko / GeckoTerminal.");
  for (const notice of result.notices) {
    console.warn(`Notice: ${notice}`);
  }
  if (result.candidates.length === 0) {
    console.log("No Solana tokens matched with complete required data.");
  } else {
    console.table(result.candidates.map((candidate) => ({
      symbol: candidate.symbol,
      mintAddress: candidate.mintAddress,
      liquidityUsd: candidate.liquidityUsd,
      volume24hUsd: candidate.volume24hUsd,
      holderCount: candidate.holderCount,
      holderChange7dPct: candidate.holderChange7dPct,
    })));
    for (const candidate of result.candidates) {
      console.log(`${candidate.symbol} ${candidate.mintAddress}`);
      console.log(`  liquidity: ${compactEvidence(candidate.evidence.liquidityUsd)}`);
      console.log(`  24h volume: ${compactEvidence(candidate.evidence.volume24hUsd)}`);
      console.log(`  pool age (days): ${compactEvidence(candidate.evidence.poolAgeDays)}`);
      console.log(`  holders: ${compactEvidence(candidate.evidence.holderCount)}`);
      console.log(
        `  holders 7d: ${candidate.holderChange.firstCount} -> ${candidate.holderChange.lastCount}; ` +
        compactEvidence(candidate.evidence.holderChange7dPct),
      );
    }
  }
  console.log(`Requests used: ${result.requestsUsed}/${result.requestsMaximum}.`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "CoinGecko candidates request failed";
  console.error(message.replace(/https?:\/\/\S+/gi, "[REDACTED_URL]"));
  console.error(`Requests used: ${activeClient?.requestsMade ?? 0}/33.`);
  process.exitCode = 1;
});
