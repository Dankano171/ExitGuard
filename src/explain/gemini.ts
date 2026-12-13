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
  "Write a short plain-English evidence note. You only phrase the supplied fixed facts; do not score, decide, infer causes, or add facts.",
  "Use the supplied verdict exactly and never contradict it.",
  "Refer to every figure only with its supplied placeholder, such as [[F2.value]]. Never write digit characters outside placeholders.",
  "Every sentence must include a supplied fact placeholder; every sentence about holders, concentration, or liquidity must include a placeholder for that factor.",
  "Do not give advice, predictions, buy/sell/exit instructions, or claims about intent, fraud, or cause.",
  "Do not use the words buy, sell, guarantee, should, scam, rug pull, because, caused by, or due to.",
  "Return only JSON with exactly summary, unknowns, and nearThresholds, each a short string. Include [[F1.value]] in summary.",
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
