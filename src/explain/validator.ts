import type { ExplainFact, FactValue, MintExplainFacts } from "./facts.js";

export interface NarrativeTemplate {
  summary: string;
  unknowns: string;
  nearThresholds: string;
}

export interface NarrativeValidation {
  passed: boolean;
  errors: string[];
  factsUsed: string[];
  checks: string[];
  template?: NarrativeTemplate;
}

const keys = ["summary", "unknowns", "nearThresholds"] as const;
const fieldLimits: Record<(typeof keys)[number], number> = {
  summary: 360,
  unknowns: 240,
  nearThresholds: 240,
};
const placeholderPattern = /\[\[([A-Z]\d+)\.([A-Za-z][A-Za-z0-9]*)\]\]/g;
const forbiddenPatterns = [
  /\bbuy\b/i,
  /\bsell\b/i,
  /\bguarantee\b/i,
  /\bwill\s+rise\b/i,
  /\bwill\s+fall\b/i,
  /\bscam\b/i,
  /\brug\s+pull\b/i,
  /\badvice\b/i,
  /\bshould\b/i,
  /\brecommend(?:s|ed|ing)?\b/i,
  /\bexit\s+(?:now|immediately|this\s+position|the\s+position)\b/i,
  /\bbecause\b/i,
  /\bcaused\s+by\b/i,
  /\bdue\s+to\b/i,
  /\bcause(?:s|d)?\b/i,
  /\bas\s+a\s+result\b/i,
  /\bleads?\s+to\b/i,
  /\bresult(?:s|ed)?\s+in\b/i,
  /\bsuggest(?:s|ed)?\b/i,
  /\bintent(?:ional|ion|ions)?\b/i,
  /\bfraud\b/i,
  /\bpredict(?:ion|ed|s)?\b/i,
  /\bforecast(?:s|ed|ing)?\b/i,
  /\b(?:may|might|could|likely|unlikely|expect(?:s|ed|ing)?)\b/i,
  /\bAIza[0-9A-Za-z_-]{20,}\b/i,
  /\bsk-[A-Za-z0-9_-]{16,}\b/i,
];

export const NARRATIVE_VALIDATION_CHECKS = [
  "exact-json-keys",
  "known-fact-placeholders",
  "digit-free-model-text",
  "forbidden-language-absent",
  "length-limits",
  "verdict-placeholder-present",
  "verdict-not-restated",
  "every-sentence-grounded",
  "factor-claims-grounded",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function topLevelObjectKeys(raw: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let stringStart = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "\"") {
        inString = false;
        if (depth === 1) {
          let next = index + 1;
          while (/\s/.test(raw[next] ?? "")) next += 1;
          if (raw[next] === ":") {
            const parsedKey: unknown = JSON.parse(raw.slice(stringStart, index + 1));
            if (typeof parsedKey === "string") found.push(parsedKey);
          }
        }
      }
      continue;
    }
    if (character === "\"") {
      inString = true;
      stringStart = index;
    } else if (character === "{" || character === "[") {
      depth += 1;
    } else if (character === "}" || character === "]") {
      depth -= 1;
    }
  }
  return found;
}

function parseTemplate(raw: string): NarrativeTemplate | null {
  if (raw.length > 4096) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const actualKeys = Object.keys(parsed).sort();
  const expectedKeys = [...keys].sort();
  const sourceKeys = topLevelObjectKeys(raw).sort();
  if (
    actualKeys.length !== keys.length ||
    !expectedKeys.every((key, index) => actualKeys[index] === key) ||
    sourceKeys.length !== expectedKeys.length ||
    !expectedKeys.every((key, index) => sourceKeys[index] === key) ||
    !keys.every((key) => typeof parsed[key] === "string")
  ) return null;
  return {
    summary: parsed.summary as string,
    unknowns: parsed.unknowns as string,
    nearThresholds: parsed.nearThresholds as string,
  };
}

function factById(facts: MintExplainFacts): Map<string, ExplainFact> {
  return new Map(facts.facts.map((fact) => [fact.id, fact]));
}

function sentencesAreGrounded(
  value: string,
  factsById: Map<string, ExplainFact>,
): boolean {
  const factorTerms: Record<NonNullable<ExplainFact["factor"]>, RegExp> = {
    holderTrend: /\bholders?\b/i,
    concentrationDrift: /\bconcentration\b|\btop[\s-]*10\b/i,
    liquidityDecay: /\bliquidity\b|\breserve\b|\bpool\b/i,
  };
  const sentences = value
    .replace(placeholderPattern, (_placeholder, id: string) => ` <FACT:${id}> `)
    .split(/[.!?;\n]+/);
  return sentences.every((sentence) => {
    const referencedIds = [...sentence.matchAll(/<FACT:([A-Z]\d+)>/g)]
      .map((match) => match[1]!);
    if (sentence.trim() && referencedIds.length === 0) return false;
    return (Object.entries(factorTerms) as Array<
      [NonNullable<ExplainFact["factor"]>, RegExp]
    >).every(([factor, pattern]) =>
      !pattern.test(sentence) || referencedIds.some((id) =>
        factsById.get(id)?.factor === factor
      )
    );
  });
}

export function validateNarrative(
  raw: string,
  facts: MintExplainFacts,
): NarrativeValidation {
  const template = parseTemplate(raw);
  if (!template) {
    return {
      passed: false,
      errors: ["response must be valid JSON with exactly the required string keys"],
      factsUsed: [],
      checks: [...NARRATIVE_VALIDATION_CHECKS],
    };
  }

  const errors: string[] = [];
  const factsById = factById(facts);
  const allText = keys.map((key) => template[key]).join("\n");
  const placeholders = [...allText.matchAll(placeholderPattern)];
  const strippedText = allText.replace(placeholderPattern, "");
  const malformedPlaceholder = strippedText.includes("[[") || strippedText.includes("]]");

  if (malformedPlaceholder || placeholders.some((match) => {
    const fact = factsById.get(match[1]!);
    return !fact || !(match[2]! in fact.fields);
  })) {
    errors.push("response contains an unknown or malformed fact placeholder");
  }
  if (/\p{N}/u.test(strippedText)) {
    errors.push("response contains a digit outside a fact placeholder");
  }
  if (forbiddenPatterns.some((pattern) => pattern.test(strippedText))) {
    errors.push("response contains prohibited advice, prediction, or cause language");
  }
  if (keys.some((key) => template[key].length > fieldLimits[key])) {
    errors.push("response exceeds a text length limit");
  }
  if (!template.summary.includes("[[F1.value]]")) {
    errors.push("summary must include the verdict placeholder");
  }
  if (/\b(?:SAFE|WATCH|EXIT|INSUFFICIENT[_\s]DATA)\b/i.test(strippedText)) {
    errors.push("verdict labels must use the supplied verdict placeholder");
  }
  if (keys.some((key) => !sentencesAreGrounded(template[key], factsById))) {
    errors.push("every sentence must include a placeholder for its supporting fact");
  }

  const factsUsed = [...new Set(placeholders.map((match) => match[1]!))];
  return {
    passed: errors.length === 0,
    errors,
    factsUsed,
    checks: [...NARRATIVE_VALIDATION_CHECKS],
    ...(errors.length === 0 ? { template } : {}),
  };
}

export function substitutePlaceholders(
  template: NarrativeTemplate,
  facts: MintExplainFacts,
): NarrativeTemplate {
  const factsById = factById(facts);
  const substitute = (value: string): string =>
    value.replace(placeholderPattern, (_placeholder, id: string, field: string) => {
      const fact = factsById.get(id);
      if (!fact || !(field in fact.fields)) {
        throw new Error("Cannot substitute an unknown fact placeholder");
      }
      return formatValue(fact.fields[field]!, fact.units[field] ?? "");
    });
  return {
    summary: substitute(template.summary),
    unknowns: substitute(template.unknowns),
    nearThresholds: substitute(template.nearThresholds),
  };
}

function formatValue(value: FactValue, unit: string): string {
  if (value === null) return "unavailable";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string") return value;
  const formatted = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return unit === "%"
    ? `${formatted}%`
    : unit ? `${formatted} ${unit}` : formatted;
}
