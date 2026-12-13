import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  emptyNarrativeCache,
  generateNarratives,
  type CachedNarrative,
  type NarrativeCache,
} from "../src/explain/narratives.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const summaryPath = resolve(root, "web/data/live-summary.json");
const outputPath = resolve(root, "web/data/narratives.json");
const cachePath = resolve(root, ".exitguard/narratives-cache.json");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cacheEntry(value: unknown): CachedNarrative | null {
  if (!isRecord(value) || !isRecord(value.template)) return null;
  const { mint, inputHash, template } = value;
  if (
    typeof mint !== "string" ||
    typeof inputHash !== "string" ||
    typeof template.summary !== "string" ||
    typeof template.unknowns !== "string" ||
    typeof template.nearThresholds !== "string"
  ) return null;
  return {
    mint,
    inputHash,
    template: {
      summary: template.summary,
      unknowns: template.unknowns,
      nearThresholds: template.nearThresholds,
    },
  };
}

async function readCache(): Promise<NarrativeCache> {
  try {
    const parsed: unknown = JSON.parse(await readFile(cachePath, "utf8"));
    if (
      !isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.entries) ||
      parsed.entries.some((entry) => cacheEntry(entry) === null)
    ) {
      throw new Error("Narrative cache has an invalid shape");
    }
    const entries = parsed.entries.map(cacheEntry);
    if (entries.some((entry) => entry === null)) {
      throw new Error("Narrative cache has an invalid shape");
    }
    return {
      version: 1,
      entries: entries.filter((entry): entry is CachedNarrative => entry !== null),
    };
  } catch (error) {
    if (
      typeof error === "object" && error !== null && "code" in error &&
      error.code === "ENOENT"
    ) return emptyNarrativeCache();
    throw new Error("Unable to read narrative cache");
  }
}

async function main(): Promise<void> {
  const enabled = process.env.LLM_ENABLED === "true";
  const apiKey = process.env.LLM_API_KEY;
  if (!enabled || !apiKey) return;

  const summary: unknown = JSON.parse(await readFile(summaryPath, "utf8"));
  const previousCache = await readCache();
  const result = await generateNarratives({
    summary,
    enabled,
    provider: process.env.LLM_PROVIDER ?? "",
    model: process.env.LLM_MODEL ?? "",
    apiKey,
    previousCache,
  });
  if (result.skipped) return;

  await mkdir(dirname(outputPath), { recursive: true });
  await mkdir(dirname(cachePath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(result.output, null, 2)}\n`, "utf8");
  await writeFile(cachePath, `${JSON.stringify(result.cache, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  process.stdout.write(
    `Evidence explainer: ${result.output.entries.length} entries, ` +
      `${result.output.fallbacks.length} fallbacks, ${result.modelCalls} model calls\n`,
  );
}

main().catch(() => {
  process.stderr.write("Evidence explainer failed before generating output\n");
  process.exitCode = 1;
});
