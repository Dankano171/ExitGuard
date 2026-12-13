(() => {
  "use strict";

  const dataset = window.EXITGUARD_DATA;
  const summary = dataset?.liveSummary;
  let narrativeData = null;
  const liveTarget = document.querySelector("#live-cards");
  const trackedMintSearch = document.querySelector("#tracked-mint-search");
  const trackedMintSearchStatus = document.querySelector("#tracked-mint-search-status");
  const trackedMintResults = document.querySelector("#tracked-mint-results");
  const statusWatchlist = document.querySelector("#status-watchlist");
  const portfolioCounts = {
    SAFE: document.querySelector("#portfolio-safe"),
    WATCH: document.querySelector("#portfolio-watch"),
    EXIT: document.querySelector("#portfolio-exit"),
    INSUFFICIENT_DATA: document.querySelector("#portfolio-insufficient"),
  };
  const portfolio = window.EXITGUARD_PORTFOLIO;
  const selectedPortfolioMints = new Set();
  const statusAge = document.querySelector("#status-age");
  const statusRequests = document.querySelector("#status-requests");
  const statusLastPoll = document.querySelector("#status-last-poll");
  const statusBar = document.querySelector(".status-bar");
  const staleFlag = document.querySelector("#stale-flag");
  const evidenceDrawer = document.querySelector("#evidence-drawer");
  const evidenceContent = document.querySelector("#evidence-content");
  const evidenceClose = document.querySelector("#evidence-close");
  const evidenceTitle = document.querySelector("#evidence-title");
  const scenarioSelect = document.querySelector("#scenario-select");
  const slider = document.querySelector("#timeline-slider");
  const scrubberPosition = document.querySelector("#scrubber-position");
  const replayChart = document.querySelector("#replay-chart");
  const replayTarget = document.querySelector("#replay-view");
  const timelineTarget = document.querySelector("#timeline-list");
  const gateTarget = document.querySelector("#gate-list");
  const gateTraceSummary = document.querySelector("#gate-trace-summary");
  const dryRunLog = document.querySelector("#dry-run-log");
  const executorMintSelect = document.querySelector("#executor-mint-select");
  const executorMintLabel = document.querySelector("#executor-mint-label");
  const executorPreviewCopy = document.querySelector("#executor-preview-copy");
  const executorModePill = document.querySelector("#executor-mode-pill");
  const previewModeButtons = document.querySelectorAll("[data-preview-mode]");
  const viewModeButtons = document.querySelectorAll("[data-view-mode]");
  const playButton = document.querySelector("#play-button");
  const themeToggle = document.querySelector("#theme-toggle");
  const terminalSearch = document.querySelector("#terminal-search");
  const terminalSearchClear = document.querySelector("#terminal-search-clear");
  const terminalSearchableWallet = document.querySelector("#wallet-status");
  const incidentHistoryList = document.querySelector("#incident-history-list");
  const incidentHistoryNote = document.querySelector("#incident-history-note");
  const incidentHistoryCount = document.querySelector("#incident-history-count");
  const incidentReplayModeButton = document.querySelector("#incident-replay-mode");
  const incidentReplayPanel = document.querySelector("#incident-replay-panel");
  const incidentReplaySummary = document.querySelector("#incident-replay-summary");
  const incidentReplayStatus = document.querySelector("#incident-replay-status");
  const incidentReplayChart = document.querySelector("#incident-replay-chart");
  const incidentReplayMetrics = document.querySelector("#incident-replay-metrics");
  const chartTooltip = document.querySelector("#chart-tooltip");
  const executorAccordion = document.querySelector(".executor-accordion");
  const executorBackdrop = document.querySelector(".executor-backdrop");
  const executorGateCounts = document.querySelector("#executor-gate-counts");
  const incidentReplaySlider = document.querySelector("#incident-timeline-slider");
  const mainContent = document.querySelector("#main-content");
  const evidenceInspectorContent = document.querySelector("#evidence-inspector-content");
  const quickstartStatus = document.querySelector("#judge-quickstart-status");
  const quickstartCompare = document.querySelector("#judge-replay-compare");
  const evidenceSets = [];
  const evidenceSetIndices = new Map();
  const engineLogSets = [];
  let terminalSparklineId = 0;
  const verdictPriority = { EXIT: 0, WATCH: 1, SAFE: 2, INSUFFICIENT_DATA: 3 };
  let connectedAddress = null;
  let portfolioInitialized = false;
  let playbackTimer;
  let executorMode = "live-watchlist";
  let activeView = "dashboard";
  let activeReplayMode = "synthetic-replay";
  let activeReplayMetric = "holderTrend";
  let selectedIncidentId = null;
  let incidentReplayPosition = 0;
  const copiedMintTimers = new WeakMap();
  const staleAfterMs = 90 * 60 * 1000;
  const concentrationNotComparable =
    "Top-10 holders changed between samples; not comparable, not used in this verdict";

  function applyTheme(theme) {
    const selected = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = selected;
    themeToggle.innerHTML = selected === "dark"
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v2m0 14v2M3 12h2m14 0h2M5.64 5.64l1.42 1.42m9.88 9.88 1.42 1.42m0-12.72-1.42 1.42m-9.88 9.88-1.42 1.42"></path><circle cx="12" cy="12" r="4"></circle></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 15.2A8.5 8.5 0 0 1 8.8 3.5 8.5 8.5 0 1 0 20.5 15.2Z"></path></svg>';
    themeToggle.setAttribute("aria-pressed", selected === "light" ? "true" : "false");
    themeToggle.setAttribute("aria-label", selected === "dark" ? "Switch to light theme" : "Switch to dark theme");
  }

  function copyMintButton(mint) {
    return `<button type="button" class="mint-copy-button" data-copy-mint="${esc(mint)}" aria-label="Copy mint ${esc(mint)}" title="Copy mint address"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="2" width="9" height="10" rx="1.5"></rect><path d="M3 5H2v9h9v-1"></path></svg></button>`;
  }

  async function copyMint(button) {
    const mint = button.dataset.copyMint;
    if (!mint || !window.navigator.clipboard?.writeText) {
      button.dataset.copyState = "failed";
      button.title = "Clipboard access is unavailable in this context";
      button.setAttribute("aria-label", "Mint copy unavailable");
      return;
    }
    try {
      await window.navigator.clipboard.writeText(mint);
      button.dataset.copyState = "copied";
      button.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3.2 3.2L13 4.5"></path></svg><span>Copied!</span>';
      button.setAttribute("aria-label", "Copied!");
      button.title = "Copied!";
      window.clearTimeout(copiedMintTimers.get(button));
      const timer = window.setTimeout(() => {
        button.dataset.copyState = "";
        button.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="2" width="9" height="10" rx="1.5"></rect><path d="M3 5H2v9h9v-1"></path></svg>';
        button.setAttribute("aria-label", `Copy mint ${mint}`);
        button.title = "Copy mint address";
      }, 1600);
      copiedMintTimers.set(button, timer);
    } catch {
      button.dataset.copyState = "failed";
      button.title = "Mint copy failed";
      button.setAttribute("aria-label", "Mint copy failed");
    }
  }

  try {
    const savedTheme = window.localStorage.getItem("exitguard-theme");
    applyTheme(savedTheme === "light" ? "light" : "dark");
  } catch {
    applyTheme("dark");
  }

  themeToggle.addEventListener("click", () => {
    const selected = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(selected);
    try {
      window.localStorage.setItem("exitguard-theme", selected);
    } catch {
      // Theme remains usable for this page session if storage is unavailable.
    }
  });

  const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  function renderOptionalEvidenceNote(data, mint) {
    if (
      !mint || !data || !Array.isArray(data.entries) ||
      !Array.isArray(data.fallbacks) ||
      typeof data.model !== "string" ||
      typeof data.generatedAt !== "string" ||
      data.fallbacks.some((item) => item?.mint === mint)
    ) return "";

    const entry = data.entries.find((item) => item?.mint === mint);
    if (
      !entry ||
      typeof entry.text?.summary !== "string" ||
      typeof entry.text?.unknowns !== "string" ||
      typeof entry.text?.nearThresholds !== "string" ||
      !Array.isArray(entry.factsUsed) ||
      entry.factsUsed.some((id) => typeof id !== "string") ||
      entry.validation?.passed !== true ||
      !Array.isArray(entry.validation.checks) ||
      entry.validation.checks.some((check) => typeof check !== "string")
    ) return "";

    const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
    return `<details class="optional-evidence-note">
      <summary>Optional Evidence Note</summary>
      <div class="optional-evidence-note-content">
        <div class="optional-evidence-note-header">
          <span class="badge optional-evidence-badge">Optional CI Explainer • Non-Decision • Grounded in Exported Facts</span>
          <span class="optional-evidence-note-meta">${escape(data.model)} · ${escape(data.generatedAt)} · ${entry.validation.checks.length} checks passed</span>
        </div>
        <section><h4>Summary</h4><p>${escape(entry.text.summary)}</p></section>
        <section><h4>Data Gaps &amp; Unknowns</h4><p>${escape(entry.text.unknowns)}</p></section>
        <section><h4>Near Thresholds</h4><p>${escape(entry.text.nearThresholds)}</p></section>
        <p class="optional-evidence-facts">Facts used: ${escape(entry.factsUsed.join(", ") || "none")}</p>
      </div>
    </details>`;
  }

  async function loadNarrativeData(fetchImpl = (path) => window.fetch(path)) {
    try {
      const response = await fetchImpl("./data/narratives.json");
      if (!response.ok) return null;
      const data = await response.json();
      return data && typeof data === "object" &&
        Array.isArray(data.entries) && Array.isArray(data.fallbacks)
        ? data
        : null;
    } catch {
      return null;
    }
  }

  const signed = (value, unit = "%") => value === null || !Number.isFinite(value)
    ? "N/A" : `${value > 0 ? "+" : ""}${value.toFixed(1)}${unit}`;
  const verdictClass = (verdict) => verdict.toLowerCase();
  const paramsText = (params) => Object.entries(params ?? {})
    .map(([name, value]) => `${name}=${value}`).join(", ") || "none";
  const incidentRecords = () => Array.isArray(summary?.incidentLedger?.incidents)
    ? summary.incidentLedger.incidents
    : [];
  const archivedIncidents = () => incidentRecords().filter((incident) =>
    Array.isArray(incident.archivedSeries) && incident.archivedSeries.length > 0
  );
  const formatIncidentTime = (timestamp) => timestamp && Number.isFinite(Date.parse(timestamp))
    ? new Date(timestamp).toLocaleString()
    : "Not recorded";
  const incidentStatusClass = (status) => status === "RECOVERED"
    ? "safe"
    : status === "CONFIRMED" ? "exit" : "watch";
  const evidenceValue = (item) => item.parsedValue === null || item.parsedValue === undefined
    ? "N/A" : String(item.parsedValue);
  const sortTokens = (tokens) => [...tokens].sort((left, right) =>
    (verdictPriority[left.verdict] ?? 4) - (verdictPriority[right.verdict] ?? 4));
  const relativeAge = (timestamp) => {
    if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return "Unavailable";
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 60_000));
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  };

  function uniqueEvidence(items) {
    const seen = new Set();
    return (items ?? []).filter((item) => {
      const params = Object.entries(item.params ?? {}).sort(([left], [right]) =>
        left.localeCompare(right));
      const key = JSON.stringify([
        item.metric ?? "Derived value",
        item.endpoint,
        params,
        item.parsedValue,
      ]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function evidenceButton(items, label = "Evidence") {
    const evidence = uniqueEvidence(items);
    const key = JSON.stringify(evidence);
    let index = evidenceSetIndices.get(key);
    if (index === undefined) {
      index = evidenceSets.push(evidence) - 1;
      evidenceSetIndices.set(key, index);
    }
    return `<button class="evidence-button" type="button" data-evidence-index="${index}">${esc(label)}</button>`;
  }

  function renderEvidence(items) {
    if (!items.length) return '<p class="empty-state">No evidence references are available for this value.</p>';
    return `<p class="source-note">This static export includes CoinGecko endpoint, key-free parameters, fetch time, and parsed values. The raw response body is not included in the exported evidence.</p>${items.map((item) => `<article class="evidence-item">
      <h3>${esc(item.metric ?? "Derived value")}: ${esc(evidenceValue(item))}</h3>
      <dl>
        <dt>Endpoint</dt><dd>${esc(item.endpoint)}</dd>
        <dt>Parameters</dt><dd>${esc(paramsText(item.params))}</dd>
        <dt>Fetched</dt><dd>${esc(item.timestamp)}</dd>
        <dt>Parsed value</dt><dd>${esc(evidenceValue(item))}</dd>
        <dt>Derivation</dt><dd class="derivation">${esc(item.derivation ?? "Parsed or computed value used by the risk report.")}</dd>
      </dl>
    </article>`).join("")}`;
  }

  function openEvidence(index) {
    evidenceTitle.textContent = "Data trail & formulas";
    evidenceContent.innerHTML = renderEvidence(evidenceSets[index] ?? []);
    setActiveNavigation(activeView);
    evidenceDrawer.showModal();
  }

  function openSelectedEvidence() {
    const token = selectedToken();
    setActiveView("evidence");
    renderEvidenceInspector();
    evidenceTitle.textContent = token
      ? `CoinGecko Trace · ${token.tokenAddress.slice(0, 5)}…${token.tokenAddress.slice(-5)}`
      : "CoinGecko Trace · No selected mint";
    if (!token) {
      evidenceContent.innerHTML = '<p class="empty-state">No selected mint evidence is available in this export.</p>';
      setActiveNavigation(activeView);
      evidenceDrawer.showModal();
      return;
    }
    const coverage = token.coverageHours ?? {};
    const coverageHtml = `<section class="evidence-coverage"><h3>Stored comparable-history coverage</h3><dl>
      <dt>Holder history</dt><dd>${Number.isFinite(coverage.holderTrend) ? `${esc(coverage.holderTrend)} hours` : "Unavailable"}</dd>
      <dt>Holder distribution</dt><dd>${Number.isFinite(coverage.concentrationDrift) ? `${esc(coverage.concentrationDrift)} hours` : "Unavailable"}</dd>
      <dt>Pool reserves</dt><dd>${Number.isFinite(coverage.liquidityDecay) ? `${esc(coverage.liquidityDecay)} hours` : "Unavailable"}</dd>
    </dl><p>Endpoint, key-free parameters, fetch timestamp, and parsed source values are shown on each evidence record.</p></section>`;
    const sourceSamples = [
      ...(token.series?.holders ?? []),
      ...(token.series?.liquidity ?? []),
      ...(token.series?.top10Share ?? []),
    ].map((point) => point.evidence).filter(Boolean);
    const evidence = uniqueEvidence([
      ...Object.values(token.factors).flatMap((factor) => factor.evidence ?? []),
      ...sourceSamples,
    ]);
    evidenceTitle.textContent = `CoinGecko Trace · ${token.tokenAddress.slice(0, 5)}…${token.tokenAddress.slice(-5)}`;
    evidenceContent.innerHTML = `${coverageHtml}${renderEvidence(evidence)}`;
    setActiveNavigation(activeView);
    evidenceDrawer.showModal();
  }

  function renderEvidenceInspector() {
    const token = selectedToken();
    if (!token) {
      evidenceInspectorContent.innerHTML = '<p class="empty-state">No selected mint evidence is available in this export.</p>';
      return;
    }
    const references = [
      ...token.factors.holderTrend.evidence,
      ...(token.factorSeriesStats?.holderTrend?.evidence ?? []),
      ...token.factors.concentrationDrift.evidence,
      ...(token.factorSeriesStats?.concentrationDrift?.evidence ?? []),
      ...token.factors.liquidityDecay.evidence,
      ...(token.factorSeriesStats?.liquidityDecay?.evidence ?? []),
      ...(token.series.holders ?? []).flatMap((point) => point.evidence ?? []),
      ...(token.series.top10Share ?? []).flatMap((point) => point.evidence ?? []),
      ...(token.series.liquidity ?? []).flatMap((point) => point.evidence ?? []),
    ];
    const evidence = uniqueEvidence(references);
    evidenceInspectorContent.innerHTML = `<p class="evidence-selected-mint"><strong>Selected mint</strong> · <code>${esc(token.tokenAddress)}</code> · ${esc(token.symbol || "symbol unavailable")}</p>
      <p class="source-note">${evidence.length} exported provenance records · ${token.series.holders?.length ?? 0} holder samples · ${token.series.top10Share?.length ?? 0} concentration samples · ${token.series.liquidity?.length ?? 0} reserve samples</p>
      ${renderEvidence(evidence)}`;
  }

  function openSyntheticPayload(scenario, event) {
    const payload = {
      label: "SYNTHETIC",
      scenario: scenario.id,
      timestamp: event.timestamp,
      verdict: event.verdict,
      factors: Object.fromEntries(Object.entries(event.factors).map(([name, factor]) => [
        name,
        {
          status: factor.status,
          metric: name === "holderTrend"
            ? { change24hPct: factor.change24hPct, change72hPct: factor.change72hPct }
            : name === "concentrationDrift"
              ? { changeTop10PctPoints: factor.changeTop10PctPoints }
              : { changeReservePct: factor.changeReservePct },
          thresholds: factor.thresholds ?? {
            [name === "concentrationDrift" ? "changeTop10PctPoints" : "changeReservePct"]:
              name === "concentrationDrift" ? factor.thresholdPctPoints : factor.thresholdPct,
          },
          breached: factor.breached,
          evidence: factor.evidence,
        },
      ])),
    };
    evidenceTitle.textContent = "Data trail & formulas";
    evidenceContent.innerHTML = `<span class="badge synthetic">SYNTHETIC</span><pre class="payload-output">${esc(JSON.stringify(payload, null, 2))}</pre>`;
    setActiveNavigation(activeView);
    evidenceDrawer.showModal();
  }

  function sparkline(points, threshold, label, breached = false) {
    if (!points?.length) return `<div class="sparkline-empty" role="img" aria-label="${esc(label)} history unavailable">No series data</div>`;
    const width = 300;
    const height = 72;
    const padding = 5;
    const values = points.map((point) => point.value);
    if (Number.isFinite(threshold)) values.push(threshold);
    const minValue = Math.min(...values);
    const maxValue = Math.max(...values);
    const spread = maxValue - minValue || Math.max(Math.abs(maxValue) * .04, 1);
    const low = minValue - spread * .08;
    const high = maxValue + spread * .08;
    const x = (index) => points.length === 1
      ? width / 2
      : padding + index * (width - 2 * padding) / (points.length - 1);
    const y = (value) => height - padding - (value - low) * (height - 2 * padding) / (high - low);
    const gradientId = `spark-${Array.from(label).reduce((sum, char) => sum + char.charCodeAt(0), 0)}`;
    const fillPath = points.length
      ? `M${x(0).toFixed(1)},${(height - padding).toFixed(1)} ` +
        points.map((point, index) => `L${x(index).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ") +
        ` L${x(points.length - 1).toFixed(1)},${(height - padding).toFixed(1)} Z`
      : "";
    const segments = points.slice(1).map((point, index) => {
      const previous = points[index];
      const previousX = x(index);
      const currentX = x(index + 1);
      const segmentBreached = breached &&
        previous.value <= threshold &&
        point.value <= threshold;
      return `<path class="series-line${segmentBreached ? " breach-segment" : ""}" d="M${previousX.toFixed(1)},${y(previous.value).toFixed(1)} L${currentX.toFixed(1)},${y(point.value).toFixed(1)}"></path>`;
    }).join("");
    const singlePoint = points.length === 1
      ? `<circle class="series-line${breached ? " breach-segment" : ""}" cx="${x(0).toFixed(1)}" cy="${y(points[0].value).toFixed(1)}" r="3"></circle>`
      : "";
    const hoverPoints = points.map((point, index) => {
      const previous = points[index - 1];
      const delta = previous ? point.value - previous.value : null;
      const detail = `${point.timestamp} · ${point.value} · delta ${delta === null ? "N/A" : `${delta > 0 ? "+" : ""}${delta}`}`;
      return `<circle class="sparkline-hit-target" cx="${x(index).toFixed(1)}" cy="${y(point.value).toFixed(1)}" r="7" tabindex="0" data-chart-tooltip="${esc(detail)}"></circle>`;
    }).join("");
    const thresholdLine = Number.isFinite(threshold)
      ? `<line class="threshold-line" x1="0" x2="${width}" y1="${y(threshold).toFixed(1)}" y2="${y(threshold).toFixed(1)}"><title>Risk threshold</title></line>`
      : "";
    const thresholdZone = Number.isFinite(threshold)
      ? `<rect class="threshold-zone" x="0" y="${y(threshold).toFixed(1)}" width="${width}" height="${Math.max(0, height - padding - y(threshold)).toFixed(1)}"></rect>`
      : "";
    const last = points.at(-1);
    return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)} history sparkline">
      <defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${breached ? "var(--danger)" : "var(--safe)"}" stop-opacity=".30"></stop><stop offset="100%" stop-color="${breached ? "var(--danger)" : "var(--safe)"}" stop-opacity="0"></stop></linearGradient></defs>
      <line class="grid-line" x1="0" x2="${width}" y1="${height - padding}" y2="${height - padding}"></line>
      <path class="sparkline-fill" d="${fillPath}" fill="url(#${gradientId})"></path>${thresholdZone}${thresholdLine}${segments}${singlePoint}${hoverPoints}
      ${last ? `<circle class="sparkline-last-point${breached ? " breached" : ""}" cx="${x(points.length - 1).toFixed(1)}" cy="${y(last.value).toFixed(1)}" r="3.5"></circle>` : ""}
    </svg>`;
  }

  function metricPanel({ title, value, status, evidence, chart, caption, subline, extraClass = "", breachTag = false, sampleCount }) {
    const unavailable = status === "UNAVAILABLE";
    return `<section class="metric-panel ${extraClass}">
      <div class="metric-heading"><h3>${esc(title)}</h3><span class="${breachTag ? "breach-value " : ""}factor-value${unavailable ? " unavailable" : ""}">${esc(unavailable ? "not comparable" : value)}${breachTag ? `<span class="breach-tag">BREACH · ${esc(sampleCount ?? 0)} samples</span>` : ""}</span></div>
      ${chart ?? ""}
      ${caption ? `<p class="series-caption">${esc(caption)}</p>` : ""}
      ${subline ? `<p class="metric-subline">${esc(subline)}</p>` : ""}
      <div class="metric-tools">${evidenceButton(evidence, "Evidence trace")}</div>
    </section>`;
  }

  function donut(token) {
    const factor = token.factors.concentrationDrift;
    const points = token.series.top10Share ?? [];
    const available = factor.status === "AVAILABLE" && points.length > 0;
    const share = available ? points.at(-1).value : null;
    const radius = 27;
    const circumference = 2 * Math.PI * radius;
    const dash = share === null ? 0 : Math.max(0, Math.min(100, share)) / 100 * circumference;
    const classes = ["concentration-donut", !available ? "unavailable" : "", factor.breached && available ? "breached" : ""].filter(Boolean).join(" ");
    const title = available ? `Comparable top-10 share ${share.toFixed(1)} percent` : "Top-10 share unavailable";
    if (!available) {
      const remaining = Math.max(0,
        token.coverage.factors.concentrationDrift.minimumHours -
        token.coverage.factors.concentrationDrift.hours,
      );
      return `<div class="concentration-unavailable">
        <span class="radar-sweep" aria-hidden="true"></span>
        <span>${noRemainingHours(remaining) ? concentrationNotComparable : `Waiting for comparable history (${remaining.toFixed(1)}h remaining)`}</span>
      </div>`;
    }
    return `<div class="donut-wrap">
      <svg class="${classes}" viewBox="0 0 72 72" role="img" aria-label="${esc(title)}" data-chart-tooltip="${esc(`Top-10 share ${share.toFixed(2)}% · ${points.at(-1).timestamp} · delta from first ${signed(share - points[0].value, " pp")}`)}">
        <circle class="donut-track" cx="36" cy="36" r="${radius}"></circle>
        <circle class="donut-value" cx="36" cy="36" r="${radius}" stroke-dasharray="${dash.toFixed(2)} ${circumference.toFixed(2)}"></circle>
        <text class="donut-label" x="36" y="37">${available ? `${share.toFixed(0)}%` : "N/A"}</text>
      </svg>
      <div><span class="${factor.breached && available ? "breach-value " : ""}factor-value${available ? "" : " unavailable"}">${available ? `${share.toFixed(1)}% top-10 share` : "not comparable"}${factor.breached && available ? `<span class="breach-tag">BREACH · ${esc(concentrationSampleCount(token))} samples</span>` : ""}</span>
      ${available ? `<p class="metric-subline">Drift: ${esc(signed(factor.changeTop10PctPoints, " pp"))} · breach at +${factor.thresholdPctPoints.toFixed(1)} pp</p>` : ""}</div>
    </div>`;
  }

  function missingLine(token) {
    if (token.verdict !== "INSUFFICIENT_DATA") return "";
    const factors = [
      ["Holders", token.coverage.factors.holderTrend],
      ["Concentration", token.coverage.factors.concentrationDrift],
      ["Liquidity", token.coverage.factors.liquidityDecay],
    ].filter(([, factor]) => factor.status === "UNAVAILABLE");
    const missing = factors.map(([name, factor]) => {
      const remaining = Math.max(0, factor.minimumHours - factor.hours);
      if (name === "Concentration" && noRemainingHours(remaining)) return concentrationNotComparable;
      const reason = factor.unavailableReason ?? "required comparable data is unavailable";
      const remainingText = remaining > 0
        ? `${remaining.toFixed(1)}h of history still needed`
        : "0.0h of coverage remaining; comparability is still required";
      return `${name}: ${reason} (${remainingText})`;
    });
    return `<p class="missing-line"><strong>Missing:</strong> ${esc(missing.join(" · "))}</p>`;
  }

  function formatGapMinutes(minutes) {
    if (!Number.isFinite(minutes) || minutes <= 0) return "0 min";
    if (minutes < 60) return `${Math.round(minutes)} min`;
    if (minutes < 1440) {
      const hours = minutes / 60;
      return `${Number.isInteger(hours) ? hours.toFixed(0) : hours.toFixed(1)}h`;
    }
    const days = minutes / 1440;
    return `${Number.isInteger(days) ? days.toFixed(0) : days.toFixed(1)}d`;
  }

  function sampleCaption(stats) {
    if (!stats) return "sample stats unavailable";
    return `${stats.sampleCount} samples, max gap ${formatGapMinutes(stats.largestGapMinutes)}`;
  }

  function noRemainingHours(hours) {
    return Number(hours.toFixed(1)) === 0;
  }

  function concentrationSampleCount(token) {
    return token.factorSeriesStats?.concentrationDrift?.sampleCount ?? 0;
  }

  function cardSummary(token) {
    const availableBreaches = [
      token.factors.holderTrend,
      token.factors.concentrationDrift,
      token.factors.liquidityDecay,
    ].filter((factor) => factor.status === "AVAILABLE" && factor.breached).length;
    const unavailableCount = [
      token.coverage.factors.holderTrend,
      token.coverage.factors.concentrationDrift,
      token.coverage.factors.liquidityDecay,
    ].filter((factor) => factor.status === "UNAVAILABLE").length;
    const missing = unavailableCount > 0
      ? [
        ["concentration", token.coverage.factors.concentrationDrift],
        ["pinned-pool liquidity", token.coverage.factors.liquidityDecay],
        ["holder", token.coverage.factors.holderTrend],
      ].filter(([, factor]) => factor.status === "UNAVAILABLE")
        .map(([name, factor]) => {
          const remaining = Math.max(0, factor.minimumHours - factor.hours);
          return name === "concentration" && noRemainingHours(remaining)
            ? concentrationNotComparable
            : `${Number(remaining.toFixed(1))}h more ${name} history`;
        })
        .join(" and ")
      : "";
    const coverageCopy = missing ? ` Missing: ${missing}.` : "";
    return `${availableBreaches} of 3 factors past threshold. Engine verdict: ${token.verdict}.${coverageCopy}`;
  }

  function engineLogLines(timestamp, factors, verdict, stats = {}, synthetic = false) {
    const prefix = `${timestamp}${synthetic ? " · SYNTHETIC" : ""}`;
    const lines = [];
    const holder = factors.holderTrend;
    const concentration = factors.concentrationDrift;
    const liquidity = factors.liquidityDecay;
    lines.push(holder.status === "AVAILABLE"
      ? `${prefix} · Holders 72h: ${signed(holder.change72hPct)} (exit signal ${signed(holder.thresholds.change72hPct)}): ${holder.breached ? "breached" : "not breached"}`
      : `${prefix} · Holders 72h: not comparable`);
    const poolSamples = stats.liquidityDecay?.sampleCount;
    lines.push(liquidity.status === "AVAILABLE"
      ? `${prefix} · Pool reserve: ${signed(liquidity.changeReservePct)}${Number.isSafeInteger(poolSamples) ? ` over ${poolSamples} samples` : ""}: ${liquidity.breached ? "breached" : "not breached"}`
      : `${prefix} · Pool reserve: not comparable`);
    lines.push(concentration.status === "AVAILABLE"
      ? `${prefix} · Concentration: ${signed(concentration.changeTop10PctPoints, " pp")} (exit signal +${concentration.thresholdPctPoints.toFixed(1)} pp): ${concentration.breached ? "breached" : "not breached"}`
      : `${prefix} · Concentration: not comparable`);
    const availableBreaches = [holder, concentration, liquidity]
      .filter((factor) => factor.status === "AVAILABLE" && factor.breached).length;
    lines.push(`${prefix} · Verdict ${verdict}: ${availableBreaches} of 3 factors`);
    return lines;
  }

  function engineLog(timestamp, factors, verdict, stats, synthetic = false) {
    const label = synthetic ? "SYNTHETIC ENGINE LOG" : "ENGINE LOG";
    const index = engineLogSets.push({
      label,
      lines: engineLogLines(timestamp, factors, verdict, stats, synthetic),
    }) - 1;
    return `<button class="engine-log-link" type="button" data-engine-log="${index}" aria-label="${label}">View Engine Log ↗</button>`;
  }

  function verdictFactorsLine(token) {
    if (token.verdict !== "WATCH" && token.verdict !== "EXIT") return "";
    const factors = [
      ["holders", token.factors.holderTrend],
      ["concentration", token.factors.concentrationDrift],
      ["liquidity", token.factors.liquidityDecay],
    ];
    const used = factors.filter(([, factor]) => factor.status === "AVAILABLE").map(([name]) => name);
    const unavailable = factors.filter(([, factor]) => factor.status === "UNAVAILABLE").map(([name]) => name);
    return `Verdict used: ${used.join(", ") || "none"}. Unavailable: ${unavailable.join(", ") || "none"}.`;
  }

  function thresholdRows(thresholds) {
    if (!thresholds || typeof thresholds !== "object") return "";
    return Object.entries(thresholds).map(([key, value]) =>
      `<li><span>${esc(key.replaceAll(/([A-Z])/g, " $1"))}</span><strong>${esc(value)}</strong></li>`
    ).join("");
  }

  function renderIncidentCard(incident) {
    const factors = (incident.triggeringFactors ?? []).map((factor) =>
      `<li><strong>${esc(factor.factor.replaceAll(".", " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/\b\w/g, (letter) => letter.toUpperCase()))}</strong><span>${esc(factor.value)} vs ${esc(factor.threshold)} · ${esc(factor.phase.toLowerCase())}</span></li>`
    ).join("");
    const hasArchive = Array.isArray(incident.archivedSeries) && incident.archivedSeries.length > 0;
    const exitTime = incident.confirmedAt
      ? formatIncidentTime(incident.confirmedAt)
      : "No EXIT confirmation recorded";
    const archivedById = new Map((incident.archivedSeries ?? []).map((observation) =>
      [observation.observationId, observation]
    ));
    const evidence = evidenceButton((incident.evidenceRefs ?? []).map((reference) => ({
      metric: reference.metric,
      parsedValue: archivedById.get(reference.observationId)?.value,
      endpoint: reference.endpoint,
      params: reference.params,
      timestamp: reference.timestamp,
      derivation: `Incident archive observation ${reference.observationId}`,
    })), "Evidence trace");
    return `<article class="incident-card">
      <header class="incident-card-head">
        <div>
          <div class="incident-mint-line"><strong>${esc(incident.symbol || "Unknown token")}</strong><code title="${esc(incident.tokenMint)}">${esc(incident.tokenMint.slice(0, 5))}…${esc(incident.tokenMint.slice(-5))}</code>${copyMintButton(incident.tokenMint)}</div>
          <p>Detected <time datetime="${esc(incident.detectedAt)}">${esc(formatIncidentTime(incident.detectedAt))}</time></p>
        </div>
        <span class="badge ${incidentStatusClass(incident.status)}">${esc(incident.status)}</span>
      </header>
      <dl class="incident-timestamps">
        <div><dt>Original EXIT timestamp</dt><dd>${esc(exitTime)}</dd></div>
        <div><dt>Resolved</dt><dd>${esc(incident.resolvedAt ? formatIncidentTime(incident.resolvedAt) : "Active")}</dd></div>
      </dl>
      <details class="incident-evidence-details">
        <summary>Factors &amp; thresholds</summary>
        <div class="incident-detail-grid">
          <div><h4>Triggering factors</h4><ul class="incident-factor-list">${factors || "<li>No factor values recorded</li>"}</ul></div>
          <div><h4>Thresholds at detection</h4><ul class="incident-threshold-list">${thresholdRows(incident.thresholdsAtDetection) || "<li>Unavailable</li>"}</ul></div>
        </div>
      </details>
      <div class="incident-card-actions">
        <span class="source-note">${hasArchive ? `${incident.archivedSeries.length} archived observations · ${incident.evidenceRefs?.length ?? 0} evidence refs` : "No archived observations"}</span>
        ${evidence}
        <button type="button" class="incident-replay-button" data-replay-incident="${esc(incident.incidentId)}"${hasArchive ? "" : " disabled"}>Replay Incident</button>
      </div>
    </article>`;
  }

  function pollCoverageLine(token) {
    const status = token.pollStatus ?? "failed";
    const reasonLabels = {
      api_error: "CoinGecko request failed",
      candidate_screen_failed: "Candidate screening was incomplete",
      invalid_response: "CoinGecko response was invalid",
      network_error: "CoinGecko network request failed",
      pool_discovery_incomplete: "Pool discovery was incomplete; using the highest-reserve pool observed",
      pool_liquidity_unavailable: "No pool with a usable USD reserve was found",
      poll_failed: "Polling did not complete",
      poll_status_unavailable: "Per-mint poll status was not recorded",
      rate_limited: "CoinGecko rate limit reached",
      request_budget_exhausted: "Fair per-mint request budget reached",
      transient_api_error: "CoinGecko temporary server error",
    };
    const reasons = (token.pollErrorCategories ?? [])
      .map((category) => reasonLabels[category] ?? String(category).replaceAll("_", " "))
      .join("; ");
    return `<p class="poll-coverage ${esc(status)}">Poll status: <strong>${esc(status.replaceAll("_", " "))}</strong>${reasons ? ` · ${esc(reasons)}` : ""}</p>`;
  }

  function renderIncidentLedger() {
    const records = incidentRecords().slice().sort((left, right) => {
      const activeDifference = Number(left.status === "RECOVERED") - Number(right.status === "RECOVERED");
      return activeDifference ||
        Date.parse(right.detectedAt) - Date.parse(left.detectedAt) ||
        left.incidentId.localeCompare(right.incidentId);
    });
    const active = records.filter((incident) => incident.status !== "RECOVERED");
    const recovered = records.filter((incident) => incident.status === "RECOVERED");
    const archived = archivedIncidents();
    const activeConfirmedCount = summary?.incidentLedger?.activeConfirmedCount ??
      active.filter((incident) => incident.status === "CONFIRMED").length;
    const recoveredCount = summary?.incidentLedger?.recoveredCount ?? recovered.length;
    incidentHistoryCount.textContent = `${records.length} incident${records.length === 1 ? "" : "s"}`;
    incidentReplayModeButton.disabled = archived.length === 0;
    incidentHistoryNote.textContent = archived.length
      ? `${active.length} active (${activeConfirmedCount} confirmed) · ${recoveredCount} recovered · ${archived.length} archived for local replay. CoinGecko data attribution: see provenance in each replay.`
      : `No archived incidents are recorded yet. ${active.length} active · ${recoveredCount} recovered in this local ledger.`;
    incidentHistoryList.innerHTML = `${active.length
      ? `<section class="incident-group"><h3>Active incidents <span>${active.length}</span></h3>${active.map(renderIncidentCard).join("")}</section>`
      : ""}
      ${recovered.length
        ? `<section class="incident-group"><h3>Recovered incidents <span>${recovered.length}</span></h3>${recovered.map(renderIncidentCard).join("")}</section>`
        : ""}
      ${records.length ? "" : '<p class="empty-state">No incidents have been recorded in the exported ledger.</p>'}`;
  }

  function setActiveView(view, options = {}) {
    const validViews = ["dashboard", "watchlist", "agent-report", "dry-run-gate", "evidence"];
    const nextView = validViews.includes(view) ? view : "dashboard";
    activeView = nextView;
    document.querySelectorAll(".app-view[data-view]").forEach((panel) => {
      panel.classList.toggle("active", panel.dataset.view === nextView);
    });
    document.querySelectorAll("[data-view-extension]").forEach((panel) => {
      panel.classList.toggle("active", panel.dataset.viewExtension === nextView);
    });
    const activeMode = nextView === "watchlist" || nextView === "dashboard"
      ? "live-watchlist"
      : nextView === "agent-report" ? activeReplayMode : "";
    viewModeButtons.forEach((button) => {
      const selected = button.dataset.viewMode === activeMode;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    setActiveNavigation(nextView);
    if (nextView === "dashboard") renderIncidentLedger();
    if (nextView === "evidence") renderEvidenceInspector();
    if (options.syncHash !== false && window.location.hash !== `#${nextView}`) {
      window.history.pushState(null, "", `#${nextView}`);
    }
    if (options.scroll !== false) {
      mainContent.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function setViewMode(mode) {
    const routes = {
      "live-watchlist": "watchlist",
      "synthetic-replay": "agent-report",
      "incident-replay": "agent-report",
    };
    const validMode = Object.hasOwn(routes, mode) ? mode : "live-watchlist";
    activeReplayMode = validMode === "live-watchlist" ? activeReplayMode : validMode;
    viewModeButtons.forEach((button) => {
      const selected = button.dataset.viewMode === validMode;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    setActiveView(routes[validMode]);
    if (validMode === "incident-replay") {
      const incident = archivedIncidents().find((item) => item.incidentId === selectedIncidentId) ??
        archivedIncidents()[0];
      if (incident) {
        selectedIncidentId = incident.incidentId;
        const points = incidentTimeline(incident);
        const detectionIndex = points.findIndex((point) =>
          Date.parse(point.timestamp) >= Date.parse(incident.detectedAt)
        );
        incidentReplayPosition = detectionIndex < 0 ? points.length - 1 : detectionIndex;
        incidentReplayPanel.hidden = false;
        renderIncidentReplay();
      } else {
        incidentReplayPanel.hidden = true;
      }
    } else if (validMode === "synthetic-replay") {
      renderReplay();
    }
  }

  function renderLive() {
    const tokens = sortTokens(summary?.tokens ?? []);
    liveTarget.classList.remove("skeleton-container");
    liveTarget.setAttribute("aria-busy", "false");
    if (!dataset) {
      liveTarget.innerHTML = '<p class="empty-state"><strong>Loading live data.</strong><br>If data.js is unavailable, no live values are available.</p>';
      return;
    }
    const lastPoll = summary?.lastPoll;
    const verdictCounts = portfolio.rollupPortfolio(tokens, tokens.map((token) => token.tokenAddress));
    const tracked = Object.values(verdictCounts).reduce((total, count) => total + count, 0);
    const scored = verdictCounts.SAFE + verdictCounts.WATCH + verdictCounts.EXIT;
    const warming = verdictCounts.INSUFFICIENT_DATA;
    const fallbackErrors = lastPoll?.status === "success"
      ? 0
      : Math.min(
        tracked,
        Number(lastPoll?.message?.match(/\b(\d+)\s+of\s+\d+\s+mints errored\b/)?.[1] ?? 0),
      );
    const errored = Number.isSafeInteger(summary?.watchlistCounts?.errored)
      ? summary.watchlistCounts.errored
      : fallbackErrors;
    statusWatchlist.textContent =
      `${tracked} tracked · ${scored} scored · ${warming} warming up · ${errored} errored`;
    statusRequests.textContent = Number.isSafeInteger(summary?.cumulativeRequests)
      ? String(summary.cumulativeRequests)
      : "Unavailable";
    if (lastPoll?.status && lastPoll.status !== "unknown" && lastPoll.at) {
      const pollTime = new Date(lastPoll.at);
      statusLastPoll.textContent =
        `${lastPoll.status}${lastPoll.message ? ` · ${lastPoll.message}` : ""} at ${pollTime.toLocaleString()}`;
      statusLastPoll.className = `mono poll-health ${lastPoll.status}`;
    } else {
      statusLastPoll.textContent = "unknown";
      statusLastPoll.className = "mono poll-health unknown";
    }
    if (summary?.status === "no-live-data" && tokens.length === 0) {
      liveTarget.innerHTML = `<p class="empty-state"><strong>No live data yet.</strong><br>${esc(summary.message ?? "No local poll snapshot was exported.")}</p>`;
      return;
    }
    if (!tokens.length) {
      liveTarget.innerHTML = '<p class="empty-state">No watched tokens are available in this export.</p>';
      return;
    }
    const renderTokenCard = (token) => {
      const holder = token.factors.holderTrend;
      const liquidity = token.factors.liquidityDecay;
      const holderPoints = token.series.holders ?? [];
      const liquidityPoints = token.series.liquidity ?? [];
      const holderThreshold = holderPoints.length
        ? holderPoints[0].value * (1 + holder.thresholds.change72hPct / 100)
        : null;
      const liquidityThreshold = liquidityPoints.length
        ? liquidityPoints[0].value * (1 + liquidity.thresholdPct / 100)
        : null;
      const holderStats = token.factorSeriesStats?.holderTrend;
      const concentrationStats = token.factorSeriesStats?.concentrationDrift;
      const liquidityStats = token.factorSeriesStats?.liquidityDecay;
      const warming = token.verdict === "INSUFFICIENT_DATA";
      const exitAction = token.verdict === "EXIT"
        ? `<button class="inspect-exit-button" type="button" data-inspect-mint="${esc(token.tokenAddress)}">Inspect dry-run simulation</button>`
        : "";
      return `<article class="token-card${warming ? " insufficient" : ""}${token.verdict === "EXIT" ? " exit-card" : ""}" data-search-mint="${esc(token.tokenAddress)}" data-search-symbol="${esc(token.symbol ?? "")}">
        <div class="token-head">
          <div class="token-name"><p class="eyebrow">SOLANA MINT</p><div class="mint-line"><p class="mint">${esc(token.tokenAddress)}</p>${copyMintButton(token.tokenAddress)}</div></div>
          <div class="token-verdict">
            <span class="verdict ${verdictClass(token.verdict)}">${esc(token.verdict)}</span>
            ${warming ? '<span class="warming-label">Warming up</span>' : ""}
          </div>
        </div>
        <p class="card-age">Data age: <span data-observed-at="${esc(token.dataAsOf ?? "")}">${esc(relativeAge(token.dataAsOf))}</span></p>
        ${warming ? '<p class="warming-copy">Collecting 24h-72h of history; fail-closed, never guessed</p>' : ""}
        <div class="bento-grid">
          ${metricPanel({
            title: "Holders / 24h · 72h",
            value: `${signed(holder.change24hPct)} / ${signed(holder.change72hPct)}`,
            status: holder.status,
            evidence: [...holder.evidence, ...(holderStats?.evidence ?? [])],
            chart: sparkline(holderPoints, holderThreshold, "Holder count, last 72 hours", holder.breached),
            caption: holderPoints.length ? `Holder count · ${sampleCaption(holderStats)} · dashed line is a 72h threshold guide from first sample` : "Holder history unavailable",
            subline: holder.status === "UNAVAILABLE" ? "not comparable" : `Risk thresholds ${signed(holder.thresholds.change24hPct)} / ${signed(holder.thresholds.change72hPct)}`,
            breachTag: holder.status === "AVAILABLE" && holder.breached,
            sampleCount: holderStats?.sampleCount,
          })}
          ${metricPanel({
            title: "Pinned-pool liquidity",
            value: liquidity.status === "AVAILABLE" ? signed(liquidity.changeReservePct) : "not comparable",
            status: liquidity.status,
            evidence: [...liquidity.evidence, ...(liquidityStats?.evidence ?? [])],
            chart: sparkline(liquidityPoints, liquidityThreshold, "Pinned pool reserve in USD", liquidity.breached),
            caption: liquidityPoints.length ? `USD reserve · ${sampleCaption(liquidityStats)} · dashed line is a decay guide from first sample` : "Pinned-pool history unavailable",
            subline: liquidity.status === "UNAVAILABLE" ? "not comparable" : `Risk threshold ${signed(liquidity.thresholdPct)}`,
            breachTag: liquidity.status === "AVAILABLE" && liquidity.breached,
            sampleCount: liquidityStats?.sampleCount,
          })}
          <section class="metric-panel concentration-panel">
            <div class="metric-heading"><h3>Top-holder concentration</h3><span class="${token.factors.concentrationDrift.breached && token.factors.concentrationDrift.status === "AVAILABLE" ? "breach-value " : ""}factor-value${token.factors.concentrationDrift.status === "UNAVAILABLE" ? " unavailable" : ""}">${token.factors.concentrationDrift.status === "AVAILABLE" ? signed(token.factors.concentrationDrift.changeTop10PctPoints, " pp") : "not comparable"}${token.factors.concentrationDrift.breached && token.factors.concentrationDrift.status === "AVAILABLE" ? `<span class="breach-tag">${token.factors.concentrationDrift.reason === "cohort turnover during liquidity decay" ? "BREACH · cohort turnover" : `BREACH · ${esc(concentrationSampleCount(token))} samples`}</span>` : ""}</span></div>
            ${token.factors.concentrationDrift.reason === "cohort turnover during liquidity decay" ? `<p class="metric-subline">Departed wallets: ${esc(token.factors.concentrationDrift.cohortTurnover.departedCount ?? "N/A")} · Net share leaving top 10: ${esc(signed(token.factors.concentrationDrift.cohortTurnover.netShareLeavingPp, " pp"))}</p>` : ""}
            ${donut(token)}
            <p class="series-caption">${token.series.top10Share?.length ? sampleCaption(concentrationStats) : "no comparable samples"}</p>
            <div class="metric-tools">${evidenceButton([...token.factors.concentrationDrift.evidence, ...(concentrationStats?.evidence ?? [])], "Evidence trace")}</div>
          </section>
        </div>
        <p class="card-summary">${esc(cardSummary(token))}</p>
        ${verdictFactorsLine(token) ? `<p class="verdict-factors">${esc(verdictFactorsLine(token))}</p>` : ""}
        ${missingLine(token)}
        ${pollCoverageLine(token)}
        ${exitAction}
        ${engineLog(summary.exportedAt, token.factors, token.verdict, token.factorSeriesStats)}
        <p class="card-attribution">On-chain data provided by&nbsp;<a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer">GeckoTerminal</a>.&nbsp;Powered by&nbsp;<a href="https://www.coingecko.com/en/api/" target="_blank" rel="noreferrer">CoinGecko API</a>.</p>
      </article>`;
    };
    const scoredTokens = tokens.filter((token) => token.verdict !== "INSUFFICIENT_DATA");
    const warmingTokens = tokens.filter((token) => token.verdict === "INSUFFICIENT_DATA");
    liveTarget.innerHTML = `${scoredTokens.map(renderTokenCard).join("")}${
      warmingTokens.length
        ? `<details class="warming-drawer"><summary>Not yet scorable (${warmingTokens.length}): ${esc([...new Set(warmingTokens.flatMap((token) => token.notScorableBlockers ?? []))].join(", ") || "blocker details unavailable")}</summary><div class="warming-cards">${warmingTokens.map(renderTokenCard).join("")}</div></details>`
        : ""
    }`;
  }

  function renderPortfolio() {
    const tokens = summary?.tokens ?? [];
    if (!portfolioInitialized) {
      for (const token of tokens) {
        selectedPortfolioMints.add(token.tokenAddress);
      }
      portfolioInitialized = true;
    }
    const query = trackedMintSearch.value.trim();
    const matches = sortTokens(portfolio.searchTrackedMints(tokens, query));
    const trackedAddresses = new Set(tokens.map((token) => token.tokenAddress));
    for (const address of selectedPortfolioMints) {
      if (!trackedAddresses.has(address)) selectedPortfolioMints.delete(address);
    }
    if (query && matches.length === 0) {
      trackedMintSearchStatus.textContent = "Mint is not tracked yet.";
      trackedMintResults.innerHTML = '<li class="empty-state">Mint is not tracked yet.</li>';
    } else {
      trackedMintSearchStatus.textContent = tokens.length
        ? `${tokens.length} tracked mint${tokens.length === 1 ? "" : "s"} available from this export.`
        : "No tracked mints are available in this export.";
      trackedMintResults.innerHTML = matches.map((token) => `<li class="tracked-mint-row">
        <label class="tracked-mint-choice">
          <input type="checkbox" data-portfolio-mint="${esc(token.tokenAddress)}"${selectedPortfolioMints.has(token.tokenAddress) ? " checked" : ""}>
          <span class="tracked-mint-address">${esc(token.tokenAddress)}</span>
          <strong class="verdict ${verdictClass(token.verdict)}">${esc(token.verdict.replaceAll("_", " "))}</strong>
        </label>
        ${copyMintButton(token.tokenAddress)}
      </li>`).join("");
    }
    const counts = portfolio.rollupPortfolio(tokens, selectedPortfolioMints);
    portfolioCounts.SAFE.textContent = String(counts.SAFE);
    portfolioCounts.WATCH.textContent = String(counts.WATCH);
    portfolioCounts.EXIT.textContent = String(counts.EXIT);
    portfolioCounts.INSUFFICIENT_DATA.textContent = String(counts.INSUFFICIENT_DATA);
  }

  function selectedToken() {
        const tokens = summary?.tokens ?? [];
        return tokens.find((token) => token.tokenAddress === executorMintSelect.value) ??
          tokens.find((token) => token.verdict === "EXIT") ??
          tokens.find((token) => token.verdict === "WATCH") ??
          tokens[0] ?? null;
      }

  function factorStatusLine(label, factor, breachedText) {
        if (factor.status === "AVAILABLE" && factor.breached) {
          return `<li><strong>${esc(label)}:</strong> ${breachedText}</li>`;
        }
        const status = factor.status === "UNAVAILABLE" ? "unavailable" : "not breached";
        const delta = label === "Holder count"
          ? `${signed(factor.change24hPct)} (24h), ${signed(factor.change72hPct)} (72h)`
          : label === "Top-holder concentration"
            ? signed(factor.changeTop10PctPoints, " pp")
            : signed(factor.changeReservePct);
        return `<li><strong>${esc(label)}:</strong> ${esc(status)} · ${esc(delta)}</li>`;
      }

  function terminalSparkline(points, label, cssClass) {
        const data = (points ?? []).slice(-18);
        if (!data.length) return `<span class="sparkline-empty">${esc(label)} unavailable</span>`;
        const width = 180;
        const height = 38;
        const gradientId = `terminal-spark-${terminalSparklineId++}`;
        const values = data.map((point) => point.value);
        const min = Math.min(...values);
        const spread = Math.max(...values) - min || Math.max(Math.abs(min) * .04, 1);
        const path = values.map((value, index) => {
          const x = data.length < 2 ? width / 2 : 2 + index * (width - 4) / (data.length - 1);
          const y = height - 3 - (value - min) * (height - 6) / spread;
          return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
        }).join(" ");
        const baseline = height - 1;
        const areaPath = `${path} L${(data.length < 2 ? width / 2 : width - 2).toFixed(1)},${baseline} L${(data.length < 2 ? width / 2 : 2).toFixed(1)},${baseline} Z`;
        const hoverPoints = data.map((point, index) => {
          const x = data.length < 2 ? width / 2 : 2 + index * (width - 4) / (data.length - 1);
          const y = height - 3 - (point.value - min) * (height - 6) / spread;
          const delta = index ? point.value - data[index - 1].value : null;
          return `<circle class="sparkline-hit-target" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" tabindex="0" data-chart-tooltip="${esc(`${point.timestamp} · ${point.value} · delta ${delta === null ? "N/A" : `${delta > 0 ? "+" : ""}${delta}`}`)}"></circle>`;
        }).join("");
        return `<svg class="terminal-sparkline ${cssClass}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)} trend"><defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="currentColor" stop-opacity=".28"></stop><stop offset="100%" stop-color="currentColor" stop-opacity="0"></stop></linearGradient></defs><path class="terminal-sparkline-area" d="${areaPath}" style="fill:url(#${gradientId})"></path><path d="${path}"></path>${hoverPoints}</svg>`;
      }

  function renderDistribution(tokens) {
        const counts = portfolio.rollupPortfolio(tokens, tokens.map((token) => token.tokenAddress));
        const colors = {
          SAFE: "var(--safe)", WATCH: "var(--watch)", EXIT: "var(--danger)",
          INSUFFICIENT_DATA: "var(--muted)",
        };
        const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
        const radius = 42;
        const circumference = 2 * Math.PI * radius;
        let offset = 0;
        const arcs = Object.entries(counts).map(([verdict, count]) => {
          const length = total ? circumference * count / total : 0;
          const arc = `<circle cx="54" cy="54" r="${radius}" fill="none" stroke="${colors[verdict]}" stroke-width="12" stroke-dasharray="${length.toFixed(2)} ${(circumference - length).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" data-chart-tooltip="${esc(`${verdict.replaceAll("_", " ")} · ${count} mint${count === 1 ? "" : "s"} · ${summary?.dataAsOf ?? "timestamp unavailable"} · snapshot delta N/A`)}"></circle>`;
          offset += length;
          return arc;
        }).join("");
        document.querySelector("#distribution-chart").innerHTML = `<div class="distribution-wrap"><svg viewBox="0 0 108 108" role="img" aria-label="Distribution of ${total} tracked mints by stored verdict"><g transform="rotate(-90 54 54)">${arcs}</g><text class="distribution-count" x="54" y="51">${total}</text><text class="distribution-label" x="54" y="64">Mints Tracked</text></svg><ul>${Object.entries(counts).map(([name, count]) => `<li><i style="--legend:${colors[name]}"></i><span>${name === "INSUFFICIENT_DATA" ? "Warming up" : name}</span><strong>${count}</strong></li>`).join("")}</ul></div>`;
      }

  function renderRiskGauge(token) {
        const target = document.querySelector("#risk-gauge");
        const title = document.querySelector("#gauge-title");
        if (!token) {
          title.textContent = "No selected mint";
          target.innerHTML = '<p class="empty-state">No stored mint snapshot is available.</p>';
          return;
        }
        title.textContent = `${token.tokenAddress.slice(0, 5)}…${token.tokenAddress.slice(-5)}`;
        const breached = [token.factors.holderTrend, token.factors.concentrationDrift, token.factors.liquidityDecay]
          .filter((factor) => factor.status === "AVAILABLE" && factor.breached).length;
        const state = token.verdict === "INSUFFICIENT_DATA" ? "WARMING UP" : token.verdict;
        const colors = { EXIT: "var(--danger)", WATCH: "var(--watch)", SAFE: "var(--safe)", "WARMING UP": "var(--muted)" };
        const angle = -180 + breached * 60;
        const radians = angle * Math.PI / 180;
        const x = 90 + 63 * Math.cos(radians);
        const y = 76 + 63 * Math.sin(radians);
        const gaugeDetails = [
          `Holders 24h ${signed(token.factors.holderTrend.change24hPct)} / 72h ${signed(token.factors.holderTrend.change72hPct)}`,
          `Top-10 ${signed(token.factors.concentrationDrift.changeTop10PctPoints, " pp")}`,
          `Liquidity ${signed(token.factors.liquidityDecay.changeReservePct)}`,
          `evaluated ${token.evaluatedAt ?? "timestamp unavailable"}`,
        ].join(" · ");
        target.innerHTML = `<svg class="risk-gauge" viewBox="0 0 180 100" role="img" aria-label="${esc(state)} verdict, ${breached} of 3 stored factor breaches" data-chart-tooltip="${esc(gaugeDetails)}"><path class="gauge-track" d="M27 76a63 63 0 0 1 126 0"></path><path class="gauge-value" d="M27 76a63 63 0 0 1 126 0" pathLength="100" stroke="${colors[state]}" stroke-dasharray="${(breached / 3 * 100).toFixed(2)} 100"></path><line x1="90" y1="76" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" class="gauge-needle"></line><circle cx="90" cy="76" r="5" class="gauge-hub"></circle><text x="90" y="43" class="gauge-state">${esc(state)}</text></svg><span class="gauge-count">${breached}/3 FACTORS BREACHED</span>`;
      }

  function renderSelectedOverview(token) {
        const target = document.querySelector("#token-overview");
        if (!token) {
          target.innerHTML = '<p class="empty-state">No selected mint evidence is available.</p>';
          return;
        }
        const poolReference = token.factors.liquidityDecay.evidence
          ?.find((item) => item.metric === "pinned pool address");
        const elapsedHours = Number.isFinite(Date.parse(token.trackingSince)) && Number.isFinite(Date.parse(token.evaluatedAt))
          ? Math.max(0, (Date.parse(token.evaluatedAt) - Date.parse(token.trackingSince)) / 3_600_000)
          : null;
        const coverage = token.coverageHours ?? {};
        const coverageValue = Math.max(coverage.holderTrend ?? 0, coverage.concentrationDrift ?? 0, coverage.liquidityDecay ?? 0);
        target.innerHTML = `<dl class="overview-list">
          <dt>Token Symbol / Mint</dt><dd>Symbol not present in snapshot <span class="mono">${esc(token.tokenAddress)}</span>${copyMintButton(token.tokenAddress)}</dd>
          <dt>Pinned Pool</dt><dd class="mono">${esc(poolReference?.parsedValue ?? "Unavailable")}</dd>
          <dt>Coverage Window</dt><dd>${coverageValue ? `${coverageValue.toFixed(1)}h maximum comparable history` : "Unavailable"}</dd>
          <dt>Time Tracked</dt><dd>${elapsedHours === null ? "Unavailable" : `${elapsedHours.toFixed(1)}h from stored tracking start`}</dd>
          <dt>Verdict</dt><dd><span class="verdict ${verdictClass(token.verdict)}">${esc(token.verdict.replaceAll("_", " "))}</span></dd>
        </dl>${renderOptionalEvidenceNote(narrativeData, token.tokenAddress)}`;
      }

  function factorEvidenceLine(title, factor, coverageHours, measurement) {
        const found = factor.evidence?.find((item) => item.metric?.includes(measurement));
        const coverage = Number.isFinite(coverageHours) ? `${coverageHours.toFixed(1)}h coverage` : "coverage unavailable";
        return `<tr><th>${esc(title)}</th><td>${found ? `${esc(found.metric)}: ${esc(evidenceValue(found))} · ${esc(coverage)}` : `Stored evidence unavailable · ${esc(coverage)}`}</td><td>CoinGecko</td></tr>`;
      }

  function renderTriage(token, preview) {
        const target = document.querySelector("#triage-report");
        if (!token) {
          target.innerHTML = '<p class="empty-state">No stored factor evaluation is available.</p>';
          return;
        }
        const holder = token.factors.holderTrend;
        const concentration = token.factors.concentrationDrift;
        const liquidity = token.factors.liquidityDecay;
        const breached = [holder, concentration, liquidity].filter((factor) => factor.status === "AVAILABLE" && factor.breached).length;
        const conclusion = token.verdict === "EXIT"
          ? "Multiple independent structural indicators crossed their configured thresholds."
          : token.verdict === "WATCH"
            ? "One structural indicator crossed its configured threshold; monitoring continues."
            : token.verdict === "SAFE"
              ? "No structural indicator crossed its configured threshold across comparable history."
              : "Insufficient comparable history to evaluate at least two structural indicators.";
        const simulation = preview?.simulation;
        const execution = simulation?.simulationVerdict === "PASS" && simulation.liveSendStatus !== "ENABLED"
          ? "Transaction simulation available. No transaction signed or sent."
          : simulation?.reason ?? (simulation
            ? `${simulation.simulationVerdict} · live-send ${simulation.liveSendStatus}`
            : "No stored simulation preview is available.");
        target.innerHTML = `<h3>Structural Factor Summary</h3><ul class="factor-summary">
          ${factorStatusLine("Holder count", holder, "significant deterioration.")}
          ${factorStatusLine("Top-holder concentration", concentration, "increased.")}
          ${factorStatusLine("Pool liquidity", liquidity, "declining.")}
        </ul><h3>Evidence Table</h3><div class="table-scroll"><table class="evidence-table"><thead><tr><th>Observation</th><th>Stored evidence</th><th>Source</th></tr></thead><tbody>
          ${factorEvidenceLine("Holder history", holder, token.coverageHours?.holderTrend, "holder change")}
          ${factorEvidenceLine("Holder distribution", concentration, token.coverageHours?.concentrationDrift, "top-10 concentration change")}
          ${factorEvidenceLine("Pool reserves", liquidity, token.coverageHours?.liquidityDecay, "pool reserve change")}
        </tbody></table></div><p class="triage-conclusion"><strong>Deterministic conclusion · ${breached}/3 factors breached</strong><br>${esc(conclusion)}</p><p class="execution-note"><strong>Execution status:</strong> ${esc(execution)}</p><button class="evidence-button" type="button" data-open-evidence>Expand Evidence Details</button>`;
      }

  function renderGateChecklist(token, preview) {
        const target = document.querySelector("#gate-checklist");
        if (!token) {
          target.innerHTML = '<p class="empty-state">No stored gate state is available.</p>';
          return;
        }
        const factors = token.factors;
        const gates = preview?.simulation?.gateResults ?? preview?.gateResults ?? [];
        const findGate = (terms) => gates.find((gate) => terms.some((term) => gate.name.toLowerCase().includes(term)));
        const mapped = [
          ["Holders Status", factors.holderTrend.status === "AVAILABLE" && !factors.holderTrend.breached, factors.holderTrend.status === "UNAVAILABLE" ? factors.holderTrend.unavailableReason ?? "Unavailable in stored snapshots" : factors.holderTrend.breached ? "Stored holder factor breached" : "Stored holder factor clear"],
          ["Concentration Status", factors.concentrationDrift.status === "AVAILABLE" && !factors.concentrationDrift.breached, factors.concentrationDrift.status === "UNAVAILABLE" ? factors.concentrationDrift.unavailableReason ?? "Unavailable in stored snapshots" : factors.concentrationDrift.breached ? "Stored concentration factor breached" : "Stored concentration factor clear"],
          ["Liquidity Status", factors.liquidityDecay.status === "AVAILABLE" && !factors.liquidityDecay.breached, factors.liquidityDecay.status === "UNAVAILABLE" ? factors.liquidityDecay.unavailableReason ?? "Unavailable in stored snapshots" : factors.liquidityDecay.breached ? "Stored liquidity factor breached" : "Stored liquidity factor clear"],
          ["Jupiter V2 Quote & 1,232B Packet Check", Boolean(findGate(["jupiter", "quote", "packet"])?.passed), findGate(["jupiter", "quote", "packet"])?.name ?? "No matching stored quote/packet gate result"],
          ["Solana RPC Simulation", preview?.simulation?.simulationVerdict === "PASS", preview?.simulation?.simulationVerdict ?? "No stored simulation"],
          ["Live-Send Gate", preview?.simulation?.liveSendStatus === "LOCKED" || preview?.simulation?.liveSendStatus === "BLOCKED", preview?.simulation?.liveSendStatus ?? "No stored live-send gate state"],
        ];
        target.innerHTML = `<ul class="checklist">${mapped.map(([label, passed, detail]) => `<li class="${passed ? "pass" : "blocked"}"><span aria-hidden="true">${passed ? "✓" : "✗"}</span><div><strong>${esc(label)}</strong><small>${esc(detail)}</small></div><b>${passed ? "PASS" : "BLOCKED"}</b></li>`).join("")}</ul><p class="execution-note">A blocked checklist item does not modify the deterministic verdict or authorize a live send.</p>`;
      }

  function renderCompactWatchlist(tokens, selected) {
        const rows = tokens.map((token) => {
          const holder = token.factors.holderTrend;
          const liquidity = token.factors.liquidityDecay;
          const selectedClass = token.tokenAddress === selected?.tokenAddress ? " selected" : "";
          return `<tr class="watchlist-row${selectedClass}" data-watch-mint="${esc(token.tokenAddress)}" data-watch-symbol="${esc(token.symbol ?? "")}"><td>${esc(token.tokenAddress.slice(0, 6))}…${esc(token.tokenAddress.slice(-4))}</td><td class="mono">${esc(token.tokenAddress)} ${copyMintButton(token.tokenAddress)}</td><td>${esc(holder.status === "AVAILABLE" ? signed(holder.change24hPct) : "N/A")}</td><td>${esc(liquidity.status === "AVAILABLE" ? signed(liquidity.changeReservePct) : "N/A")}</td><td><span class="verdict ${verdictClass(token.verdict)}">${esc(token.verdict.replaceAll("_", " "))}</span>${pollCoverageLine(token)}<div class="trend-pair">${terminalSparkline(token.series.holders, "Holder history", "holder-trend")}${terminalSparkline(token.series.liquidity, "Pool reserve history", "pool-trend")}</div></td></tr>`;
        }).join("");
        document.querySelector("#compact-watchlist").innerHTML = tokens.length
          ? `<div class="table-scroll"><table class="watch-table"><thead><tr><th>Token / Mint</th><th>24h Holders</th><th>Pool Liquidity</th><th>Verdict · Trends</th></tr></thead><tbody>${rows}</tbody></table></div>`
          : '<p class="empty-state">No tracked mints in the exported snapshot.</p>';
      }

  function renderTerminalDashboard() {
        const tokens = summary?.tokens ?? [];
        const previews = summary?.executorPreviews ?? [];
        const token = selectedToken();
        const preview = previews.find((item) => item.tokenAddress === token?.tokenAddress);
        const counts = portfolio.rollupPortfolio(tokens, tokens.map((item) => item.tokenAddress));
        const scored = tokens.length - counts.INSUFFICIENT_DATA;
        document.querySelector("#kpi-tracked").textContent = String(tokens.length);
        document.querySelector("#kpi-scored").textContent = `${scored} / ${counts.INSUFFICIENT_DATA}`;
        document.querySelector("#kpi-alerts").textContent = `${counts.EXIT} EXIT · ${counts.WATCH} WATCH`;
        document.querySelector("#kpi-poll").textContent = summary?.lastPoll?.status ?? "Unavailable";
        const pollHealth = summary?.pollHealth;
        document.querySelector("#kpi-poll-detail").textContent = pollHealth
          ? `${pollHealth.polledCount}/${pollHealth.totalWatchlist} polled · ${pollHealth.failedCount} partial/failed`
          : summary?.lastPoll?.at ? `Last poll ${summary.lastPoll.at}` : "No stored poll timestamp";
        renderDistribution(tokens);
        renderRiskGauge(token);
        renderSelectedOverview(token);
        renderTriage(token, preview);
        renderGateChecklist(token, preview);
        renderCompactWatchlist(tokens, token);
        renderEvidenceInspector();
        const factors = token ? [
          ["Holder count", token.factors.holderTrend],
          ["Top-holder concentration", token.factors.concentrationDrift],
          ["Pool liquidity", token.factors.liquidityDecay],
        ] : [];
        const crossed = factors.filter(([, factor]) => factor.status === "AVAILABLE" && factor.breached);
        document.querySelector("#wallet-brief").innerHTML = token
          ? `<div class="wallet-brief"><strong>AI Exit Decision Brief <span class="brief-label">deterministic · evidence-bound</span></strong><p>${esc(token.verdict)} · ${crossed.length} stored structural factor${crossed.length === 1 ? "" : "s"} breached.</p><ul>${factors.map(([name, factor]) => `<li>${esc(name)}: ${factor.status === "UNAVAILABLE" ? "unavailable in comparable history" : factor.breached ? "threshold breached" : "threshold not breached"}</li>`).join("")}</ul><p class="execution-note">Wallet signing is unavailable: this static export contains no unsigned transaction payload. No keys are stored in this page.</p></div>`
          : "";
        if (connectedAddress) {
          setWalletStatus(`Connected · ${connectedAddress.slice(0, 4)}…${connectedAddress.slice(-4)}. SPL balance unavailable: this static export has no configured RPC endpoint.`);
        }
      }

  function setWalletStatus(message) {
        terminalSearchableWallet.textContent = message;
      }

  function setActiveNavigation(target) {
    document.querySelectorAll(".terminal-sidebar [aria-current]").forEach((item) =>
      item.removeAttribute("aria-current")
    );
    const active = document.querySelector(`.terminal-sidebar [data-nav-view="${target}"]`);
    active?.setAttribute("aria-current", "location");
  }

  function updateActiveNavigation() {
    setActiveNavigation(activeView);
  }

  function startJudgeReplay(scenarioId) {
    const scenario = dataset?.replays?.[scenarioId];
    if (!scenario?.timeline?.length) {
      quickstartStatus.textContent = `Synthetic ${scenarioId} replay is unavailable in this export.`;
      return;
    }
    let position = scenario.timeline.length - 1;
    for (let index = scenario.timeline.length - 1; index >= 0; index -= 1) {
      const desiredVerdict = scenarioId === "slow-rug" ? "EXIT" : "SAFE";
      if (scenario.timeline[index].verdict === desiredVerdict) {
        position = index;
        break;
      }
    }
    scenarioSelect.value = scenarioId;
    slider.value = String(position);
    setExecutorMode("synthetic-replay");
    setViewMode("synthetic-replay");
    quickstartCompare.setAttribute("aria-pressed", scenarioId === "price-crash" ? "true" : "false");
    quickstartCompare.textContent = scenarioId === "price-crash"
      ? "Showing: price-crash · SAFE"
      : "Compare: price-crash false alarm";
    quickstartStatus.textContent = `Synthetic ${scenarioId} replay loaded at ${scenario.timeline[position].verdict}.`;
  }

  function inspectJudgeExitMint() {
    const token = sortTokens((summary?.tokens ?? []).filter((item) => item.verdict === "EXIT"))[0];
    setExecutorMode("live-watchlist");
    setActiveView("watchlist");
    if (token) {
      executorMintSelect.value = token.tokenAddress;
      renderLiveExecutorPreview();
      quickstartStatus.textContent = `Selected stored EXIT mint ${token.tokenAddress}.`;
    } else {
      quickstartStatus.textContent = "No EXIT mint is present in the current live snapshot; no mint was substituted.";
    }
    renderTerminalDashboard();
  }

  function replayFactor(name, value, threshold, evidence, status, breached) {
    const printable = typeof value === "number" ? signed(value, name.includes("concentration") ? " pp" : "%") : "N/A";
    const thresholdText = typeof threshold === "number"
      ? signed(threshold, name.includes("concentration") ? " pp" : "%")
      : "N/A";
    return `<div class="factor">
      <div class="metric-heading"><h3>${esc(name)}</h3><span class="factor-value${status === "UNAVAILABLE" ? " unavailable" : ""}">${esc(printable)}</span></div>
      <p class="metric-subline">SYNTHETIC · threshold ${esc(thresholdText)} · ${status === "UNAVAILABLE" ? "UNAVAILABLE" : breached ? "BREACHED" : "available"}</p>
      <div class="metric-tools">${evidenceButton(evidence, "Synthetic evidence")}</div>
    </div>`;
  }

  function replayMetricTabs(selectedKey, scope) {
    return `<div class="replay-metric-tabs" role="tablist" aria-label="${scope} replay metric">${
      [
        ["holderTrend", "Holders"],
        ["concentrationDrift", "Concentration"],
        ["liquidityDecay", "Liquidity"],
      ].map(([key, label]) => `<button type="button" role="tab" data-replay-metric="${key}" data-replay-scope="${scope}" aria-selected="${selectedKey === key}" class="${selectedKey === key ? "active" : ""}">${label}</button>`).join("")
    }</div>`;
  }

  function factorBars(factors, selectedKey) {
    const factor = {
      holderTrend: {
        label: "Holders · 72h",
        value: factors.holderTrend.change72hPct,
        threshold: factors.holderTrend.thresholds.change72hPct,
        evidence: factors.holderTrend.evidence,
        status: factors.holderTrend.status,
        breached: factors.holderTrend.breached,
      },
      concentrationDrift: {
        label: "Top-10 concentration",
        value: factors.concentrationDrift.changeTop10PctPoints,
        threshold: factors.concentrationDrift.thresholdPctPoints,
        evidence: factors.concentrationDrift.evidence,
        status: factors.concentrationDrift.status,
        breached: factors.concentrationDrift.breached,
      },
      liquidityDecay: {
        label: "Pinned-pool liquidity",
        value: factors.liquidityDecay.changeReservePct,
        threshold: factors.liquidityDecay.thresholdPct,
        evidence: factors.liquidityDecay.evidence,
        status: factors.liquidityDecay.status,
        breached: factors.liquidityDecay.breached,
      },
    }[selectedKey];
    return `<div class="replay-factor-grid">${replayFactor(factor.label, factor.value, factor.threshold, factor.evidence, factor.status, factor.breached)}</div>`;
  }

  function replaySeries(scenario) {
    const timeline = scenario.timeline;
    return [
      {
        key: "holderTrend",
        label: "Holders · 72h change",
        color: "holder",
        value: (event) => event.factors.holderTrend.change72hPct,
        threshold: timeline[0]?.factors.holderTrend.thresholds.change72hPct,
        thresholdDirection: "below",
        unit: "%",
      },
      {
        key: "concentrationDrift",
        label: "Top-10 concentration drift",
        color: "concentration",
        value: (event) => event.factors.concentrationDrift.changeTop10PctPoints,
        threshold: timeline[0]?.factors.concentrationDrift.thresholdPctPoints,
        thresholdDirection: "above",
        unit: " pp",
      },
      {
        key: "liquidityDecay",
        label: "Pinned-pool reserve change",
        color: "liquidity",
        value: (event) => event.factors.liquidityDecay.changeReservePct,
        threshold: timeline[0]?.factors.liquidityDecay.thresholdPct,
        thresholdDirection: "below",
        unit: "%",
      },
    ];
  }

  function shortReplayDate(timestamp) {
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return timestamp;
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "2-digit",
      timeZone: "UTC",
    }).format(date).replace(",", "");
  }

  function renderAreaChart(scenario, selectedIndex) {
    const timeline = scenario.timeline;
    const width = 360;
    const height = 342;
    const left = 12;
    const right = 12;
    const top = 12;
    const laneHeight = 108;
    const labelY = 14;
    const thresholdY = 28;
    const plotTopOffset = 36;
    const plotBottomOffset = 104;
    const plotWidth = width - left - right;
    const exitIndex = timeline.findIndex((event) => event.verdict === "EXIT");
    const x = (index) => left + (timeline.length <= 1 ? 0 : index * plotWidth / (timeline.length - 1));
    const lanes = replaySeries(scenario).map((series, laneIndex) => {
      const laneTop = top + laneIndex * laneHeight;
      const plotTop = laneTop + plotTopOffset;
      const plotBottom = laneTop + plotBottomOffset;
      const values = timeline.map((event) => {
        const factor = event.factors[series.key];
        const value = series.value(event);
        return factor.status === "AVAILABLE" && Number.isFinite(value) ? value : null;
      });
      const finiteValues = [...values.filter(Number.isFinite), series.threshold, 0].filter(Number.isFinite);
      if (!finiteValues.length) {
        return `<g><text class="replay-svg-label" x="12" y="${laneTop + labelY}">${esc(series.label)}</text><text class="replay-svg-muted" x="12" y="${laneTop + thresholdY}">not comparable</text></g>`;
      }
      const min = Math.min(...finiteValues);
      const max = Math.max(...finiteValues);
      const range = max - min || Math.max(Math.abs(max) * .1, 1);
      const low = min - range * .12;
      const high = max + range * .12;
      const y = (value) => plotBottom - (value - low) * (plotBottom - plotTop) / (high - low);
      const samples = values.flatMap((value, index) => value === null
        ? []
        : [{ x: x(index), y: y(value), value }]);
      const linePath = samples.map((sample, index) =>
        `${index ? "L" : "M"}${sample.x.toFixed(1)},${sample.y.toFixed(1)}`,
      ).join(" ");
      const areaPath = samples.length > 0
        ? [
          `M${samples[0].x.toFixed(1)},${plotBottom.toFixed(1)}`,
          ...samples.map((sample) => `L${sample.x.toFixed(1)},${sample.y.toFixed(1)}`),
          `L${samples.at(-1).x.toFixed(1)},${plotBottom.toFixed(1)}`,
          `L${samples[0].x.toFixed(1)},${plotBottom.toFixed(1)} Z`,
        ].join(" ")
        : "";
      const selectedValue = values[selectedIndex];
      const selectedDot = selectedValue === null
        ? ""
        : `<circle class="replay-selected-dot ${series.color}" cx="${x(selectedIndex).toFixed(1)}" cy="${y(selectedValue).toFixed(1)}" r="4"></circle>`;
      const thresholdYValue = y(series.threshold);
      const thresholdZone = series.thresholdDirection === "above"
        ? `<rect class="replay-threshold-zone" x="${left}" y="${plotTop.toFixed(1)}" width="${width - left - right}" height="${Math.max(0, thresholdYValue - plotTop).toFixed(1)}"></rect>`
        : `<rect class="replay-threshold-zone" x="${left}" y="${thresholdYValue.toFixed(1)}" width="${width - left - right}" height="${Math.max(0, plotBottom - thresholdYValue).toFixed(1)}"></rect>`;
      const gradientId = `replay-area-${series.color}`;
      const gradientColor = series.color === "holder"
        ? "#43D6D0"
        : series.color === "concentration" ? "#FFA500" : "#8DE5B0";
      return `<g class="replay-lane ${series.color}">
        <defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${gradientColor}" stop-opacity=".28"></stop><stop offset="100%" stop-color="${gradientColor}" stop-opacity="0"></stop></linearGradient></defs>
        <text class="replay-svg-label" x="12" y="${laneTop + labelY}">${esc(series.label)}</text>
        <text class="replay-svg-muted" x="12" y="${laneTop + thresholdY}">threshold ${Number(series.threshold).toFixed(1)}${esc(series.unit)}</text>
        <line class="replay-zero-line" x1="${left}" x2="${width - right}" y1="${plotBottom.toFixed(1)}" y2="${plotBottom.toFixed(1)}"></line>
        ${thresholdZone}
        <path class="replay-area" d="${areaPath}" style="fill:url(#${gradientId})"></path>
        <line class="replay-threshold-line" x1="${left}" x2="${width - right}" y1="${thresholdYValue.toFixed(1)}" y2="${thresholdYValue.toFixed(1)}"></line>
        <path class="replay-series-line" d="${linePath}"></path>
        ${selectedDot}
      </g>`;
    }).join("");
    const markerBottom = top + laneHeight * 3 - 8;
    const exitMarker = exitIndex >= 0
      ? `<line class="replay-exit-marker" x1="${x(exitIndex).toFixed(1)}" x2="${x(exitIndex).toFixed(1)}" y1="${top}" y2="${markerBottom}"><title>SYNTHETIC EXIT point</title></line>
         <rect class="replay-exit-tag-bg" x="${Math.max(12, Math.min(x(exitIndex) + 4, width - 58)).toFixed(1)}" y="2" width="54" height="20" rx="4"></rect>
         <text class="replay-exit-label" x="${Math.max(39, Math.min(x(exitIndex) + 31, width - 31)).toFixed(1)}" y="16" text-anchor="middle">EXIT</text>`
      : "";
    const scrubMarker = `<line class="replay-scrub-marker" x1="${x(selectedIndex).toFixed(1)}" x2="${x(selectedIndex).toFixed(1)}" y1="${top}" y2="${markerBottom}"></line>`;
    const first = esc(shortReplayDate(timeline[0]?.timestamp ?? ""));
    const last = esc(shortReplayDate(timeline.at(-1)?.timestamp ?? ""));
    replayChart.innerHTML = `<svg class="replay-area-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="SYNTHETIC replay factor area chart with configured threshold lines">
      ${lanes}${exitMarker}${scrubMarker}
      <line id="replay-crosshair" class="replay-crosshair" x1="0" x2="0" y1="${top}" y2="${markerBottom}" hidden></line>
      <text class="replay-axis-label" x="${left}" y="${height - 5}">${first}</text>
      <text class="replay-axis-label" text-anchor="end" x="${width - right}" y="${height - 5}">${last}</text>
    </svg><div id="replay-tooltip" class="replay-tooltip" role="tooltip" hidden></div>`;
    const svg = replayChart.querySelector("svg");
    const crosshair = replayChart.querySelector("#replay-crosshair");
    const tooltip = document.querySelector("#replay-tooltip");
    const showCrosshair = (event) => {
      if (!svg || !crosshair || !tooltip) return;
      const rect = svg.getBoundingClientRect();
      const viewX = Math.max(left, Math.min(width - right, ((event.clientX - rect.left) / rect.width) * width));
      const index = timeline.length <= 1
        ? 0
        : Math.max(0, Math.min(timeline.length - 1, Math.round((viewX - left) / (width - left - right) * (timeline.length - 1))));
      const point = timeline[index];
      if (!point) return;
      const pointX = x(index);
      crosshair.setAttribute("x1", String(pointX));
      crosshair.setAttribute("x2", String(pointX));
      crosshair.removeAttribute("hidden");
      const holder = point.factors.holderTrend;
      const concentration = point.factors.concentrationDrift;
      const liquidity = point.factors.liquidityDecay;
      const previous = timeline[Math.max(0, index - 1)];
      const deltaText = (key, valueKey, unit) => {
        const prior = previous?.factors[key];
        const value = point.factors[key];
        return value.status === "AVAILABLE" && prior?.status === "AVAILABLE"
          ? signed(value[valueKey] - prior[valueKey], unit)
          : "N/A";
      };
      tooltip.textContent = `${point.timestamp} | Holders 72h ${holder.status === "AVAILABLE" ? signed(holder.change72hPct, "%") : "not comparable"} (Δ ${deltaText("holderTrend", "change72hPct", "%")}) | Concentration ${concentration.status === "AVAILABLE" ? signed(concentration.changeTop10PctPoints, " pp") : "not comparable"} (Δ ${deltaText("concentrationDrift", "changeTop10PctPoints", " pp")}) | Liquidity ${liquidity.status === "AVAILABLE" ? signed(liquidity.changeReservePct, "%") : "not comparable"} (Δ ${deltaText("liquidityDecay", "changeReservePct", "%")})`;
      tooltip.hidden = false;
      const chartRect = replayChart.getBoundingClientRect();
      tooltip.style.left = `${Math.max(8, Math.min(chartRect.width - 218, event.clientX - chartRect.left + 10))}px`;
      tooltip.style.top = `${Math.max(8, event.clientY - chartRect.top - 70)}px`;
    };
    svg?.addEventListener("pointermove", showCrosshair);
    svg?.addEventListener("pointerdown", showCrosshair);
    svg?.addEventListener("pointerleave", () => {
      crosshair?.setAttribute("hidden", "");
      if (tooltip) tooltip.hidden = true;
    });
  }

  function syntheticGateResults(event) {
    const mock = {
      tradeUsd: 1,
      maxTradeUsd: 5,
      impactPct: 0.1,
      maxImpactPct: 3,
      slippageBps: 100,
      maxSlippageBps: 300,
      cooldownHoursElapsed: 6,
      cooldownHoursRequired: 6,
      tradesToday: 0,
      maxTradesPerDay: 2,
      holdingPresent: true,
      stopFilePresent: false,
      liveSendAuthorized: false,
    };
    return [
      { label: "Risk verdict", passed: event?.verdict === "EXIT", equation: `Verdict ${event?.verdict ?? "UNAVAILABLE"} (required: EXIT)` },
      { label: "Mint holding", passed: mock.holdingPresent, equation: `mock balance present = ${mock.holdingPresent}` },
      { label: "Trade size", passed: mock.tradeUsd <= mock.maxTradeUsd, equation: `Trade $${mock.tradeUsd.toFixed(2)} ≤ max $${mock.maxTradeUsd.toFixed(2)}` },
      { label: "Price impact", passed: Math.abs(mock.impactPct) <= mock.maxImpactPct, equation: `|impact| ${Math.abs(mock.impactPct).toFixed(2)}% ≤ max ${mock.maxImpactPct.toFixed(2)}%` },
      { label: "Slippage", passed: mock.slippageBps <= mock.maxSlippageBps, equation: `Slippage ${mock.slippageBps} bps ≤ max ${mock.maxSlippageBps} bps` },
      { label: "Cooldown", passed: mock.cooldownHoursElapsed >= mock.cooldownHoursRequired, equation: `${mock.cooldownHoursElapsed}h elapsed ≥ ${mock.cooldownHoursRequired}h required` },
      { label: "Daily trade limit", passed: mock.tradesToday < mock.maxTradesPerDay, equation: `${mock.tradesToday} trades today < max ${mock.maxTradesPerDay}` },
      { label: "STOP file", passed: !mock.stopFilePresent, equation: `STOP file present = ${mock.stopFilePresent}` },
      { label: "Live-send authorization", passed: mock.liveSendAuthorized, equation: `live-send authorization = ${mock.liveSendAuthorized}`, locked: true },
    ];
  }

  function renderGates(event) {
    if (executorMode !== "synthetic-replay") return;
    gateTraceSummary.textContent = "Dry-run gate trace (SYNTHETIC) – tap to expand";
    const gates = syntheticGateResults(event);
    executorGateCounts.textContent =
      `${gates.filter((gate) => gate.passed).length} pass · ${gates.filter((gate) => !gate.passed).length} blocked`;
    executorModePill.textContent = gates.some((gate) => !gate.passed)
      ? "VERDICT: EXECUTION BLOCKED"
      : "LIVE SIMULATION · NO TX SENT";
    executorModePill.className = gates.some((gate) => !gate.passed)
      ? "badge exit"
      : "badge live-snapshot";
    const timestamp = event?.timestamp ?? "synthetic timeline unavailable";
    const failures = gates.filter((gate) => !gate.passed && !gate.locked).map((gate) => gate.label);
    const banner = failures.length
      ? `<li class="gate-result-banner blocked"><strong>VERDICT: EXECUTION BLOCKED</strong><span>Failing gates: ${esc(failures.join(", "))}</span></li>`
      : gates.some((gate) => !gate.passed && gate.locked)
        ? '<li class="gate-result-banner locked"><strong>ALL GATES PASSED, LIVE SEND STILL LOCKED</strong></li>'
        : '<li class="gate-result-banner passed"><strong>ALL GATES PASSED</strong></li>';
    gateTarget.innerHTML = `${banner}${gates.map((gate) => `<li class="gate-item${gate.locked ? " locked-gate" : ""}${gate.passed ? "" : " gate-failed"}">
      <span class="gate-indicator" aria-hidden="true">${gate.passed ? "✓" : "×"}</span>
      <div class="gate-copy"><strong>${esc(gate.label)}</strong><span class="synthetic-equation">SYNTHETIC · ${esc(gate.equation)}</span>
      <small>Checked at ${esc(timestamp)}</small></div>
      ${gate.locked ? `<div class="vault-frame" aria-label="Live send locked"><svg viewBox="0 0 48 48" role="img" aria-label="Locked vault"><path class="vault-shackle" d="M14 21v-7a10 10 0 0 1 20 0v7"></path><rect class="vault-body" x="8" y="20" width="32" height="24" rx="4"></rect><circle class="vault-keyhole" cx="24" cy="30" r="3"></circle><path class="vault-keyhole-stem" d="M24 33v5"></path></svg><span class="locked-badge">LOCKED</span></div>` : `<span class="gate-status${gate.passed ? "" : " fail"}">${gate.passed ? "PASS" : "BLOCKED"}</span>`}
    </li>`).join("")}`;
    dryRunLog.textContent = [
      "SYNTHETIC DRY-RUN · no wallet, network, signing, or send",
      `Replay point: ${timestamp}`,
      ...gates.map((gate) => `${gate.passed ? "[PASS]" : "[BLOCK]"} SYNTHETIC · ${gate.label}: ${gate.equation}`),
      "RESULT · live transaction not sent",
    ].join("\n");
  }

  function formatSimulationAge(minutes) {
    if (!Number.isFinite(minutes) || minutes < 0) return "age unavailable";
    const hours = Math.floor(minutes / 60);
    const remaining = minutes % 60;
    return `${hours}h ${remaining}m old`;
  }

  function liveGateTraceLines(preview) {
    const gates = preview?.simulation?.gateResults ?? preview?.gateResults;
    if (!Array.isArray(gates) || gates.length === 0) return null;
    const validGates = gates.filter((gate) =>
      gate && typeof gate.name === "string" && typeof gate.passed === "boolean"
    );
    if (!validGates.length) return null;
    return validGates.map((gate) => {
      const actual = Object.hasOwn(gate, "actual") ? ` · actual=${String(gate.actual)}` : "";
      const limit = Object.hasOwn(gate, "limit") ? ` · limit=${String(gate.limit)}` : "";
      return `[${gate.passed ? "PASS" : "FAIL"}] ${gate.name}${actual}${limit}`;
    });
  }

  function renderLiveExecutorPreview() {
    const previews = Array.isArray(summary?.executorPreviews)
      ? summary.executorPreviews
      : [];
    const preview = previews.find((item) => item.tokenAddress === executorMintSelect.value);
    gateTraceSummary.textContent = "Dry-run gate trace (LIVE SNAPSHOT) – tap to expand";

    if (!previews.length) {
      executorModePill.textContent = "LIVE PREVIEW UNAVAILABLE · LIVE LOCKED";
      executorGateCounts.textContent = "0 pass · 0 blocked";
      executorPreviewCopy.textContent = "Live previews unavailable until the next poll export.";
      gateTarget.innerHTML = '<li class="empty-state">Live previews unavailable until the next poll export</li>';
      dryRunLog.textContent = "No gate trace available for this mint; run simulate-live";
      return;
    }

    executorPreviewCopy.textContent =
      "Dry-run: builds an unsigned Jupiter Swap V2 exit and runs Solana RPC simulateTransaction against a public holder wallet. This watchlist simulation does not add the compact SHA-256 evidence Memo. Live sends stay locked.";
    if (!preview) {
      executorModePill.textContent = "LIVE PREVIEW UNAVAILABLE · LIVE LOCKED";
      executorGateCounts.textContent = "0 pass · 0 blocked";
      gateTarget.innerHTML = '<li class="empty-state">Live previews unavailable until the next poll export</li>';
      dryRunLog.textContent = "LIVE SNAPSHOT · Live previews unavailable until the next poll export.";
      return;
    }

    const address = preview.tokenAddress;
    const evaluation = preview.snapshotEvaluation;
    const simulation = preview.simulation;
    executorModePill.textContent = !simulation
      ? "LIVE PREVIEW UNAVAILABLE · LIVE LOCKED"
      : simulation.verdict === "FAIL"
        ? "VERDICT: EXECUTION BLOCKED"
        : "LIVE SIMULATION · NO TX SENT";
    executorModePill.className = simulation?.verdict === "FAIL"
      ? "badge exit"
      : simulation?.verdict === "PASS" ? "badge safe" : "badge live-snapshot";
    const displayAddress = `${address.slice(0, 4)}…${address.slice(-4)}`;
    const traceLines = liveGateTraceLines(preview);
    const storedGates = Array.isArray(preview.simulation?.gateResults)
      ? preview.simulation.gateResults
      : Array.isArray(preview.gateResults) ? preview.gateResults : [];
    executorGateCounts.textContent = `${storedGates.filter((gate) => gate.passed).length} pass · ${storedGates.filter((gate) => !gate.passed).length} blocked`;
    const content = simulation
      ? `<p>Simulation: <strong>${esc(simulation.simulationVerdict)}</strong> · Live-send status: <strong>${esc(simulation.liveSendStatus)}</strong></p>
        <p>Simulation timestamp: <time datetime="${esc(simulation.timestamp)}">${esc(simulation.timestamp)}</time> · ${esc(formatSimulationAge(simulation.ageMinutes))}</p>
        <p>Simulation risk verdict (informational): ${esc(simulation.riskVerdictInformational)}</p>
        <p class="public-wallet-note">simulated against a public holder wallet, not a real position</p>`
      : `<div class="live-quote-missing">
          <p>No live quote cached for ${esc(address.slice(0, 6))}…${esc(address.slice(-4))}.</p>
          <p>Run the simulation command below to cache a quote:</p>
          <pre class="copy-command"><code>${esc(`npm run simulate-live -- ${address}`)}</code></pre>
          <button type="button" class="copy-command-button" data-copy-command="${esc(`npm run simulate-live -- ${address}`)}>Copy command</button>
        </div>`;
    gateTarget.innerHTML = `<li class="gate-result-banner locked"><strong>Latest snapshot evaluation: ${esc(evaluation.verdict)}</strong>
      <span>${esc(displayAddress)} · <time datetime="${esc(evaluation.timestamp)}">${esc(evaluation.timestamp)}</time></span></li>
      <li class="gate-item live-preview-item"><div class="gate-copy">${content}</div></li>`;
    dryRunLog.textContent = traceLines
      ? traceLines.join("\n")
      : "No gate trace available for this mint; run simulate-live";
  }

  function initializeExecutorPreview() {
    const previews = Array.isArray(summary?.executorPreviews)
      ? summary.executorPreviews.filter((preview) =>
        preview && typeof preview.tokenAddress === "string" &&
        preview.snapshotEvaluation && typeof preview.snapshotEvaluation.verdict === "string"
      )
      : [];
    executorMintSelect.innerHTML = previews.map((preview) =>
      `<option value="${esc(preview.tokenAddress)}">${esc(preview.tokenAddress)}</option>`
    ).join("");
    const defaultPreview = portfolio.defaultExecutorPreview(previews);
    if (defaultPreview) executorMintSelect.value = defaultPreview.tokenAddress;
    executorMintSelect.disabled = previews.length === 0;
    executorMintSelect.setAttribute("aria-disabled", previews.length === 0 ? "true" : "false");
  }

  function setExecutorMode(mode) {
    executorMode = mode;
    for (const button of previewModeButtons) {
      const selected = button.dataset.previewMode === mode;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    }
    const liveWatchlist = mode === "live-watchlist";
    executorModePill.textContent = liveWatchlist
      ? "LIVE SIMULATION · NO TX SENT"
      : "SYNTHETIC REPLAY · NO TX SENT";
    executorModePill.className = liveWatchlist ? "badge live-snapshot" : "badge synthetic";
    gateTraceSummary.textContent = liveWatchlist
      ? "Dry-run gate trace (LIVE SNAPSHOT) – tap to expand"
      : "Dry-run gate trace (SYNTHETIC) – tap to expand";
    executorMintSelect.hidden = !liveWatchlist;
    executorMintLabel.hidden = !liveWatchlist;
    if (liveWatchlist) {
      renderLiveExecutorPreview();
    } else {
      gateTarget.innerHTML = "";
      dryRunLog.textContent = "";
      executorPreviewCopy.textContent =
        "A mocked quote is checked against the safety gates for the selected replay point. Every displayed amount and gate result is SYNTHETIC; live sends stay locked.";
      renderReplay();
    }
  }

  function renderReplay() {
    replayChart.querySelector(".replay-skeleton")?.remove();
    if (!dataset) {
      replayTarget.innerHTML = '<p class="empty-state"><strong>Loading replay data.</strong><br>No synthetic replay is available while data.js is loading or missing.</p>';
      return;
    }
    const scenario = dataset?.replays?.[scenarioSelect.value];
    if (!scenario?.timeline?.length) {
      replayTarget.innerHTML = '<p class="empty-state">Replay data unavailable. Run <code>npm run export-web</code>.</p>';
      return;
    }
    quickstartCompare.setAttribute("aria-pressed", scenario.id === "price-crash" ? "true" : "false");
    quickstartCompare.textContent = scenario.id === "price-crash"
      ? "Showing: price-crash · SAFE"
      : "Compare: price-crash false alarm";
    slider.max = String(scenario.timeline.length - 1);
    slider.value = String(Math.min(Number(slider.value), scenario.timeline.length - 1));
    const index = Number(slider.value);
    const event = scenario.timeline[index];
    const exitEvent = scenario.timeline.find((point) => point.verdict === "EXIT");
    const verdictBadge = event.verdict === "EXIT"
      ? `<button type="button" class="verdict exit exit-evidence replay-exit-evidence-pulse" data-exit-position="${index}" aria-label="Open SYNTHETIC EXIT evidence">EXIT · EVIDENCE</button>`
      : `<span class="verdict ${verdictClass(event.verdict)}">${esc(event.verdict.replaceAll("_", " "))}</span>`;
    const replayConclusion = event.verdict === "EXIT"
      ? "Multiple independent structural indicators crossed their configured thresholds."
      : event.verdict === "WATCH"
        ? "One structural indicator crossed its configured threshold; monitoring continues."
        : event.verdict === "SAFE"
          ? "No structural indicator crossed its configured threshold across comparable history."
          : "Insufficient comparable history to evaluate at least two structural indicators.";
    scrubberPosition.textContent = `${index + 1} / ${scenario.timeline.length} · ${event.timestamp}`;
    renderAreaChart(scenario, index);
    if (event.verdict === "EXIT" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      replayChart.classList.remove("exit-flash");
      void replayChart.offsetWidth;
      replayChart.classList.add("exit-flash");
      window.setTimeout(() => replayChart.classList.remove("exit-flash"), 380);
    }
    replayTarget.innerHTML = `<div class="section-heading"><div><span class="badge synthetic">SYNTHETIC</span><h3>${esc(scenario.id === "slow-rug" ? "Structural decline" : "Price shock only")}</h3></div>${verdictBadge}</div>
      <p>${esc(scenario.description)}</p>
      <p class="replay-date mono">Timeline point: ${esc(event.timestamp)} · ${index + 1} of ${scenario.timeline.length}</p>
      ${scenario.id === "price-crash" && !exitEvent ? '<p class="no-exit-callout">NO EXIT — price crash alone does not trigger a structural exit.</p>' : ""}
      <div class="judge-replay-brief"><strong>Deterministic replay conclusion · ${esc(event.verdict)}</strong><p>${esc(replayConclusion)}</p><p><strong>SYNTHETIC MOCK ONLY:</strong> Transaction simulation available. No transaction signed or sent.</p><p class="judge-synthetic-note">This replay uses synthetic gate data; it does not perform an RPC transaction simulation or sign/send a transaction.</p></div>
      ${replayMetricTabs(activeReplayMetric, "synthetic")}
      ${factorBars(event.factors, activeReplayMetric)}
      ${engineLog(event.timestamp, event.factors, event.verdict, {}, true)}`;
    timelineTarget.innerHTML = scenario.timeline.map((point, position) => {
      const badge = point.verdict === "EXIT"
        ? `<button class="verdict exit exit-evidence${position === index ? " replay-exit-evidence-pulse" : ""}" type="button" data-exit-position="${position}">EXIT</button>`
        : `<span class="verdict ${verdictClass(point.verdict)}">${esc(point.verdict)}</span>`;
      return `<div class="timeline-row${position === index ? " active" : ""}" data-position="${position}"><time>${esc(point.timestamp)}</time>${badge}</div>`;
    }).join("");
    renderGates(event);
  }

  function refreshAge() {
    const dataAsOf = summary?.dataAsOf;
    if (!dataAsOf || !Number.isFinite(Date.parse(dataAsOf))) {
      statusAge.textContent = "Unavailable";
      statusAge.title = "Age of the latest exported observation";
      statusAge.setAttribute("aria-label", "Age of the latest exported observation");
      staleFlag.textContent = "UNKNOWN";
      staleFlag.className = "badge";
      statusBar.classList.remove("stale");
    } else {
      const ageMs = Math.max(0, Date.now() - Date.parse(dataAsOf));
      const hours = Math.floor(ageMs / 3_600_000);
      const minutes = Math.floor((ageMs % 3_600_000) / 60_000);
      statusAge.textContent = `${hours}h ${minutes}m`;
      statusAge.title = "Age of the latest exported observation";
      statusAge.setAttribute("aria-label", "Age of the latest exported observation");
      const stale = ageMs > staleAfterMs;
      staleFlag.textContent = stale ? "STALE" : "FRESH";
      staleFlag.className = stale ? "stale-flag" : "badge safe";
      statusBar.classList.toggle("stale", stale);
    }
    document.querySelectorAll("[data-observed-at]").forEach((element) => {
      element.textContent = relativeAge(element.dataset.observedAt);
    });
  }

  function showExitEvidence(position) {
    const scenario = dataset?.replays?.[scenarioSelect.value];
    const event = scenario?.timeline?.[position];
    if (!scenario || event?.verdict !== "EXIT") return;
    slider.value = String(position);
    renderReplay();
    openSyntheticPayload(scenario, event);
  }

  function incidentTimeline(incident) {
    const observations = (incident.archivedSeries ?? []).slice().sort((left, right) =>
      Date.parse(left.timestamp) - Date.parse(right.timestamp) ||
      Date.parse(left.recordedAt) - Date.parse(right.recordedAt) ||
      left.observationId.localeCompare(right.observationId)
    );
    const timestamps = [...new Set([
      ...observations.map((observation) => observation.timestamp),
      incident.detectedAt,
      incident.confirmedAt,
      incident.resolvedAt,
    ].filter(Boolean))].sort((left, right) => Date.parse(left) - Date.parse(right));
    const latestByMetric = new Map();
    let observationIndex = 0;
    return timestamps.map((timestamp) => {
      while (observationIndex < observations.length &&
        Date.parse(observations[observationIndex].timestamp) <= Date.parse(timestamp)) {
        const observation = observations[observationIndex];
        latestByMetric.set(observation.metric, observation);
        observationIndex += 1;
      }
      return {
        timestamp,
        holderCount: latestByMetric.get("holderCount") ?? null,
        top10Pct: latestByMetric.get("top10Pct") ?? null,
        reserveUsd: latestByMetric.get("reserveUsd") ?? null,
      };
    });
  }

  function incidentLifecycleAt(incident, timestamp) {
    const time = Date.parse(timestamp);
    if (incident.resolvedAt && time >= Date.parse(incident.resolvedAt)) return "RECOVERED";
    if (incident.confirmedAt && time >= Date.parse(incident.confirmedAt)) return "CONFIRMED";
    if (time >= Date.parse(incident.detectedAt)) return "DETECTED";
    return "PRE-INCIDENT";
  }

  const incidentMetricConfig = {
    holderTrend: {
      key: "holderCount",
      label: "Holder count",
      unit: "holders",
      display: (value) => new Intl.NumberFormat().format(value),
      threshold: (incident) => `24h ${incident.thresholdsAtDetection.holderDecline24hPct}% · 72h ${incident.thresholdsAtDetection.holderDecline72hPct}% decline`,
    },
    concentrationDrift: {
      key: "top10Pct",
      label: "Top-10 concentration",
      unit: "%",
      display: (value) => `${value.toFixed(2)}%`,
      threshold: (incident) => `+${incident.thresholdsAtDetection.concentrationIncreasePctPoints} percentage points`,
    },
    liquidityDecay: {
      key: "reserveUsd",
      label: "Pinned-pool reserve",
      unit: "USD",
      display: (value) => `$${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)}`,
      threshold: (incident) => `${incident.thresholdsAtDetection.liquidityDecayPct}% reserve decay`,
    },
  };

  function renderIncidentChart(incident, points, selectedIndex, metricKey) {
    const config = incidentMetricConfig[metricKey];
    const values = points.map((point) => point[config.key]?.value ?? null);
    const finite = values.filter(Number.isFinite);
    if (!finite.length) {
      incidentReplayChart.innerHTML = '<p class="empty-state">No archived observations are available for this metric.</p>';
      return;
    }
    const width = 620;
    const height = 190;
    const padding = { left: 18, right: 18, top: 20, bottom: 30 };
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    const spread = max - min || Math.max(Math.abs(max) * .04, 1);
    const low = min - spread * .12;
    const high = max + spread * .12;
    const x = (index) => padding.left + (points.length <= 1
      ? (width - padding.left - padding.right) / 2
      : index * (width - padding.left - padding.right) / (points.length - 1));
    const y = (value) => height - padding.bottom - (value - low) *
      (height - padding.top - padding.bottom) / (high - low);
    const samples = values.flatMap((value, index) => Number.isFinite(value)
      ? [{ value, index, x: x(index), y: y(value) }]
      : []);
    const path = samples.map((sample, index) =>
      `${index === 0 ? "M" : "L"}${sample.x.toFixed(2)},${sample.y.toFixed(2)}`
    ).join(" ");
    const selected = samples.find((sample) => sample.index === selectedIndex);
    const dots = samples.map((sample) => `<circle class="incident-hit-target" cx="${sample.x.toFixed(2)}" cy="${sample.y.toFixed(2)}" r="8" data-incident-point="${sample.index}" tabindex="0" role="button" aria-label="${esc(points[sample.index].timestamp)} ${esc(config.display(sample.value))}"></circle><circle class="incident-series-point${sample.index === selectedIndex ? " selected" : ""}" cx="${sample.x.toFixed(2)}" cy="${sample.y.toFixed(2)}" r="${sample.index === selectedIndex ? "5" : "3"}"></circle>`).join("");
    const first = finite[0];
    const selectedObservation = points[selectedIndex]?.[config.key];
    const selectedDelta = Number.isFinite(selectedObservation?.value)
      ? selectedObservation.value - first
      : null;
    const formattedDelta = selectedDelta === null
      ? "N/A"
      : `${selectedDelta > 0 ? "+" : selectedDelta < 0 ? "-" : ""}${config.display(Math.abs(selectedDelta))}`;
    incidentReplayChart.innerHTML = `<svg class="incident-series-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(config.label)} archived history">
      <line class="incident-chart-grid" x1="${padding.left}" x2="${width - padding.right}" y1="${height - padding.bottom}" y2="${height - padding.bottom}"></line>
      <path class="incident-series-line" d="${path}"></path>
      ${selected ? `<line class="incident-chart-marker" x1="${selected.x}" x2="${selected.x}" y1="${padding.top}" y2="${height - padding.bottom}"></line>` : ""}
      ${dots}
      <text class="incident-axis-label" x="${padding.left}" y="${height - 7}">${esc(new Date(points[0].timestamp).toLocaleDateString())}</text>
      <text class="incident-axis-label" x="${width - padding.right}" y="${height - 7}" text-anchor="end">${esc(new Date(points.at(-1).timestamp).toLocaleDateString())}</text>
    </svg>
    <div class="incident-metric-readout">
      <strong>${esc(selectedObservation ? config.display(selectedObservation.value) : "N/A")}</strong>
      <span>${esc(config.label)} · change from first archived sample ${esc(formattedDelta)}</span>
      <time datetime="${esc(points[selectedIndex].timestamp)}">${esc(formatIncidentTime(points[selectedIndex].timestamp))}</time>
      ${selectedObservation ? evidenceButton(selectedObservation.evidenceRefs.map((reference) => ({
        metric: config.label,
        parsedValue: selectedObservation.value,
        endpoint: reference.endpoint,
        params: reference.params,
        timestamp: reference.timestamp,
        derivation: `Archived ${config.unit} observation · ${selectedObservation.observationId}`,
      })), "Evidence trace") : ""}
    </div>`;
    incidentReplayChart.querySelectorAll("[data-incident-point]").forEach((target) => {
      target.addEventListener("click", () => {
        incidentReplaySlider.value = target.dataset.incidentPoint;
        incidentReplayPosition = Number(target.dataset.incidentPoint);
        renderIncidentReplay();
      });
      target.addEventListener("pointerenter", () => showIncidentChartTooltip(target, points, config));
      target.addEventListener("focus", () => showIncidentChartTooltip(target, points, config));
    });
  }

  function showIncidentChartTooltip(target, points, config) {
    const pointIndex = Number(target.dataset.incidentPoint);
    const point = points[pointIndex];
    const observation = point?.[config.key];
    if (!point || !observation) return;
    const previous = points.slice(0, pointIndex).reverse()
      .map((item) => item[config.key])
      .find((item) => Number.isFinite(item?.value));
    const delta = previous ? observation.value - previous.value : null;
    const deltaLabel = delta === null
      ? "N/A"
      : `${delta > 0 ? "+" : delta < 0 ? "-" : ""}${config.display(Math.abs(delta))}`;
    chartTooltip.innerHTML = `<strong>${esc(config.display(observation.value))}</strong><span>${esc(point.timestamp)}</span><span>${esc(config.label)} · Δ ${esc(deltaLabel)}</span>`;
    chartTooltip.hidden = false;
    const bounds = target.getBoundingClientRect();
    chartTooltip.style.left = `${Math.max(8, Math.min(window.innerWidth - 230, bounds.left + bounds.width / 2))}px`;
    chartTooltip.style.top = `${Math.max(8, bounds.top - 70)}px`;
  }

  function renderIncidentReplay() {
    const incident = incidentRecords().find((item) => item.incidentId === selectedIncidentId);
    if (!incident) return;
    const points = incidentTimeline(incident);
    if (!points.length) return;
    incidentReplayPanel.hidden = false;
    incidentReplayPosition = Math.max(0, Math.min(incidentReplayPosition, points.length - 1));
    incidentReplaySlider.max = String(points.length - 1);
    incidentReplaySlider.value = String(incidentReplayPosition);
    const point = points[incidentReplayPosition];
    const status = incidentLifecycleAt(incident, point.timestamp);
    incidentReplayStatus.textContent = status;
    incidentReplayStatus.className = `badge${status === "PRE-INCIDENT" ? "" : ` ${incidentStatusClass(status)}`}`;
    document.querySelector("#incident-scrubber-position").textContent =
      `${incidentReplayPosition + 1} / ${points.length} · ${formatIncidentTime(point.timestamp)}`;
    incidentReplaySummary.innerHTML = `<strong>${esc(incident.symbol || incident.tokenMint)}</strong> · Detected ${esc(formatIncidentTime(incident.detectedAt))} · Original EXIT ${esc(incident.confirmedAt ? formatIncidentTime(incident.confirmedAt) : "not confirmed")} · ${esc(Date.parse(point.timestamp) < Date.parse(incident.detectedAt) ? "Before detection" : `Replay state ${status}`)}.`;
    incidentReplayMetrics.innerHTML = `${replayMetricTabs(activeReplayMetric, "incident")}
      <p class="incident-threshold-note">Threshold at detection: ${esc(incidentMetricConfig[activeReplayMetric].threshold(incident))}. This replay shows archived observations only; it does not recalculate the verdict.</p>`;
    renderIncidentChart(incident, points, incidentReplayPosition, activeReplayMetric);
  }

  function selectIncidentForReplay(incidentId) {
    const incident = archivedIncidents().find((item) => item.incidentId === incidentId);
    if (!incident) return;
    selectedIncidentId = incidentId;
    const points = incidentTimeline(incident);
    const detectionIndex = points.findIndex((point) =>
      Date.parse(point.timestamp) >= Date.parse(incident.detectedAt)
    );
    incidentReplayPosition = detectionIndex < 0 ? points.length - 1 : detectionIndex;
    incidentReplayPanel.hidden = false;
    setViewMode("incident-replay");
    renderIncidentReplay();
    incidentReplayPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function showTooltip(target, content, event) {
    chartTooltip.textContent = content;
    chartTooltip.hidden = false;
    const bounds = target.getBoundingClientRect();
    const left = event?.clientX ?? bounds.left + bounds.width / 2;
    const top = event?.clientY ?? bounds.top;
    chartTooltip.style.left = `${Math.max(8, Math.min(window.innerWidth - 340, left + 10))}px`;
    chartTooltip.style.top = `${Math.max(8, top - 62)}px`;
  }

  function showEvidencePreview(button, event) {
    const items = evidenceSets[Number(button.dataset.evidenceIndex)] ?? [];
    const panel = button.closest(".metric-panel, .incident-replay-panel");
    const caption = panel?.querySelector(".series-caption")?.textContent?.trim() ?? "Coverage not stated";
    const threshold = panel?.querySelector(".metric-subline, .incident-threshold-note")?.textContent?.trim() ?? "Configured threshold shown in incident details";
    showTooltip(button, `${items.length} evidence reference(s) · ${caption} · ${threshold}`, event);
  }

  document.addEventListener("pointerover", (event) => {
    const evidence = event.target.closest("[data-evidence-index]");
    if (evidence) {
      showEvidencePreview(evidence, event);
      return;
    }
    const chartTarget = event.target.closest("[data-chart-tooltip]");
    if (chartTarget) showTooltip(chartTarget, chartTarget.dataset.chartTooltip, event);
  });
  document.addEventListener("focusin", (event) => {
    const evidence = event.target.closest("[data-evidence-index]");
    if (evidence) {
      showEvidencePreview(evidence);
      return;
    }
    const chartTarget = event.target.closest("[data-chart-tooltip]");
    if (chartTarget) showTooltip(chartTarget, chartTarget.dataset.chartTooltip);
  });
  document.addEventListener("pointerout", (event) => {
    if (event.target.closest("[data-evidence-index], [data-chart-tooltip], [data-incident-point]")) {
      chartTooltip.hidden = true;
    }
  });
  document.addEventListener("focusout", (event) => {
    if (event.target.closest("[data-evidence-index], [data-chart-tooltip], [data-incident-point]")) {
      chartTooltip.hidden = true;
    }
  });

  liveTarget.addEventListener("click", (event) => {
    const inspectButton = event.target.closest("[data-inspect-mint]");
    if (inspectButton) {
      setExecutorMode("live-watchlist");
      executorMintSelect.value = inspectButton.dataset.inspectMint;
      renderLiveExecutorPreview();
      setActiveView("dry-run-gate");
      document.querySelector("#executor-title").scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
  });
  document.addEventListener("click", (event) => {
    const copyButton = event.target.closest("[data-copy-mint]");
    if (copyButton) {
      void copyMint(copyButton);
      return;
    }
    const traceButton = event.target.closest("[data-evidence-index]");
    if (traceButton) {
      openEvidence(Number(traceButton.dataset.evidenceIndex));
      return;
    }
    const logButton = event.target.closest("[data-engine-log]");
    if (logButton) {
      const log = engineLogSets[Number(logButton.dataset.engineLog)];
      if (log) {
        evidenceTitle.textContent = log.label;
        evidenceContent.innerHTML = `<pre class="payload-output">${esc(log.lines.join("\n"))}</pre>`;
        setActiveView("agent-report");
        evidenceDrawer.showModal();
      }
      return;
    }
    const evidenceButton = event.target.closest("[data-open-evidence]");
    if (evidenceButton) {
      openSelectedEvidence();
      return;
    }
    const watchRow = event.target.closest("[data-watch-mint]");
    if (watchRow) {
      executorMintSelect.value = watchRow.dataset.watchMint;
      setExecutorMode("live-watchlist");
      renderLiveExecutorPreview();
      renderTerminalDashboard();
    }
    const incidentButton = event.target.closest("[data-replay-incident]");
    if (incidentButton) {
      selectIncidentForReplay(incidentButton.dataset.replayIncident);
      return;
    }
    const metricTab = event.target.closest("[data-replay-metric]");
    if (metricTab) {
      activeReplayMetric = metricTab.dataset.replayMetric;
      if (metricTab.dataset.replayScope === "incident") renderIncidentReplay();
      else renderReplay();
    }
  });
  replayTarget.addEventListener("click", (event) => {
    const exitBadge = event.target.closest("[data-exit-position]");
    if (exitBadge) {
      showExitEvidence(Number(exitBadge.dataset.exitPosition));
      return;
    }
  });
  timelineTarget.addEventListener("click", (event) => {
    const exitBadge = event.target.closest("[data-exit-position]");
    if (exitBadge) {
      showExitEvidence(Number(exitBadge.dataset.exitPosition));
      return;
    }
    const row = event.target.closest("[data-position]");
    if (row) {
      slider.value = row.dataset.position;
      renderReplay();
    }
  });
  gateTarget.addEventListener("click", (event) => {
    const copyButton = event.target.closest("[data-copy-command]");
    if (copyButton) {
      const command = copyButton.dataset.copyCommand;
      const clipboard = window.navigator.clipboard;
      if (command && clipboard?.writeText) {
        clipboard.writeText(command).then(() => {
          copyButton.textContent = "Copied";
        }).catch(() => {
          copyButton.textContent = "Select command to copy";
        });
      } else {
        copyButton.textContent = "Select command to copy";
      }
      return;
    }
  });
  evidenceClose.addEventListener("click", () => evidenceDrawer.close());
  evidenceDrawer.addEventListener("click", (event) => {
    if (event.target === evidenceDrawer) evidenceDrawer.close();
  });
  evidenceDrawer.addEventListener("close", updateActiveNavigation);
  evidenceDrawer.addEventListener("cancel", () => {
    window.setTimeout(updateActiveNavigation, 0);
  });
  document.querySelectorAll(".terminal-sidebar [data-nav-view]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      setActiveView(link.dataset.navView);
    });
  });
  document.querySelector(".terminal-sidebar .brand").addEventListener("click", (event) => {
    event.preventDefault();
    setActiveView("dashboard");
  });
  const viewFromHash = () => {
    const candidate = window.location.hash.slice(1);
    return ["dashboard", "watchlist", "agent-report", "dry-run-gate", "evidence"].includes(candidate)
      ? candidate
      : "dashboard";
  };
  window.addEventListener("popstate", () => {
    setActiveView(viewFromHash(), { syncHash: false });
  });
  window.addEventListener("hashchange", () => {
    setActiveView(viewFromHash(), { syncHash: false });
  });
  document.querySelector("#judge-inspect-exit").addEventListener("click", inspectJudgeExitMint);
  document.querySelector("#judge-run-replay").addEventListener("click", () => startJudgeReplay("slow-rug"));
  quickstartCompare.addEventListener("click", () =>
    startJudgeReplay(scenarioSelect.value === "price-crash" ? "slow-rug" : "price-crash")
  );
  document.querySelector("#judge-open-evidence").addEventListener("click", openSelectedEvidence);
  let navigationFrame = 0;
  const scheduleNavigationUpdate = () => {
    if (navigationFrame) return;
    navigationFrame = window.requestAnimationFrame(() => {
      navigationFrame = 0;
      if (!evidenceDrawer.open) updateActiveNavigation();
    });
  };
  window.addEventListener("scroll", scheduleNavigationUpdate, { passive: true });
  window.addEventListener("resize", scheduleNavigationUpdate);
  scenarioSelect.addEventListener("change", () => {
    if (playbackTimer) {
      window.clearTimeout(playbackTimer);
      playbackTimer = undefined;
      playButton.textContent = "Play";
    }
    slider.value = "0";
    renderReplay();
  });
  previewModeButtons.forEach((button) => {
    button.addEventListener("click", () => setExecutorMode(button.dataset.previewMode));
  });
  viewModeButtons.forEach((button) => {
    button.addEventListener("click", () => setViewMode(button.dataset.viewMode));
  });
  incidentReplaySlider.addEventListener("input", () => {
    incidentReplayPosition = Number(incidentReplaySlider.value);
    renderIncidentReplay();
  });
  executorAccordion.addEventListener("toggle", () => {
    executorBackdrop.hidden = !executorAccordion.open;
    document.body.classList.toggle("gate-drawer-open", executorAccordion.open);
  });
  executorBackdrop.addEventListener("click", () => {
    executorAccordion.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && executorAccordion.open) {
      executorAccordion.open = false;
    }
  });
  executorMintSelect.addEventListener("change", () => {
    renderLiveExecutorPreview();
    renderTerminalDashboard();
    renderEvidenceInspector();
  });
  terminalSearch.addEventListener("input", () => {
    const query = terminalSearch.value.trim().toLocaleLowerCase();
    terminalSearchClear.hidden = !query;
    if (query && activeView !== "watchlist") setActiveView("watchlist");
    liveTarget.querySelectorAll(".token-card").forEach((card) => {
      const mint = card.dataset.searchMint?.toLocaleLowerCase() ?? "";
      const symbol = card.dataset.searchSymbol?.toLocaleLowerCase() ?? "";
      card.hidden = Boolean(query) && !mint.includes(query) && !symbol.includes(query);
    });
    document.querySelectorAll(".watchlist-row").forEach((row) => {
      const mint = row.dataset.watchMint?.toLocaleLowerCase() ?? "";
      const symbol = row.dataset.watchSymbol?.toLocaleLowerCase() ?? "";
      row.hidden = Boolean(query) && !mint.includes(query) && !symbol.includes(query);
    });
    trackedMintSearch.value = terminalSearch.value;
    renderPortfolio();
  });
  terminalSearchClear.addEventListener("click", () => {
    terminalSearch.value = "";
    terminalSearch.dispatchEvent(new window.Event("input", { bubbles: true }));
    terminalSearch.focus();
  });
  document.querySelector("#wallet-connect").addEventListener("click", async (event) => {
    const provider = window.phantom?.solana ?? window.solflare ?? window.solana;
    if (!provider?.connect) {
      setWalletStatus("No compatible Solana wallet detected (Phantom, Solflare, or window.solana).");
      return;
    }
    try {
      const result = await provider.connect();
      const address = result?.publicKey?.toString?.() ?? provider.publicKey?.toString?.();
      if (!address) {
        setWalletStatus("Wallet connected, but the provider returned no public address.");
        return;
      }
      connectedAddress = address;
      setWalletStatus(`Connected · ${address.slice(0, 4)}…${address.slice(-4)}. SPL balance unavailable: this static export has no configured RPC endpoint.`);
      event.currentTarget.textContent = `${address.slice(0, 4)}…${address.slice(-4)}`;
      renderTerminalDashboard();
    } catch (error) {
      setWalletStatus(`Wallet connection failed: ${error instanceof Error ? error.message : "provider error"}`);
    }
  });
  trackedMintSearch.addEventListener("input", () => {
    document.querySelector("#tracked-mint-search-clear").hidden = !trackedMintSearch.value.trim();
    renderPortfolio();
  });
  document.querySelector("#tracked-mint-search-clear").addEventListener("click", () => {
    trackedMintSearch.value = "";
    terminalSearch.value = "";
    terminalSearch.dispatchEvent(new window.Event("input", { bubbles: true }));
    trackedMintSearch.focus();
  });
  trackedMintResults.addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-portfolio-mint]");
    if (!checkbox) return;
    if (checkbox.checked) selectedPortfolioMints.add(checkbox.dataset.portfolioMint);
    else selectedPortfolioMints.delete(checkbox.dataset.portfolioMint);
    renderPortfolio();
  });
  slider.addEventListener("input", renderReplay);
  playButton.addEventListener("click", () => {
    if (playbackTimer) {
      window.clearTimeout(playbackTimer);
      playbackTimer = undefined;
      playButton.textContent = "Play";
      return;
    }
    const scenario = dataset?.replays?.[scenarioSelect.value];
    if (!scenario?.timeline?.length) return;
    if (Number(slider.value) >= scenario.timeline.length - 1) slider.value = "0";
    playButton.textContent = "Pause";
    const advance = () => {
      if (Number(slider.value) >= Number(slider.max)) {
        playbackTimer = undefined;
        playButton.textContent = "Play";
        return;
      }
      slider.value = String(Number(slider.value) + 1);
      renderReplay();
      const reachedExit = scenario.timeline[Number(slider.value)]?.verdict === "EXIT";
      playbackTimer = window.setTimeout(advance, reachedExit ? 1200 : 700);
    };
    playbackTimer = window.setTimeout(advance, 700);
  });

  renderLive();
  renderPortfolio();
  renderIncidentLedger();
  initializeExecutorPreview();
  setExecutorMode("live-watchlist");
  renderTerminalDashboard();
  loadNarrativeData().then((data) => {
    narrativeData = data;
    renderSelectedOverview(selectedToken());
  });
  renderReplay();
  const initialView = window.location.hash
    ? viewFromHash()
    : "dashboard";
  if (window.location.hash !== `#${initialView}`) {
    window.history.replaceState(null, "", `#${initialView}`);
  }
  setActiveView(initialView, { syncHash: false, scroll: false });
  updateActiveNavigation();
  refreshAge();
  setInterval(refreshAge, 60_000);
})();
