import { verifyEvidenceReport } from "../src/exec/report.js";

async function main(): Promise<void> {
  const file = process.argv[2];
  const hash = process.argv[3];
  if (!file || !hash) throw new Error("Usage: npm run verify-report -- <file> <sha256>");
  if (!/^[a-f0-9]{64}$/i.test(hash)) throw new Error("Expected a 64-character SHA-256 hash");
  if (!await verifyEvidenceReport(file, hash)) {
    console.error("Report hash mismatch");
    process.exitCode = 1;
    return;
  }
  console.log("Report hash verified");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Report verification failed");
  process.exitCode = 1;
});
