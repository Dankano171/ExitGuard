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

export const MAX_MEMO_BYTES = 566;
export const COMPACT_MEMO_BYTES = 160;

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
): string {
  if (!/^[a-f0-9]{64}$/i.test(evidenceHash)) {
    throw new Error("Exit memo requires a full SHA-256 evidence hash");
  }
  const message = [version, mint.slice(0, 8), verdict, evidenceHash].join("|");
  const byteLength = Buffer.byteLength(message, "utf8");
  if (byteLength > COMPACT_MEMO_BYTES) {
    throw new Error("Compact exit memo exceeds the 160-byte limit");
  }
  if (byteLength > MAX_MEMO_BYTES) {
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
