import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Evidence } from "../evidence/evidence.js";
import type { RiskReport } from "../risk/engine.js";

export interface ExitEvidenceReport {
  version: string;
  createdAt: string;
  riskReport: RiskReport;
  evidence: Evidence[];
}

export function serializeEvidenceReport(report: RiskReport, version: string): string {
  const output: ExitEvidenceReport = {
    version,
    createdAt: new Date().toISOString(),
    riskReport: report,
    evidence: report.evidence,
  };
  return `${JSON.stringify(output, null, 2)}\n`;
}

export function hashReport(serializedReport: string): string {
  return createHash("sha256").update(serializedReport).digest("hex");
}

export async function saveEvidenceReport(
  report: RiskReport,
  version: string,
  directory = "reports",
  now = new Date(),
): Promise<{ path: string; serialized: string; hash: string }> {
  const serialized = serializeEvidenceReport(report, version);
  const hash = hashReport(serialized);
  const path = await saveSerializedEvidenceReport(serialized, directory, now);
  return { path, serialized, hash };
}

export async function saveSerializedEvidenceReport(
  serialized: string,
  directory = "reports",
  now = new Date(),
): Promise<string> {
  await mkdir(directory, { recursive: true });
  const timestamp = now.toISOString().replaceAll(":", "-");
  const path = resolve(directory, `${timestamp}.json`);
  await writeAtomically(path, serialized);
  return path;
}

export async function verifyEvidenceReport(path: string, expectedHash: string): Promise<boolean> {
  const serialized = await readFile(path, "utf8");
  return hashReport(serialized) === expectedHash.trim().toLowerCase();
}

export function createMemoMessage(
  version: string,
  mint: string,
  verdict: string,
  evidenceHash: string,
  endpoints: string[],
): string {
  const uniqueEndpoints = [...new Set(endpoints)];
  const message = [
    `ExitGuard ${version}`,
    `mint=${mint}`,
    `verdict=${verdict}`,
    `evidence_sha256=${evidenceHash}`,
    `endpoints=${uniqueEndpoints.join(",")}`,
  ].join("\n");
  if (Buffer.byteLength(message, "utf8") > 566) {
    throw new Error("Exit memo exceeds the documented 566-byte Memo program limit");
  }
  return message;
}

async function writeAtomically(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, contents, { encoding: "utf8", mode: 0o600 });
  await rename(temporaryPath, path);
}
