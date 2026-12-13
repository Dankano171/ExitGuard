import type { ModelEvidenceFacts } from "./facts.js";

export type ProviderErrorCode = "http" | "timeout" | "response" | "request-cap";

export class ProviderError extends Error {
  constructor(readonly code: ProviderErrorCode) {
    super(`Model request failed: ${code}`);
    this.name = "ProviderError";
  }
}

export interface GeminiRequestOptions {
  model: string;
  apiKey: string;
  facts: ModelEvidenceFacts;
  validatorError?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  beforeRequest: () => void;
}

export interface NarrativeProviderAdapter {
  provider: string;
  generate(options: GeminiRequestOptions): Promise<string>;
}

const SYSTEM_INSTRUCTION = [
  "Write a short plain-English evidence note using only supplied fixed facts; do not score, decide, infer causes, or add facts.",
  "Never write SAFE, WATCH, EXIT, INSUFFICIENT_DATA, or the words insufficient data in plain text. Show the verdict only with [[F1.value]]; never paraphrase or contradict it.",
  "Every sentence in summary, unknowns, and nearThresholds must contain at least one valid placeholder from the supplied facts, even when there are no unknowns or no factors near thresholds. Use [[F1.value]] for an otherwise empty sentence.",
  "Never write any digit character. Spell out numbers and time windows in words; digits may appear only inside an exact supplied placeholder.",
  "Whenever a sentence mentions holders or holder data, include the matching holder placeholder, such as [[F2.state]], [[F2.value]], [[F2.threshold]], [[F2.headroom]], [[F2.sampleCount]], [[F2.coverageHours]], or [[F2.largestGapMinutes]]; use the corresponding longer-window holder placeholder, such as [[F3.state]] or [[F3.largestGapMinutes]], when describing that window.",
  "Whenever a sentence mentions concentration, include a concentration placeholder such as [[F4.state]], [[F4.value]], [[F4.threshold]], [[F4.headroom]], [[F4.sampleCount]], [[F4.coverageHours]], or [[F4.largestGapMinutes]].",
  "Whenever a sentence mentions liquidity, a pool, or a gap/coverage gap, include a placeholder for the exact factor being described: holder gaps use [[F2.largestGapMinutes]] or [[F3.largestGapMinutes]], concentration gaps use [[F4.largestGapMinutes]], and liquidity or pool gaps use [[F5.largestGapMinutes]]. For liquidity or pool details, use a supplied field such as [[F5.state]], [[F5.value]], [[F5.threshold]], [[F5.headroom]], [[F5.sampleCount]], [[F5.coverageHours]], or [[F5.largestGapMinutes]].",
  "Use only placeholders that exist in the supplied facts. Factor facts may have an unavailable state and null values; describe that state with its factor placeholder, and never write a factor name without a placeholder belonging to that factor.",
  "Do not give advice, predictions, buy/sell/exit instructions, or claims about intent, fraud, or cause.",
  "Do not use the words buy, sell, guarantee, should, scam, rug pull, because, caused by, or due to.",
  "Return only JSON with exactly summary, unknowns, and nearThresholds, each a short string. Every sentence, including each example field, must use placeholders as required above.",
  'Accepted scored-mint example: {"summary":"Verdict [[F1.value]]. Holder trend [[F2.state]] at [[F2.value]].","unknowns":"Sample counts: holders [[F2.sampleCount]], concentration [[F4.sampleCount]], pool [[F5.sampleCount]].","nearThresholds":"Headroom: holders [[F2.headroom]], concentration [[F4.headroom]], liquidity [[F5.headroom]]."}',
  'Accepted all-factors-unavailable example: {"summary":"Verdict [[F1.value]]. Holder state [[F2.state]], concentration state [[F4.state]], and liquidity state [[F5.state]].","unknowns":"Holder coverage [[F2.coverageHours]], concentration coverage [[F4.coverageHours]], and pool data [[F5.state]].","nearThresholds":"Threshold comparison states [[F2.state]], [[F4.state]], and [[F5.state]]; verdict remains [[F1.value]]."}',
  "Examples are patterns only: use a placeholder only if that exact fact field exists in the current input. Return no example labels or surrounding prose.",
].join(" ");

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    unknowns: { type: "STRING" },
    nearThresholds: { type: "STRING" },
  },
  required: ["summary", "unknowns", "nearThresholds"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function responseText(value: unknown): string {
  if (!isRecord(value) || !Array.isArray(value.candidates)) {
    throw new ProviderError("response");
  }
  const first = isRecord(value.candidates[0]) ? value.candidates[0] : null;
  const content = isRecord(first?.content) ? first.content : null;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const textPart = parts.find((part) => isRecord(part) && typeof part.text === "string");
  if (!isRecord(textPart) || typeof textPart.text !== "string") {
    throw new ProviderError("response");
  }
  return textPart.text;
}

export async function generateGeminiNarrative(
  options: GeminiRequestOptions,
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(options.model)}:generateContent`;
  const userData = {
    mint: options.facts.mint,
    verdict: options.facts.verdict,
    facts: options.facts.facts,
    ...(options.validatorError ? { validationError: options.validatorError } : {}),
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    options.beforeRequest();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": options.apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
          contents: [{ role: "user", parts: [{ text: JSON.stringify(userData) }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: RESPONSE_SCHEMA,
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (
        typeof error === "object" && error !== null && "name" in error &&
        error.name === "TimeoutError"
      ) throw new ProviderError("timeout");
      throw new ProviderError("http");
    }

    if (response.status === 429 || response.status >= 500) {
      if (attempt === 0) continue;
      throw new ProviderError("http");
    }
    if (!response.ok) throw new ProviderError("http");

    let payload: unknown;
    try {
      payload = await response.json() as unknown;
    } catch {
      throw new ProviderError("response");
    }
    return responseText(payload);
  }

  throw new ProviderError("http");
}

export const GEMINI_PROVIDER_ADAPTER: NarrativeProviderAdapter = {
  provider: "gemini",
  generate: generateGeminiNarrative,
};

export function getNarrativeProviderAdapter(
  provider: string,
): NarrativeProviderAdapter | undefined {
  return provider === GEMINI_PROVIDER_ADAPTER.provider
    ? GEMINI_PROVIDER_ADAPTER
    : undefined;
}
