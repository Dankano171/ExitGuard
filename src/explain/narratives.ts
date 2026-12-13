import {
  buildMintExplainFacts,
  inputHash,
  type ModelEvidenceFacts,
  type MintExplainFacts,
} from "./facts.js";
import {
  getNarrativeProviderAdapter,
  ProviderError,
  type ProviderErrorCode,
} from "./gemini.js";
import {
  NARRATIVE_VALIDATION_CHECKS,
  substitutePlaceholders,
  validateNarrative,
  type NarrativeTemplate,
} from "./validator.js";

export interface CachedNarrative {
  mint: string;
  inputHash: string;
  template: NarrativeTemplate;
}

export interface NarrativeCache {
  version: 1;
  entries: CachedNarrative[];
}

export interface NarrativeEntry {
  mint: string;
  verdict: string;
  inputHash: string;
  text: NarrativeTemplate;
  factsUsed: string[];
  validation: { checks: string[]; passed: true };
}

export interface NarrativeFallback {
  mint: string;
  status: "fallback";
  reason: string;
}

export interface NarrativeOutput {
  generatedAt: string;
  provider: string;
  model: string;
  entries: NarrativeEntry[];
  fallbacks: NarrativeFallback[];
}

export interface ExplainRunOptions {
  summary: unknown;
  enabled: boolean;
  provider: string;
  model: string;
  apiKey?: string;
  previousCache?: NarrativeCache;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxModelCalls?: number;
  generatedAt?: string;
}

export interface ExplainRunResult {
  skipped: boolean;
  output: NarrativeOutput;
  cache: NarrativeCache;
  modelCalls: number;
}

interface PreparedMint {
  facts: MintExplainFacts;
  hash: string;
  template?: NarrativeTemplate;
  reason?: string;
}

interface ExportToken {
  tokenAddress?: unknown;
  verdict?: unknown;
}

class RequestCapReached extends Error {
  constructor() {
    super("Request cap reached");
  }
}

const EMPTY_CACHE: NarrativeCache = { version: 1, entries: [] };
const MAX_MODEL_CALLS = 6;

function outputProvider(provider: string): string {
  return provider === "gemini" ? "gemini" : "unsupported";
}

function outputModel(model: string, apiKey: string | undefined): string {
  if (
    !model ||
    (apiKey !== undefined && model.includes(apiKey)) ||
    /^AIza[0-9A-Za-z_-]{20,}$/.test(model) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(model)
  ) return "configured-model";
  return model;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getTokens(summary: unknown): ExportToken[] {
  if (!isRecord(summary) || !Array.isArray(summary.tokens)) {
    throw new Error("Exported summary has an invalid token list");
  }
  const tokens: ExportToken[] = [];
  for (const token of summary.tokens) {
    if (!isRecord(token) || typeof token.tokenAddress !== "string") {
      throw new Error("Exported summary has an invalid token list");
    }
    tokens.push(token);
  }
  return tokens;
}

function safeFallbackReason(code: string): string {
  switch (code) {
    case "timeout":
      return "model request timed out";
    case "request-cap":
      return "run request cap reached";
    case "response":
      return "model response was unavailable";
    case "validation":
      return "model response failed validation twice";
    case "unsupported-provider":
      return "configured provider is not supported";
    case "configuration":
      return "model configuration is incomplete";
    default:
      return "model request failed";
  }
}

function cacheTemplate(
  cached: CachedNarrative | undefined,
  facts: MintExplainFacts,
  hash: string,
): NarrativeTemplate | undefined {
  if (
    !cached || cached.inputHash !== hash || cached.mint !== facts.mintAddress
  ) return undefined;
  const validation = validateNarrative(JSON.stringify(cached.template), facts);
  return validation.passed ? cached.template : undefined;
}

function sortPriority(left: PreparedMint, right: PreparedMint): number {
  const rank = (mint: PreparedMint): number => {
    if (mint.facts.verdict === "EXIT") return 0;
    if (mint.facts.verdict === "WATCH") return 1;
    return mint.template ? 3 : 2;
  };
  return rank(left) - rank(right) ||
    left.facts.mintAddress.localeCompare(right.facts.mintAddress);
}

function getMint(value: ExportToken): string {
  return typeof value.tokenAddress === "string" ? value.tokenAddress : "";
}

function errorCode(error: unknown): string {
  if (error instanceof RequestCapReached) return "request-cap";
  if (error instanceof ProviderError) return error.code satisfies ProviderErrorCode;
  return "http";
}

function modelContent(facts: MintExplainFacts): ModelEvidenceFacts {
  return {
    mint: facts.mint,
    verdict: facts.verdict,
    facts: facts.facts,
  };
}

export async function generateNarratives(
  options: ExplainRunOptions,
): Promise<ExplainRunResult> {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const output: NarrativeOutput = {
    generatedAt,
    provider: outputProvider(options.provider),
    model: outputModel(options.model, options.apiKey),
    entries: [],
    fallbacks: [],
  };
  const cache: NarrativeCache = { version: 1, entries: [] };

  if (!options.enabled || !options.apiKey) {
    return { skipped: true, output, cache, modelCalls: 0 };
  }

  const previousEntries = new Map(
    (options.previousCache?.version === 1 ? options.previousCache.entries : [])
      .map((entry) => [entry.mint, entry]),
  );
  const prepared = new Map<string, PreparedMint>();
  const failures = new Map<string, string>();

  for (const token of getTokens(options.summary)) {
    const mint = getMint(token);
    if (!mint || prepared.has(mint)) continue;
    try {
      const facts = buildMintExplainFacts(token);
      const hash = inputHash(facts);
      const template = cacheTemplate(previousEntries.get(mint), facts, hash);
      prepared.set(mint, { facts, hash, ...(template ? { template } : {}) });
    } catch {
      failures.set(mint, "exported facts are unavailable");
    }
  }

  const pending = [...prepared.values()]
    .filter((mint) => !mint.template)
    .sort(sortPriority);
  let modelCalls = 0;
  const maxModelCalls = Math.max(
    0,
    Math.min(MAX_MODEL_CALLS, Math.floor(options.maxModelCalls ?? MAX_MODEL_CALLS)),
  );

  for (const mint of pending) {
    const adapter = getNarrativeProviderAdapter(options.provider);
    if (!adapter || !options.model) {
      failures.set(
        mint.facts.mintAddress,
        safeFallbackReason(!adapter ? "unsupported-provider" : "configuration"),
      );
      continue;
    }

    let validationError: string | undefined;
    let successfulTemplate: NarrativeTemplate | undefined;
    try {
      for (let validationAttempt = 0; validationAttempt < 2; validationAttempt += 1) {
        const raw = await adapter.generate({
          model: options.model,
          apiKey: options.apiKey,
          facts: modelContent(mint.facts),
          ...(validationError ? { validatorError: validationError } : {}),
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
          beforeRequest: () => {
            if (modelCalls >= maxModelCalls) throw new RequestCapReached();
            modelCalls += 1;
          },
        });
        const credentialEcho = raw.includes(options.apiKey!);
        const validation = credentialEcho
          ? null
          : validateNarrative(raw, mint.facts);
        if (validation?.passed && validation.template) {
          successfulTemplate = validation.template;
          break;
        }
        validationError = credentialEcho
          ? "response contains prohibited credential text"
          : validation?.errors.join("; ") ?? "response failed validation";
      }
    } catch (error) {
      failures.set(mint.facts.mintAddress, safeFallbackReason(errorCode(error)));
      continue;
    }

    if (!successfulTemplate) {
      failures.set(mint.facts.mintAddress, safeFallbackReason("validation"));
      continue;
    }
    const validity = validateNarrative(JSON.stringify(successfulTemplate), mint.facts);
    if (!validity.passed) {
      failures.set(mint.facts.mintAddress, safeFallbackReason("validation"));
      continue;
    }
    mint.template = successfulTemplate;
  }

  for (const token of getTokens(options.summary)) {
    const mintAddress = getMint(token);
    if (!mintAddress) continue;
    const item = prepared.get(mintAddress);
    if (!item) {
      output.fallbacks.push({
        mint: mintAddress,
        status: "fallback",
        reason: failures.get(mintAddress) ?? "exported facts are unavailable",
      });
      continue;
    }
    if (!item.template) {
      output.fallbacks.push({
        mint: mintAddress,
        status: "fallback",
        reason: failures.get(mintAddress) ?? "model request failed",
      });
      continue;
    }

    const validated = validateNarrative(JSON.stringify(item.template), item.facts);
    if (!validated.passed || !validated.template) {
      output.fallbacks.push({
        mint: mintAddress,
        status: "fallback",
        reason: safeFallbackReason("validation"),
      });
      continue;
    }
    output.entries.push({
      mint: mintAddress,
      verdict: item.facts.verdict,
      inputHash: item.hash,
      text: substitutePlaceholders(validated.template, item.facts),
      factsUsed: validated.factsUsed,
      validation: { checks: [...NARRATIVE_VALIDATION_CHECKS], passed: true },
    });
    cache.entries.push({ mint: mintAddress, inputHash: item.hash, template: item.template });
  }

  return { skipped: false, output, cache, modelCalls };
}

export function emptyNarrativeCache(): NarrativeCache {
  return { ...EMPTY_CACHE, entries: [] };
}
