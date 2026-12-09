import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { evaluateRisk, type RiskReport } from "../risk/engine.js";
import type { RiskPolicy } from "../risk/policy.js";
import type { Evidence, Evidenced } from "../evidence/evidence.js";
import { SnapshotStore, validateSolanaAddress } from "../store/snapshot-store.js";

export interface TriageEvidenceReference {
  endpoint: string;
  fetchedAt: string;
  params: Record<string, string>;
  jsonPointer: string;
  parsedValue?: number;
}

export interface TriageFigure {
  label: string;
  value: number;
  endpoint: string;
  fetchedAt: string;
  evidence: TriageEvidenceReference[];
}

export interface TriageMint {
  mint: string;
  evaluatedAt: string;
  verdict: RiskReport["verdict"];
  factors: Record<"holderTrend" | "concentrationDrift" | "liquidityDecay", {
    status: "AVAILABLE" | "UNAVAILABLE";
    breached: boolean;
  }>;
  breachedFactors: string[];
  figures: TriageFigure[];
  candidateScreening: {
    status: "MATCHED" | "NOT_MATCHED" | "NOT_CACHED";
    symbol?: string;
    evidence: TriageEvidenceReference[];
  };
}

export interface TriageReport {
  generatedAt: string;
  mints: TriageMint[];
}

interface CachedCandidate {
  mintAddress: string;
  symbol: string;
  evidence: Record<string, Evidence>;
}

interface CandidateCache {
  candidates: CachedCandidate[];
}

interface TriageSources {
  riskReports: Map<string, RiskReport>;
  candidateCache: CandidateCache | null;
}

function reference(item: Evidence): TriageEvidenceReference {
  return {
    endpoint: item.endpoint,
    fetchedAt: item.fetchedAt,
    params: { ...item.paramsWithoutKey },
    jsonPointer: item.jsonPointer,
  };
}

function evidenceForValue(
  metric: Evidenced<number> | null,
  riskReport: RiskReport,
): TriageEvidenceReference[] {
  if (!metric) return [];
  return metric.evidence
    .filter((item) => riskReport.evidence.some((source) =>
      source.endpoint === item.endpoint &&
      source.fetchedAt === item.fetchedAt &&
      source.jsonPointer === item.jsonPointer &&
      JSON.stringify(source.paramsWithoutKey) === JSON.stringify(item.paramsWithoutKey) &&
      JSON.stringify(source.rawValue) === JSON.stringify(item.rawValue)
    ))
    .map((item) => ({ ...reference(item), parsedValue: metric.value }));
}

function addFigure(
  figures: TriageFigure[],
  label: string,
  metric: Evidenced<number> | null,
  riskReport: RiskReport,
): void {
  if (!metric || !Number.isFinite(metric.value)) return;
  const sources = evidenceForValue(metric, riskReport);
  if (sources.length === 0) {
    throw new Error(`Triage cannot ground ${label} for ${riskReport.tokenAddress}`);
  }
  const latest = [...sources].sort((left, right) =>
    Date.parse(right.fetchedAt) - Date.parse(left.fetchedAt)
  )[0]!;
  figures.push({
    label,
    value: metric.value,
    endpoint: latest.endpoint,
    fetchedAt: latest.fetchedAt,
    evidence: sources,
  });
}

function nonNullNumberMetric(
  metric: Evidenced<number | null>,
): Evidenced<number> | null {
  return metric.value === null ? null : { value: metric.value, evidence: metric.evidence };
}

function buildFigures(report: RiskReport): TriageFigure[] {
  const figures: TriageFigure[] = [];
  if (report.holderTrend.breached) {
    if (
      report.holderTrend.change24hPct &&
      report.holderTrend.change24hPct.value <= report.holderTrend.threshold24hPct.value
    ) {
      addFigure(figures, "Holder change over 24h (%)", report.holderTrend.change24hPct, report);
      addFigure(figures, "Holder decline threshold over 24h (%)", report.holderTrend.threshold24hPct, report);
    }
    if (
      report.holderTrend.change72hPct &&
      report.holderTrend.change72hPct.value <= report.holderTrend.threshold72hPct.value
    ) {
      addFigure(figures, "Holder change over 72h (%)", report.holderTrend.change72hPct, report);
      addFigure(figures, "Holder decline threshold over 72h (%)", report.holderTrend.threshold72hPct, report);
    }
  }
  if (report.concentrationDrift.breached) {
    addFigure(
      figures,
      "Top-10 concentration change (percentage points)",
      report.concentrationDrift.changeTop10PctPoints,
      report,
    );
    addFigure(
      figures,
      "Top-10 concentration increase threshold (percentage points)",
      report.concentrationDrift.thresholdPctPoints,
      report,
    );
    if (report.concentrationDrift.reason === "cohort turnover during liquidity decay") {
      addFigure(
        figures,
        "Departed top-10 wallet count",
        nonNullNumberMetric(report.cohortTurnover.departedWalletCount),
        report,
      );
      addFigure(
        figures,
        "Net supply share leaving top 10 (percentage points)",
        nonNullNumberMetric(report.cohortTurnover.netShareLeavingTop10PctPoints),
        report,
      );
      addFigure(
        figures,
        "Minimum departed-wallet threshold",
        report.cohortTurnover.turnoverMinWallets,
        report,
      );
      addFigure(
        figures,
        "Minimum net share leaving threshold (percentage points)",
        report.cohortTurnover.turnoverMinNetSharePp,
        report,
      );
    }
  }
  if (report.liquidityDecay.breached) {
    addFigure(
      figures,
      "Pinned-pool reserve change (%)",
      report.liquidityDecay.changeReservePct,
      report,
    );
    addFigure(
      figures,
      "Pinned-pool reserve decay threshold (%)",
      report.liquidityDecay.thresholdPct,
      report,
    );
  }
  return figures;
}

function candidateEvidence(candidate: CachedCandidate): TriageEvidenceReference[] {
  return Object.values(candidate.evidence).map(reference);
}

function buildMintSection(
  report: RiskReport,
  candidateCache: CandidateCache | null,
): TriageMint {
  const candidate = candidateCache?.candidates.find((item) =>
    item.mintAddress === report.tokenAddress
  );
  const candidateScreening: TriageMint["candidateScreening"] = !candidateCache
    ? { status: "NOT_CACHED", evidence: [] }
    : candidate
      ? {
        status: "MATCHED",
        symbol: candidate.symbol,
        evidence: candidateEvidence(candidate),
      }
      : { status: "NOT_MATCHED", evidence: [] };
  return {
    mint: report.tokenAddress,
    evaluatedAt: report.evaluatedAt,
    verdict: report.verdict,
    factors: {
      holderTrend: {
        status: report.holderTrend.status,
        breached: report.holderTrend.breached,
      },
      concentrationDrift: {
        status: report.concentrationDrift.status,
        breached: report.concentrationDrift.breached,
      },
      liquidityDecay: {
        status: report.liquidityDecay.status,
        breached: report.liquidityDecay.breached,
      },
    },
    breachedFactors: [
      ...(report.holderTrend.breached ? ["Holder trend"] : []),
      ...(report.concentrationDrift.breached ? ["Concentration drift"] : []),
      ...(report.liquidityDecay.breached ? ["Pinned-pool liquidity"] : []),
    ],
    figures: buildFigures(report),
    candidateScreening,
  };
}

function parseCandidateCache(value: unknown): CandidateCache {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Cached candidate screening has an invalid shape");
  }
  const cache = value as Record<string, unknown>;
  if (!Array.isArray(cache.candidates)) {
    throw new Error("Cached candidate screening has an invalid shape");
  }
  const candidates = cache.candidates.map((item): CachedCandidate => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error("Cached candidate screening contains an invalid candidate");
    }
    const candidate = item as Record<string, unknown>;
    if (
      typeof candidate.mintAddress !== "string" ||
      typeof candidate.symbol !== "string" ||
      typeof candidate.evidence !== "object" || candidate.evidence === null ||
      Array.isArray(candidate.evidence)
    ) {
      throw new Error("Cached candidate screening contains an invalid candidate");
    }
    validateSolanaAddress(candidate.mintAddress);
    const evidence = candidate.evidence as Record<string, unknown>;
    const parsedEvidence: Record<string, Evidence> = {};
    for (const [name, entry] of Object.entries(evidence)) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw new Error(`Cached candidate evidence ${name} is invalid`);
      }
      const evidenceEntry = entry as Record<string, unknown>;
      const params = evidenceEntry.paramsWithoutKey;
      if (
        typeof evidenceEntry.endpoint !== "string" ||
        typeof evidenceEntry.fetchedAt !== "string" ||
        !Number.isFinite(Date.parse(evidenceEntry.fetchedAt)) ||
        typeof evidenceEntry.jsonPointer !== "string" ||
        typeof params !== "object" || params === null ||
        Array.isArray(params) ||
        !Object.hasOwn(evidenceEntry, "rawValue") ||
        Object.values(params).some((item) => typeof item !== "string")
      ) {
        throw new Error(`Cached candidate evidence ${name} is invalid`);
      }
      parsedEvidence[name] = {
        endpoint: evidenceEntry.endpoint,
        fetchedAt: evidenceEntry.fetchedAt,
        jsonPointer: evidenceEntry.jsonPointer,
        paramsWithoutKey: Object.fromEntries(Object.entries(params)),
        rawValue: evidenceEntry.rawValue,
      };
    }
    return {
      mintAddress: candidate.mintAddress,
      symbol: candidate.symbol,
      evidence: parsedEvidence,
    };
  });
  return { candidates };
}

export async function readCandidateCache(path: string): Promise<CandidateCache | null> {
  try {
    return parseCandidateCache(JSON.parse(await readFile(path, "utf8")) as unknown);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function generateTriageReport(options: {
  watchlistPath: string;
  snapshotRoot: string;
  policy: RiskPolicy;
  candidateCachePath: string;
  generatedAt?: string;
}): Promise<{ report: TriageReport; sources: TriageSources }> {
  const watchlist = [...new Set((await readFile(options.watchlistPath, "utf8"))
    .split(/\r?\n/)
    .map((mint) => mint.trim())
    .filter(Boolean))];
  if (watchlist.length === 0) throw new Error("Watchlist contains no mints");
  watchlist.forEach(validateSolanaAddress);
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(generatedAt))) throw new Error("Triage generation time is invalid");
  const snapshotStore = new SnapshotStore(options.snapshotRoot);
  const reports = new Map<string, RiskReport>();
  const candidateCache = await readCandidateCache(options.candidateCachePath);
  for (const mint of watchlist) {
    const [holderSnapshots, concentrationSnapshots, liquiditySnapshots] = await Promise.all([
      snapshotStore.readHolderHistory(mint),
      snapshotStore.readConcentration(mint),
      snapshotStore.readLiquidity(mint),
    ]);
    const riskReport = evaluateRisk({
      tokenAddress: mint,
      holderSnapshots,
      concentrationSnapshots,
      liquiditySnapshots,
    }, options.policy, generatedAt);
    reports.set(mint, riskReport);
  }
  const report: TriageReport = {
    generatedAt,
    mints: [...reports.values()].map((item) => buildMintSection(item, candidateCache)),
  };
  validateTriageReport(report, { riskReports: reports, candidateCache });
  return { report, sources: { riskReports: reports, candidateCache } };
}

export function validateTriageReport(
  value: unknown,
  sources: TriageSources,
): asserts value is TriageReport {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Triage report has an invalid shape");
  }
  const candidateReport = value as Record<string, unknown>;
  if (
    typeof candidateReport.generatedAt !== "string" ||
    !Array.isArray(candidateReport.mints)
  ) {
    throw new Error("Triage report has an invalid shape");
  }
  const report = value as TriageReport;
  if (!Number.isFinite(Date.parse(report.generatedAt))) {
    throw new Error("Triage report has an invalid generation time");
  }
  const expectedMints = [...sources.riskReports.keys()];
  if (report.mints.length !== expectedMints.length) {
    throw new Error("Triage report mint list does not match the source watchlist");
  }
  for (let index = 0; index < report.mints.length; index += 1) {
    const actual = report.mints[index]!;
    const mint = expectedMints[index]!;
    const riskReport = sources.riskReports.get(mint)!;
    if (actual.mint !== mint) throw new Error("Triage report mint order does not match the watchlist");
    const expected = buildMintSection(riskReport, sources.candidateCache);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`Triage report contains ungrounded data for ${mint}`);
    }
    for (const figure of actual.figures) {
      if (!Number.isFinite(figure.value) ||
          !figure.evidence.some((item) =>
            item.endpoint === figure.endpoint && item.fetchedAt === figure.fetchedAt
          )) {
        throw new Error(`Triage figure ${figure.label} has no matching evidence`);
      }
    }
    for (const endpoint of [
      ...actual.figures.map((figure) => figure.endpoint),
      ...actual.figures.flatMap((figure) => figure.evidence.map((item) => item.endpoint)),
      ...actual.candidateScreening.evidence.map((item) => item.endpoint),
    ]) {
      const riskEndpoint = riskReport.evidence.some((item) => item.endpoint === endpoint);
      const candidateEndpoint = sources.candidateCache?.candidates
        .find((candidate) => candidate.mintAddress === mint)
        ?.evidence && Object.values(
          sources.candidateCache.candidates.find((candidate) => candidate.mintAddress === mint)!.evidence,
        ).some((item) => item.endpoint === endpoint);
      if (!riskEndpoint && !candidateEndpoint) {
        throw new Error(`Triage report contains an endpoint absent from evidence for ${mint}`);
      }
    }
  }
}

function displayNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)));
}

export function renderTriageMarkdown(report: TriageReport): string {
  const sections = report.mints.map((mint) => {
    const factors = ["Holder trend", "Concentration drift", "Pinned-pool liquidity"]
      .map((name) => {
        const key = name === "Holder trend"
          ? "holderTrend"
          : name === "Concentration drift" ? "concentrationDrift" : "liquidityDecay";
        const factor = mint.factors[key];
        return `- ${name}: ${factor.breached ? "BREACHED" : "not breached"} (${factor.status}).`;
      });
    const figures = mint.figures.length
      ? mint.figures.map((figure) =>
        `- ${figure.label}: ${displayNumber(figure.value)} — ${figure.endpoint} @ ${figure.fetchedAt}`
      )
      : ["- No breached-factor figures."];
    const candidate = mint.candidateScreening.status === "MATCHED"
      ? `Cached megafilter screening: matched${mint.candidateScreening.symbol ? ` (${mint.candidateScreening.symbol})` : ""}.`
      : mint.candidateScreening.status === "NOT_CACHED"
        ? "Cached megafilter screening: unavailable."
        : "Cached megafilter screening: no match.";
    return `## ${mint.mint}\n\n- Verdict: **${mint.verdict}**.\n- Evaluated: ${mint.evaluatedAt}.\n- Breached factors: ${mint.breachedFactors.join(", ") || "none"}.\n${factors.join("\n")}\n\nFigures (value, endpoint, fetch time):\n${figures.join("\n")}\n\n${candidate}`;
  });
  return `# Grounded triage report\n\nGenerated: ${report.generatedAt}\n\n${sections.join("\n\n")}\n`;
}

export function validateTriageMarkdown(
  markdown: string,
  report: TriageReport,
  sources: TriageSources,
): void {
  validateTriageReport(report, sources);
  if (markdown !== renderTriageMarkdown(report)) {
    throw new Error("Triage markdown differs from the validated fixed template");
  }
}

export async function writeTriageReport(
  report: TriageReport,
  sources: TriageSources,
  markdownPath = resolve(process.cwd(), "docs", "triage-report.md"),
  jsonPath = resolve(process.cwd(), "docs", "triage-report.json"),
): Promise<void> {
  const markdown = renderTriageMarkdown(report);
  validateTriageMarkdown(markdown, report, sources);
  await Promise.all([
    mkdir(dirname(markdownPath), { recursive: true }),
    mkdir(dirname(jsonPath), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(markdownPath, markdown, "utf8"),
    writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8"),
  ]);
}
