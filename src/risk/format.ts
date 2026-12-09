import type { Evidence, Evidenced } from "../evidence/evidence.js";
import type { RiskReport, RiskPoint } from "./engine.js";

function display(value: unknown, limit = 80): string {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "undefined";
  return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

function evidenceRefs(items: Evidence[]): string {
  const unique = new Map<string, Evidence>();
  for (const item of items) {
    const key = JSON.stringify([
      item.jsonPointer,
      item.endpoint,
      Object.entries(item.paramsWithoutKey).sort(([left], [right]) => left.localeCompare(right)),
      item.rawValue,
    ]);
    if (!unique.has(key)) unique.set(key, item);
  }
  return [...unique.values()]
    .map((item) =>
      `${item.endpoint}${JSON.stringify(item.paramsWithoutKey)}@${item.fetchedAt}` +
        ` ${item.jsonPointer || "/"}=${display(item.rawValue, 48)}`,
    )
    .join(" ; ");
}

function dataPoint(point: RiskPoint | null): string {
  if (!point) return "unavailable";
  return `${point.ts.value}=${point.value.value}`;
}

function nullableMetric<T>(metric: Evidenced<T | null> | null, unit = ""): string {
  return metric === null || metric.value === null ? "unavailable" : `${metric.value}${unit}`;
}

function factorLine(
  name: string,
  metric: string,
  first: RiskPoint | null,
  last: RiskPoint | null,
  computed: Array<[string, Evidenced<number> | null, string]>,
  threshold: Array<[string, Evidenced<number>]>,
  status: "AVAILABLE" | "UNAVAILABLE",
  unavailableReason: string | null,
): string {
  const endpoint = first?.value.evidence[0]?.endpoint ??
    last?.value.evidence[0]?.endpoint ??
    threshold[0]?.[1].evidence[0]?.endpoint ??
    "unavailable";
  const valueText = computed
    .map(([label, value, unit]) => `${label}=${nullableMetric(value, unit)}`)
    .join(", ");
  const thresholdText = threshold.map(([label, value]) => `${label}=${value.value}`).join(", ");
  return [
    `${name} | ${status}${unavailableReason ? `: ${unavailableReason}` : ""} | metric=${metric} | first=${dataPoint(first)} | last=${dataPoint(last)}`,
    `  computed=[${valueText}] | threshold=[${thresholdText}] | endpoint=${endpoint}`,
  ].join("\n");
}

export function renderCompactReport(
  report: RiskReport,
  attribution = "Data provided by CoinGecko / GeckoTerminal.",
): string {
  const lines = [
    "ExitGuard risk report",
    `Token: ${report.tokenAddress}`,
    `Verdict: ${report.verdict}`,
    `Evaluated: ${report.evaluatedAt}`,
    `Factors used: ${Object.entries(report.coverage.factors).filter(([, factor]) => factor.sufficient).map(([name]) => name).join(", ") || "none"}; unavailable: ${Object.entries(report.coverage.factors).filter(([, factor]) => !factor.sufficient).map(([name]) => name).join(", ") || "none"}.`,
    `Coverage: holder ${report.coverage.factors.holderTrend.hours.value.toFixed(1)}h / ${report.coverage.factors.holderTrend.minimumHours.value}h minimum; concentration ${report.coverage.factors.concentrationDrift.hours.value.toFixed(1)}h / ${report.coverage.factors.concentrationDrift.minimumHours.value}h minimum; liquidity ${report.coverage.factors.liquidityDecay.hours.value.toFixed(1)}h / ${report.coverage.factors.liquidityDecay.minimumHours.value}h minimum.`,
    factorLine(
      "Holder trend",
      "holder count",
      report.holderTrend.firstPoint,
      report.holderTrend.lastPoint,
      [
        ["slope/hour", report.holderTrend.slopePerHour, ""],
        ["24h change", report.holderTrend.change24hPct, "%"],
        ["72h change", report.holderTrend.change72hPct, "%"],
      ],
      [
        ["24h decline", report.holderTrend.threshold24hPct],
        ["72h decline", report.holderTrend.threshold72hPct],
      ],
      report.holderTrend.status,
      report.holderTrend.unavailableReason,
    ),
    factorLine(
      "Concentration drift",
      "top10Pct",
      report.concentrationDrift.firstPoint,
      report.concentrationDrift.lastPoint,
      [["top10 change", report.concentrationDrift.changeTop10PctPoints, " pp"]],
      [["increase", report.concentrationDrift.thresholdPctPoints]],
      report.concentrationDrift.status,
      report.concentrationDrift.unavailableReason ?? report.concentrationDrift.reason,
    ),
    `Top-10 cohort turnover | departed=${nullableMetric(report.cohortTurnover.departedWalletCount)} | entrants=${nullableMetric(report.cohortTurnover.entrantWalletCount)} | entrant supply=${nullableMetric(report.cohortTurnover.newEntrantSupplySharePct, "%")} | departed supply=${nullableMetric(report.cohortTurnover.departedSupplySharePct, "%")} | net leaving=${nullableMetric(report.cohortTurnover.netShareLeavingTop10PctPoints, " pp")} | thresholds=${report.cohortTurnover.turnoverMinWallets.value} wallets / ${report.cohortTurnover.turnoverMinNetSharePp.value} pp; ${evidenceRefs([
      ...(report.cohortTurnover.departedWalletCount?.evidence ?? []),
      ...(report.cohortTurnover.entrantWalletCount?.evidence ?? []),
      ...(report.cohortTurnover.newEntrantSupplySharePct?.evidence ?? []),
      ...(report.cohortTurnover.departedSupplySharePct?.evidence ?? []),
      ...(report.cohortTurnover.netShareLeavingTop10PctPoints?.evidence ?? []),
      ...report.cohortTurnover.comparisonStartTimestamp.evidence,
      ...report.cohortTurnover.comparisonEndTimestamp.evidence,
      ...report.cohortTurnover.turnoverMinWallets.evidence,
      ...report.cohortTurnover.turnoverMinNetSharePp.evidence,
    ]) || "no comparable top-10 evidence"}`,
    factorLine(
      "Liquidity decay",
      "pool reserveUsd",
      report.liquidityDecay.firstPoint,
      report.liquidityDecay.lastPoint,
      [["reserve change", report.liquidityDecay.changeReservePct, "%"]],
      [["decay", report.liquidityDecay.thresholdPct]],
      report.liquidityDecay.status,
      report.liquidityDecay.unavailableReason,
    ),
    attribution,
  ];
  return lines.join("\n");
}

export function renderCheckOutput(
  report: RiskReport,
  requestsUsed: Evidenced<number>,
): string {
  return [
    renderCompactReport(report),
    `Requests used: ${requestsUsed.value} | ${evidenceRefs(requestsUsed.evidence)}`,
  ].join("\n");
}
