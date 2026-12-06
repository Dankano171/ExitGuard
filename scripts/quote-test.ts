import "dotenv/config";

import { PublicKey } from "@solana/web3.js";
import {
  fetchReadOnlyQuote,
  formatReadOnlyQuoteOutput,
} from "../src/exec/quote-test.js";

async function main(): Promise<void> {
  const mint = process.argv[2];
  const usd = process.argv[3];
  if (!mint || !usd || process.argv.length > 4) {
    throw new Error("Usage: npm run quote-test -- <mint> <usd>");
  }
  try {
    new PublicKey(mint);
  } catch {
    throw new Error("Mint must be a valid Solana public key");
  }

  const result = await fetchReadOnlyQuote(mint, usd);
  console.log(formatReadOnlyQuoteOutput(result));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Jupiter read-only quote failed");
  process.exitCode = 1;
});
