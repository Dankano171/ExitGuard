import { describe, expect, it } from "vitest";
import { generateNarratives } from "../../src/explain/narratives.js";

const apiKey = "TEST_SECRET_API_KEY_123";
const goodModelText = JSON.stringify({
  summary: "Verdict [[F1.value]].",
  unknowns: "",
  nearThresholds: "",
});

function token(index: number, verdict = "SAFE") {
  const mint = `MintAddress${String(index).padStart(3, "0")}Abcdef`;
  return {
    tokenAddress: mint,
    symbol: "PRIVATE SYMBOL",
    verdict,
    coverageHours: { holderTrend: 72, concentrationDrift: 48, liquidityDecay: 48 },
    factorSeriesStats: {
      holderTrend: { sampleCount: 73, largestGapMinutes: 155 },
      concentrationDrift: { sampleCount: 49, largestGapMinutes: 55 },
      liquidityDecay: { sampleCount: 49, largestGapMinutes: 60 },
    },
    factors: {
      holderTrend: {
        status: "AVAILABLE",
        change24hPct: -2,
        change72hPct: -4,
        thresholds: { change24hPct: -10, change72hPct: -30 },
      },
      concentrationDrift: {
        status: "AVAILABLE",
        changeTop10PctPoints: 2,
        thresholdPctPoints: 8,
        cohortTurnover: { departedCount: 1, netShareLeavingPp: 1.5 },
        evidence: [],
      },
      liquidityDecay: {
        status: "AVAILABLE",
        changeReservePct: -5,
        thresholdPct: -25,
        evidence: [{ metric: "pinned pool address" }],
      },
    },
  };
}

function successfulResponse(text = goodModelText): Response {
  return new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text }] } }],
  }), { status: 200 });
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

function userFacts(init: RequestInit | undefined): Record<string, unknown> {
  const body = requestBody(init);
  const contents = body.contents as Array<{ parts: Array<{ text: string }> }>;
  return JSON.parse(contents[0]!.parts[0]!.text) as Record<string, unknown>;
}

function options(tokens: ReturnType<typeof token>[], fetchImpl: typeof fetch) {
  return {
    summary: { tokens },
    enabled: true,
    provider: "gemini",
    model: "configured-model-id",
    apiKey,
    fetchImpl,
    generatedAt: "2026-12-13T00:00:00.000Z",
  };
}

describe("evidence narrative generation", () => {
  it("reuses unchanged cached templates without making a model request", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return successfulResponse();
    };
    const first = await generateNarratives(options([token(1)], fetchImpl));
    const second = await generateNarratives({
      ...options([token(1)], fetchImpl),
      previousCache: first.cache,
    });

    expect(first.modelCalls).toBe(1);
    expect(second.modelCalls).toBe(0);
    expect(calls).toBe(1);
    expect(second.output.entries).toHaveLength(1);
  });

  it("prioritizes all EXIT mints before WATCH and SAFE within the six-call cap", async () => {
    const seenVerdicts: string[] = [];
    let calls = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      const facts = userFacts(init);
      seenVerdicts.push(String(facts.verdict));
      return successfulResponse();
    };
    const mints = [
      token(1, "SAFE"),
      token(2, "WATCH"),
      token(3, "EXIT"),
      token(4, "SAFE"),
      token(5, "WATCH"),
      token(6, "EXIT"),
      token(7, "SAFE"),
      token(8, "INSUFFICIENT_DATA"),
      token(9, "EXIT"),
    ];
    const result = await generateNarratives(options(mints, fetchImpl));

    expect(result.modelCalls).toBe(6);
    expect(calls).toBe(6);
    expect(seenVerdicts.slice(0, 3)).toEqual(["EXIT", "EXIT", "EXIT"]);
    expect(seenVerdicts.slice(3, 5)).toEqual(["WATCH", "WATCH"]);
    expect(seenVerdicts[5]).toBe("SAFE");
    expect(result.output.entries).toHaveLength(6);
    expect(result.output.fallbacks).toHaveLength(3);
  });

  it("does not call the model when disabled or when the key is missing", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return successfulResponse();
    };
    const disabled = await generateNarratives({
      ...options([token(1)], fetchImpl),
      enabled: false,
    });
    const keyless = await generateNarratives({
      summary: { tokens: [token(1)] },
      enabled: true,
      provider: "gemini",
      model: "configured-model-id",
      fetchImpl,
    });

    expect(disabled.skipped).toBe(true);
    expect(keyless.skipped).toBe(true);
    expect(calls).toBe(0);
  });

  it("retries one validation failure with its code-generated error, then accepts valid JSON", async () => {
    const sentFacts: Record<string, unknown>[] = [];
    let calls = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      sentFacts.push(userFacts(init));
      return successfulResponse(
        calls === 1
          ? JSON.stringify({ summary: "Verdict [[F1.value]] at 12.", unknowns: "", nearThresholds: "" })
          : goodModelText,
      );
    };
    const result = await generateNarratives(options([token(1)], fetchImpl));

    expect(calls).toBe(2);
    expect(sentFacts[1]).toHaveProperty("validationError");
    expect(result.output.entries).toHaveLength(1);
  });

  it("falls back after timeout or retried rate limits without leaking model text or credentials", async () => {
    const timeoutFetch: typeof fetch = async () => {
      throw new DOMException("request timed out", "TimeoutError");
    };
    const timeoutResult = await generateNarratives(options([token(1)], timeoutFetch));
    let rateLimitCalls = 0;
    const rateLimitFetch: typeof fetch = async () => {
      rateLimitCalls += 1;
      return new Response(null, { status: 429 });
    };
    const rateLimitResult = await generateNarratives(options([token(2)], rateLimitFetch));

    expect(timeoutResult.output.entries).toHaveLength(0);
    expect(timeoutResult.output.fallbacks[0]?.status).toBe("fallback");
    expect(rateLimitCalls).toBe(2);
    expect(rateLimitResult.modelCalls).toBe(2);
    expect(rateLimitResult.output.fallbacks).toHaveLength(1);
    const serialized = JSON.stringify({
      output: rateLimitResult.output,
      cache: rateLimitResult.cache,
    });
    expect(serialized).not.toContain(apiKey);
    expect(serialized).not.toContain("request timed out");
  });

  it("sends only the short mint and emits validated substituted values", async () => {
    let requestUrl = "";
    let requestHeaders: HeadersInit | undefined;
    let requestText = "";
    const fetchImpl: typeof fetch = async (input, init) => {
      requestUrl = String(input);
      requestHeaders = init?.headers;
      requestText = String(init?.body);
      return successfulResponse();
    };
    const source = token(1, "EXIT");
    const result = await generateNarratives(options([source], fetchImpl));
    const entry = result.output.entries[0]!;
    const body = JSON.parse(requestText) as {
      generationConfig: { responseMimeType: string; responseSchema: unknown };
    };

    expect(requestUrl).not.toContain(apiKey);
    expect(JSON.stringify(requestHeaders)).toContain(apiKey);
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.responseSchema).toMatchObject({
      type: "OBJECT",
      required: ["summary", "unknowns", "nearThresholds"],
    });
    expect(requestText).not.toContain(source.tokenAddress);
    expect(requestText).toContain("Mint...cdef");
    expect(entry.text.summary).toBe("Verdict EXIT.");
    expect(entry.validation).toMatchObject({ passed: true });
    expect(JSON.stringify(result.output)).not.toContain(apiKey);
  });

  it("does not serialize credentials supplied in misconfigured metadata fields", async () => {
    const result = await generateNarratives({
      summary: { tokens: [token(1)] },
      enabled: true,
      provider: apiKey,
      model: apiKey,
      apiKey,
      fetchImpl: async () => successfulResponse(),
    });

    expect(result.output.provider).toBe("unsupported");
    expect(result.output.model).toBe("configured-model");
    expect(JSON.stringify(result.output)).not.toContain(apiKey);
    expect(result.output.fallbacks[0]?.status).toBe("fallback");
  });

  it("discards provider text containing the configured API key", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return successfulResponse(JSON.stringify({
        summary: `Verdict [[F1.value]]. ${apiKey}`,
        unknowns: "",
        nearThresholds: "",
      }));
    };
    const result = await generateNarratives(options([token(1)], fetchImpl));

    expect(calls).toBe(2);
    expect(result.output.entries).toHaveLength(0);
    expect(result.output.fallbacks).toHaveLength(1);
    expect(JSON.stringify(result.output)).not.toContain(apiKey);
    expect(JSON.stringify(result.cache)).not.toContain(apiKey);
  });
});
