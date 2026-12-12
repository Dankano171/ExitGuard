import { evidenceFor, evidenced, type Evidence } from "../evidence/evidence.js";
import type {
  ConcentrationSnapshot,
  HolderSnapshot,
  LiquiditySnapshot,
} from "../data/types.js";
import type { IncidentRecord } from "../incident-ledger.js";
import { evaluateRisk, type RiskReport } from "../risk/engine.js";
import type { RiskPolicy } from "../risk/policy.js";

export interface ArchivedIncidentReplayEvent {
  timestamp: string;
  verdict: RiskReport["verdict"];
  report: RiskReport;
}

export function replayArchivedIncident(
  incident: IncidentRecord,
  policy: RiskPolicy,
): ArchivedIncidentReplayEvent[] {
  const lifecycleTimestamps = [
    incident.detectedAt,
    incident.confirmedAt,
    incident.resolvedAt,
  ].filter((timestamp): timestamp is string => timestamp !== null);
  const eventTimestamps = [...new Set([
    ...incident.archivedSeries.map((observation) => observation.recordedAt),
    ...lifecycleTimestamps,
  ])].sort((left, right) => Date.parse(left) - Date.parse(right));

  return eventTimestamps.map((timestamp) => {
    const visibleObservations = incident.archivedSeries.filter(
      (observation) => Date.parse(observation.recordedAt) <= Date.parse(timestamp),
    );
    const holders: HolderSnapshot[] = [];
    const concentrations: ConcentrationSnapshot[] = [];
    const liquidities: LiquiditySnapshot[] = [];

    for (const observation of visibleObservations) {
      const source = observation.evidenceRefs.find((reference) =>
        reference.metric === observation.metric
      );
      if (!source) {
        throw new Error(
          `Archived incident observation ${observation.observationId} has no evidence reference`,
        );
      }
      const sourceEvidence: Evidence = evidenceFor({
        endpoint: source.endpoint,
        paramsWithoutKey: source.params,
        fetchedAt: source.timestamp,
      }, observation.value, `/incidents/${incident.incidentId}/${observation.observationId}`);
      const ts = evidenced(
        observation.timestamp,
        {
          endpoint: source.endpoint,
          paramsWithoutKey: source.params,
          fetchedAt: source.timestamp,
        },
        observation.timestamp,
        `/incidents/${incident.incidentId}/${observation.observationId}/timestamp`,
      );
      const value = { value: observation.value, evidence: [sourceEvidence] };

      if (observation.metric === "holderCount") {
        holders.push({ ts, holderCount: value });
      } else if (observation.metric === "top10Pct") {
        const members = observation.concentrationMembers;
        const top1Pct = members
          ?.slice()
          .sort((left, right) => left.rank - right.rank)[0]?.percentage ?? 0;
        concentrations.push({
          ts,
          top10Pct: value,
          top1Pct: evidenced(top1Pct, {
            endpoint: source.endpoint,
            paramsWithoutKey: source.params,
            fetchedAt: source.timestamp,
          }, top1Pct, `/incidents/${incident.incidentId}/${observation.observationId}/top1Pct`),
          excludedLabels: evidenced([], {
            endpoint: source.endpoint,
            paramsWithoutKey: source.params,
            fetchedAt: source.timestamp,
          }, [], `/incidents/${incident.incidentId}/${observation.observationId}/excludedLabels`),
          ...(members === undefined
            ? {}
            : {
              members: {
                value: members,
                evidence: [sourceEvidence],
              },
            }),
        });
      } else {
        const poolAddress = observation.poolAddress;
        if (!poolAddress) {
          throw new Error(
            `Archived reserve observation ${observation.observationId} has no pinned pool address`,
          );
        }
        liquidities.push({
          ts,
          poolAddress: evidenced(poolAddress, {
            endpoint: source.endpoint,
            paramsWithoutKey: source.params,
            fetchedAt: source.timestamp,
          }, poolAddress, `/incidents/${incident.incidentId}/${observation.observationId}/poolAddress`),
          reserveUsd: value,
          baseLiqUsd: evidenced(observation.baseLiqUsd ?? 0, {
            endpoint: source.endpoint,
            paramsWithoutKey: source.params,
            fetchedAt: source.timestamp,
          }, observation.baseLiqUsd ?? 0, `/incidents/${incident.incidentId}/${observation.observationId}/baseLiqUsd`),
          quoteLiqUsd: evidenced(observation.quoteLiqUsd ?? 0, {
            endpoint: source.endpoint,
            paramsWithoutKey: source.params,
            fetchedAt: source.timestamp,
          }, observation.quoteLiqUsd ?? 0, `/incidents/${incident.incidentId}/${observation.observationId}/quoteLiqUsd`),
        });
      }
    }

    const report = evaluateRisk({
      tokenAddress: incident.tokenMint,
      holderSnapshots: holders,
      concentrationSnapshots: concentrations,
      liquiditySnapshots: liquidities,
    }, policy, timestamp);
    return { timestamp, verdict: report.verdict, report };
  });
}
