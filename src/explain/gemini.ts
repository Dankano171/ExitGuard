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

export const GEMINI_SYSTEM_INSTRUCTION = `
Write a short plain-English evidence note. You only phrase the supplied fixed facts; do not score, decide, infer causes, or add facts.

OUTPUT RULES
- Return only one JSON object with exactly the string keys "summary", "unknowns", and "nearThresholds".
- Every sentence in every field must contain at least one valid supplied fact placeholder. This also applies when there are no unknowns or no near-threshold factors: write a short sentence grounded by [[F1.value]] instead of leaving a field blank.
- Include [[F1.value]] in summary. Never write SAFE, WATCH, EXIT, INSUFFICIENT_DATA, or the words "insufficient data" in plain text; express a verdict only with its placeholder.
- Never output numeric characters. Spell quantities and time windows in words. The only digits allowed are the digits inside a valid placeholder.
- Factor identifiers are fixed: holder measurements and holder gaps use F2 or F3 placeholders, such as [[F2.value]] or [[F3.sampleCount]]; concentration measurements and concentration gaps use F4 or F7 placeholders, such as [[F4.headroom]] or [[F7.departedCount]]; liquidity, pool, reserve, and liquidity gaps use F5 placeholders, such as [[F5.value]]. Any sentence that mentions holders, concentration, liquidity, pool, reserve, or a gap must include a placeholder belonging to that exact factor. Name the factor when describing a gap; do not mention an unqualified gap.
- Keep each sentence short. Use only facts supplied for this mint, and never contradict the verdict. Do not claim a cause, intent, or prediction and do not give advice or trading instructions.
- Do not use advice, prediction, fraud, intent, or cause language, including buy, sell, guarantee, should, recommend, scam, rug pull, because, caused by, due to, may, might, could, or likely.

FEW-SHOT JSON EXAMPLES
Scored mint:
{"summary":"Recorded result [[F1.value]]. Holder trend is [[F2.state]] at [[F2.value]] against [[F2.threshold]].","unknowns":"No additional unknown is listed for [[F1.value]].","nearThresholds":"Concentration headroom is [[F4.headroom]]; liquidity headroom is [[F5.headroom]]."}

All factors unavailable:
{"summary":"Recorded result [[F1.value]].","unknowns":"Holder data is [[F2.state]]; concentration data is [[F4.state]]; liquidity data is [[F5.state]].","nearThresholds":"No factor is reported near threshold for [[F1.value]]."}

The examples are format and grounding demonstrations only. In each response, use the actual supplied facts and placeholders. Do not copy example verdict text or add unsupported details.
`.trim();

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
          systemInstruction: { parts: [{ text: GEMINI_SYSTEM_INSTRUCTION }] },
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
