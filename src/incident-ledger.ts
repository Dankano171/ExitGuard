import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import type {
  ConcentrationMember,
  ConcentrationSnapshot,
  Evidence,
  HolderSnapshot,
  LiquiditySnapshot,
} from "./data/types.js";
import type { RiskReport } from "./risk/engine.js";
import type { RiskPolicy } from "./risk/policy.js";

const evidenceRefSchema = z.object({
  observationId: z.string().min(1),
  endpoint: z.string().min(1),
  params: z.record(z.string(), z.string()),
  timestamp: z.string().datetime({ offset: true }),
  metric: z.enum(["holderCount", "top10Pct", "reserveUsd"]),
});

const archivedObservationSchema = z.object({
  observationId: z.string().min(1),
  timestamp: z.string().datetime({ offset: true }),
  recordedAt: z.string().datetime({ offset: true }),
  metric: z.enum(["holderCount", "top10Pct", "reserveUsd"]),
  value: z.number().finite(),
  poolAddress: z.string().optional(),
  baseLiqUsd: z.number().finite().optional(),
  quoteLiqUsd: z.number().finite().optional(),
  concentrationMembers: z.array(z.object({
    address: z.string().min(1),
    rank: z.number().int().positive(),
    percentage: z.number().finite().min(0).max(100),
  })).optional(),
  evidenceRefs: z.array(evidenceRefSchema),
});

const triggeringFactorSchema = z.object({
  key: z.string().min(1),
  value: z.number().finite(),
  threshold: z.number().finite(),
  phase: z.enum(["DETECTION", "CONFIRMATION"]),
});

const incidentRecordSchema = z.object({
  incidentId: z.string().regex(/^[a-f0-9]{64}$/),
  tokenMint: z.string().min(1),
  symbol: z.string().nullable(),
  status: z.enum(["DETECTED", "CONFIRMED", "RECOVERED"]),
  detectedAt: z.string().datetime({ offset: true }),
  confirmedAt: z.string().datetime({ offset: true }).nullable(),
  resolvedAt: z.string().datetime({ offset: true }).nullable(),
  peakVerdict: z.enum(["WATCH", "EXIT"]),
  triggeringFactors: z.array(triggeringFactorSchema),
  thresholdsAtDetection: z.object({
    holderDecline24hPct: z.number(),
    holderDecline72hPct: z.number(),
    concentrationIncreasePctPoints: z.number(),
    liquidityDecayPct: z.number(),
  }),
  thresholdsAtConfirmation: z.object({
    holderDecline24hPct: z.number(),
    holderDecline72hPct: z.number(),
    concentrationIncreasePctPoints: z.number(),
    liquidityDecayPct: z.number(),
  }).nullable(),
  evidenceRefs: z.array(evidenceRefSchema),
  archivedSeries: z.array(archivedObservationSchema),
});

const ledgerSchema = z.object({ incidents: z.array(incidentRecordSchema) });

export type EvidenceReference = z.infer<typeof evidenceRefSchema>;
export type ArchivedIncidentObservation = z.infer<typeof archivedObservationSchema>;
export type IncidentRecord = z.infer<typeof incidentRecordSchema>;

export interface RecordIncidentEvaluationOptions {
  tokenMint: string;
  symbol?: string | null;
  report: RiskReport;
  policy: RiskPolicy;
  holderSnapshots: HolderSnapshot[];
  concentrationSnapshots: ConcentrationSnapshot[];
  liquiditySnapshots: LiquiditySnapshot[];
}

export class IncidentLedger {
  constructor(
    private readonly filePath = resolve(process.cwd(), ".exitguard", "incidents.json"),
  ) {}

  async read(): Promise<IncidentRecord[]> {
    let content: string;
    try {
      content = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content) as unknown;
    } catch {
      throw new Error("Persisted incident ledger contains invalid JSON");
    }
    try {
      return ledgerSchema.parse(parsed).incidents;
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new Error("Persisted incident ledger has an invalid shape");
      }
      throw error;
    }
  }

  async recordEvaluation(options: RecordIncidentEvaluationOptions): Promise<IncidentRecord[]> {
    const evaluatedAt = new Date(Date.parse(options.report.evaluatedAt)).toISOString();
    const records = await this.read();
    let activeIndex = -1;
    for (let index = records.length - 1; index >= 0; index -= 1) {
      const record = records[index];
      if (record && record.tokenMint === options.tokenMint && record.status !== "RECOVERED") {
        activeIndex = index;
        break;
      }
    }
    const archiveStart = Date.parse(evaluatedAt) - Math.max(
      options.policy.comparisonWindowHours,
      options.policy.minimumHolderHistoryHours,
      options.policy.minimumPointHistoryHours,
      72,
    ) * 60 * 60 * 1000;
    const observations = collectArchivedSeries(
      options.tokenMint,
      archiveStart,
      Date.parse(evaluatedAt),
      options.holderSnapshots,
      options.concentrationSnapshots,
      options.liquiditySnapshots,
    );

    if (activeIndex < 0) {
      if (options.report.verdict === "WATCH" || options.report.verdict === "EXIT") {
        const isExit = options.report.verdict === "EXIT";
        const incident: IncidentRecord = {
          incidentId: incidentId(options.tokenMint, evaluatedAt),
          tokenMint: options.tokenMint,
          symbol: options.symbol ?? null,
          status: isExit ? "CONFIRMED" : "DETECTED",
          detectedAt: evaluatedAt,
          confirmedAt: isExit ? evaluatedAt : null,
          resolvedAt: null,
          peakVerdict: isExit ? "EXIT" : "WATCH",
          triggeringFactors: triggeringFactors(options.report, isExit ? "CONFIRMATION" : "DETECTION"),
          thresholdsAtDetection: { ...options.policy.thresholds },
          thresholdsAtConfirmation: isExit ? { ...options.policy.thresholds } : null,
          evidenceRefs: [],
          archivedSeries: [],
        };
        records.push(mergeIncidentData(incident, observations));
      }
    } else {
      const current = records[activeIndex]!;
      let updated: IncidentRecord = mergeIncidentData(current, observations);
      if (options.report.verdict === "EXIT" && current.status === "DETECTED") {
        updated = {
          ...updated,
          status: "CONFIRMED",
          confirmedAt: evaluatedAt,
          peakVerdict: "EXIT",
          thresholdsAtConfirmation: { ...options.policy.thresholds },
          triggeringFactors: [
            ...updated.triggeringFactors,
            ...triggeringFactors(options.report, "CONFIRMATION"),
          ],
        };
      } else if (options.report.verdict === "SAFE") {
        updated = {
          ...updated,
          status: "RECOVERED",
          resolvedAt: evaluatedAt,
        };
      }
      records[activeIndex] = updated;
    }

    const sortedRecords = [...records].sort((left, right) =>
      Date.parse(left.detectedAt) - Date.parse(right.detectedAt) ||
      left.tokenMint.localeCompare(right.tokenMint) ||
      left.incidentId.localeCompare(right.incidentId),
    );
    await this.write(sortedRecords);
    return sortedRecords;
  }

  private async write(incidents: IncidentRecord[]): Promise<void> {
    const validated = ledgerSchema.parse({ incidents });
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(validated, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, this.filePath);
  }
}

function incidentId(tokenMint: string, detectedAt: string): string {
  return createHash("sha256").update(`${tokenMint}\0${detectedAt}`).digest("hex");
}

function triggeringFactors(
  report: RiskReport,
  phase: "DETECTION" | "CONFIRMATION",
): IncidentRecord["triggeringFactors"] {
  const factors: IncidentRecord["triggeringFactors"] = [];
  const holder = report.holderTrend;
  if (holder.change24hPct && holder.change24hPct.value <= holder.threshold24hPct.value) {
    factors.push({
      key: "holderTrend.change24hPct",
      value: holder.change24hPct.value,
      threshold: holder.threshold24hPct.value,
      phase,
    });
  }
  if (holder.change72hPct && holder.change72hPct.value <= holder.threshold72hPct.value) {
    factors.push({
      key: "holderTrend.change72hPct",
      value: holder.change72hPct.value,
      threshold: holder.threshold72hPct.value,
      phase,
    });
  }
  const concentration = report.concentrationDrift;
  if (
    concentration.changeTop10PctPoints &&
    concentration.changeTop10PctPoints.value >= concentration.thresholdPctPoints.value
  ) {
    factors.push({
      key: "concentrationDrift.changeTop10PctPoints",
      value: concentration.changeTop10PctPoints.value,
      threshold: concentration.thresholdPctPoints.value,
      phase,
    });
  }
  const liquidity = report.liquidityDecay;
  if (liquidity.changeReservePct && liquidity.changeReservePct.value <= liquidity.thresholdPct.value) {
    factors.push({
      key: "liquidityDecay.changeReservePct",
      value: liquidity.changeReservePct.value,
      threshold: liquidity.thresholdPct.value,
      phase,
    });
  }
  return factors;
}

function collectArchivedSeries(
  tokenMint: string,
  startAt: number,
  endAt: number,
  holders: HolderSnapshot[],
  concentrations: ConcentrationSnapshot[],
  liquidities: LiquiditySnapshot[],
): ArchivedIncidentObservation[] {
  const observations: ArchivedIncidentObservation[] = [];
  const addMetric = (
    timestamp: string,
    metric: EvidenceReference["metric"],
    value: number,
    evidence: Evidence[],
    metadata: {
      poolAddress?: string;
      baseLiqUsd?: number;
      quoteLiqUsd?: number;
      concentrationMembers?: ConcentrationMember[];
    } = {},
  ) => {
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time) || time < startAt || time > endAt) return;
    const observedTimestamp = new Date(time).toISOString();
    const members = metadata.concentrationMembers?.map((member) => ({
      address: member.address,
      rank: member.rank,
      percentage: member.percentage,
    }));
    const observationId = createHash("sha256")
      .update(JSON.stringify([
        tokenMint,
        metric,
        observedTimestamp,
        value,
        metadata.poolAddress ?? null,
        metadata.baseLiqUsd ?? null,
        metadata.quoteLiqUsd ?? null,
        members ?? null,
      ]))
      .digest("hex");
    const evidenceRefs: EvidenceReference[] = [];
    for (const source of evidence) {
      evidenceRefs.push({
        observationId,
        endpoint: source.endpoint,
        params: keyFreeParams(source.paramsWithoutKey),
        timestamp: source.fetchedAt,
        metric,
      });
    }
    const recordedAt = evidence
      .map((source) => source.fetchedAt)
      .sort((left, right) => Date.parse(left) - Date.parse(right))[0] ?? observedTimestamp;
    observations.push({
      observationId,
      timestamp: observedTimestamp,
      recordedAt,
      metric,
      value,
      ...(metadata.poolAddress === undefined ? {} : { poolAddress: metadata.poolAddress }),
      ...(metadata.baseLiqUsd === undefined ? {} : { baseLiqUsd: metadata.baseLiqUsd }),
      ...(metadata.quoteLiqUsd === undefined ? {} : { quoteLiqUsd: metadata.quoteLiqUsd }),
      ...(members === undefined ? {} : { concentrationMembers: members }),
      evidenceRefs: mergeReferences([], evidenceRefs),
    });
  };

  for (const snapshot of holders) {
    addMetric(snapshot.ts.value, "holderCount", snapshot.holderCount.value, snapshot.holderCount.evidence);
  }
  for (const snapshot of concentrations) {
    addMetric(
      snapshot.ts.value,
      "top10Pct",
      snapshot.top10Pct.value,
      snapshot.members?.evidence ?? snapshot.top10Pct.evidence,
      snapshot.members ? { concentrationMembers: snapshot.members.value } : {},
    );
  }
  for (const snapshot of liquidities) {
    addMetric(
      snapshot.ts.value,
      "reserveUsd",
      snapshot.reserveUsd.value,
      snapshot.reserveUsd.evidence,
      {
        poolAddress: snapshot.poolAddress.value,
        baseLiqUsd: snapshot.baseLiqUsd.value,
        quoteLiqUsd: snapshot.quoteLiqUsd.value,
      },
    );
  }

  return observations.sort((left, right) =>
    Date.parse(left.timestamp) - Date.parse(right.timestamp) ||
    Date.parse(left.recordedAt) - Date.parse(right.recordedAt) ||
    left.metric.localeCompare(right.metric) ||
    left.observationId.localeCompare(right.observationId)
  );
}

function mergeIncidentData(
  incident: IncidentRecord,
  observations: ArchivedIncidentObservation[],
): IncidentRecord {
  const byId = new Map(incident.archivedSeries.map((point) => [point.observationId, point]));
  for (const observation of observations) {
    if (!byId.has(observation.observationId)) byId.set(observation.observationId, observation);
  }
  const archivedSeries = [...byId.values()].sort((left, right) =>
    Date.parse(left.recordedAt) - Date.parse(right.recordedAt) ||
    Date.parse(left.timestamp) - Date.parse(right.timestamp) ||
    left.metric.localeCompare(right.metric) ||
    left.observationId.localeCompare(right.observationId)
  );
  const evidenceRefs = archivedSeries.reduce<EvidenceReference[]>(
    (refs, point) => mergeReferences(refs, point.evidenceRefs),
    incident.evidenceRefs,
  );
  return { ...incident, archivedSeries, evidenceRefs };
}

function mergeReferences(
  existing: EvidenceReference[],
  incoming: EvidenceReference[],
): EvidenceReference[] {
  const byId = new Map(existing.map((reference) => [reference.observationId, reference]));
  for (const reference of incoming) byId.set(reference.observationId, reference);
  return [...byId.values()].sort((left, right) =>
    left.observationId.localeCompare(right.observationId)
  );
}

function keyFreeParams(params: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(params)
      .filter(([name]) => !/(?:api[_-]?key|secret|authorization)/i.test(name))
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    error.code === "ENOENT";
}
