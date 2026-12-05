export interface Evidence {
  endpoint: string;
  paramsWithoutKey: Record<string, string>;
  fetchedAt: string;
  rawValue: unknown;
  jsonPointer: string;
}

export interface Evidenced<T> {
  value: T;
  evidence: Evidence[];
}

export interface EvidenceContext {
  endpoint: string;
  paramsWithoutKey: Record<string, string>;
  fetchedAt: string;
}

export function evidenceFor(
  context: EvidenceContext,
  rawValue: unknown,
  jsonPointer: string,
): Evidence {
  return {
    endpoint: context.endpoint,
    paramsWithoutKey: { ...context.paramsWithoutKey },
    fetchedAt: context.fetchedAt,
    rawValue,
    jsonPointer,
  };
}

export function evidenced<T>(
  value: T,
  context: EvidenceContext,
  rawValue: unknown,
  jsonPointer: string,
): Evidenced<T> {
  return { value, evidence: [evidenceFor(context, rawValue, jsonPointer)] };
}

export function renderEvidenceTrace(evidence: Evidence[]): string {
  const unique = new Map<string, Evidence>();
  for (const item of evidence) {
    const key = [
      item.endpoint,
      item.fetchedAt,
      item.jsonPointer,
      JSON.stringify(item.paramsWithoutKey),
    ].join("\n");
    unique.set(key, item);
  }

  return [...unique.values()]
    .map((item) => {
      const raw = JSON.stringify(item.rawValue);
      const compactRaw = raw.length > 120 ? `${raw.slice(0, 117)}...` : raw;
      return `${item.endpoint} ${JSON.stringify(item.paramsWithoutKey)} @${item.fetchedAt} ` +
      `${item.jsonPointer || "/"} = ${compactRaw}`;
    })
    .join("\n");
}
