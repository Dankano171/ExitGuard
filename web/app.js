(() => {
  "use strict";

  const dataset = window.EXITGUARD_DATA;
  const summary = dataset?.liveSummary;
  const liveTarget = document.querySelector("#live-cards");
  const exportMeta = document.querySelector("#export-meta");
  const statusExported = document.querySelector("#status-exported");
  const statusAge = document.querySelector("#status-age");
  const statusTokens = document.querySelector("#status-tokens");
  const statusRequests = document.querySelector("#status-requests");
  const requestCountWrap = document.querySelector("#request-count-wrap");
  const staleFlag = document.querySelector("#stale-flag");
  const evidenceDrawer = document.querySelector("#evidence-drawer");
  const evidenceContent = document.querySelector("#evidence-content");
  const evidenceClose = document.querySelector("#evidence-close");
  const evidenceTitle = document.querySelector("#evidence-title");
  const evidenceEyebrow = document.querySelector("#evidence-eyebrow");
  const scenarioSelect = document.querySelector("#scenario-select");
  const slider = document.querySelector("#timeline-slider");
  const scrubberPosition = document.querySelector("#scrubber-position");
  const replayChart = document.querySelector("#replay-chart");
  const replayTarget = document.querySelector("#replay-view");
  const timelineTarget = document.querySelector("#timeline-list");
  const gateTarget = document.querySelector("#gate-list");
  const dryRunLog = document.querySelector("#dry-run-log");
  const playButton = document.querySelector("#play-button");
  const evidenceSets = [];
  let playback;

  const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const signed = (value, unit = "%") => value === null || !Number.isFinite(value)
    ? "N/A" : `${value > 0 ? "+" : ""}${value.toFixed(1)}${unit}`;
  const verdictClass = (verdict) => verdict.toLowerCase();
  const paramsText = (params) => Object.entries(params ?? {})
    .map(([name, value]) => `${name}=${value}`).join(", ") || "none";
  const evidenceValue = (item) => item.parsedValue === null || item.parsedValue === undefined
    ? "N/A" : String(item.parsedValue);

  function evidenceButton(items, label = "Evidence") {
    const index = evidenceSets.push(items ?? []) - 1;
    return `<button class="evidence-button" type="button" data-evidence-index="${index}">${esc(label)}</button>`;
  }

  function renderEvidence(items) {
    if (!items.length) return '<p class="empty-state">No evidence references are available for this value.</p>';
    return items.map((item) => `<article class="evidence-item">
      <h3>${esc(item.metric ?? "Derived value")}: ${esc(evidenceValue(item))}</h3>
      <dl>
        <dt>Endpoint</dt><dd>${esc(item.endpoint)}</dd>
        <dt>Parameters</dt><dd>${esc(paramsText(item.params))}</dd>
        <dt>Fetched</dt><dd>${esc(item.timestamp)}</dd>
        <dt>Parsed value</dt><dd>${esc(evidenceValue(item))}</dd>
        <dt>Derivation</dt><dd class="derivation">${esc(item.derivation ?? "Parsed or computed value used by the risk report.")}</dd>
      </dl>
    </article>`).join("");
  }

  function openEvidence(index) {
    evidenceEyebrow.textContent = "DERIVED DATA TRACE";
    evidenceTitle.textContent = "Evidence";
    evidenceContent.innerHTML = renderEvidence(evidenceSets[index] ?? []);
    evidenceDrawer.showModal();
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
    evidenceEyebrow.textContent = "SYNTHETIC PAYLOAD";
    evidenceTitle.textContent = "Exit evidence";
    evidenceContent.innerHTML = `<span class="badge synthetic">SYNTHETIC</span><pre class="payload-output">${esc(JSON.stringify(payload, null, 2))}</pre>`;
    evidenceDrawer.showModal();
  }

  function sparkline(points, threshold, label) {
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
    const path = points.map((point, index) => `${index ? "L" : "M"}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ");
    const thresholdLine = Number.isFinite(threshold)
      ? `<line class="threshold-line" x1="0" x2="${width}" y1="${y(threshold).toFixed(1)}" y2="${y(threshold).toFixed(1)}"><title>Risk threshold</title></line>`
      : "";
    return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)} history sparkline">
      <line class="grid-line" x1="0" x2="${width}" y1="${height - padding}" y2="${height - padding}"></line>
      ${thresholdLine}<path class="series-line" d="${path}"></path>
    </svg>`;
  }

  function metricPanel({ title, value, status, evidence, chart, caption, subline, extraClass = "" }) {
    const unavailable = status === "UNAVAILABLE";
    return `<section class="metric-panel ${extraClass}">
      <div class="metric-heading"><h3>${esc(title)}</h3><span class="factor-value${unavailable ? " unavailable" : ""}">${esc(value)}</span></div>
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
    return `<div class="donut-wrap">
      <svg class="${classes}" viewBox="0 0 72 72" role="img" aria-label="${esc(title)}">
        <circle class="donut-track" cx="36" cy="36" r="${radius}"></circle>
        <circle class="donut-value" cx="36" cy="36" r="${radius}" stroke-dasharray="${dash.toFixed(2)} ${circumference.toFixed(2)}"></circle>
        <text class="donut-label" x="36" y="37">${available ? `${share.toFixed(0)}%` : "N/A"}</text>
      </svg>
      <div><span class="factor-value${available ? "" : " unavailable"}">${available ? `${share.toFixed(1)}% top-10 share` : "N/A — not comparable"}</span>
      <p class="metric-subline">Drift: ${esc(signed(factor.changeTop10PctPoints, " pp"))} · breach at +${factor.thresholdPctPoints.toFixed(1)} pp</p></div>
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
      const reason = factor.unavailableReason ?? "required comparable data is unavailable";
      const remainingText = remaining > 0
        ? `${remaining.toFixed(1)}h of history still needed`
        : "0.0h of coverage remaining; comparability is still required";
      return `${name}: ${reason} (${remainingText})`;
    });
    return `<p class="missing-line"><strong>Missing:</strong> ${esc(missing.join(" · "))}</p>`;
  }

  function renderLive() {
    const tokens = summary?.tokens ?? [];
    statusTokens.textContent = String(summary?.tokensWatched ?? tokens.length);
    if (summary?.exportedAt) {
      statusExported.dateTime = summary.exportedAt;
      statusExported.textContent = new Date(summary.exportedAt).toLocaleString();
    }
    if (Number.isSafeInteger(summary?.cumulativeRequests)) {
      requestCountWrap.hidden = false;
      statusRequests.textContent = String(summary.cumulativeRequests);
    }
    exportMeta.textContent = "Live cards are a snapshot of exported local history.";
    if (summary?.status === "no-live-data") {
      liveTarget.innerHTML = `<p class="empty-state"><strong>No live data yet.</strong><br>${esc(summary.message ?? "No local poll snapshot was exported.")}</p>`;
      return;
    }
    if (!tokens.length) {
      liveTarget.innerHTML = '<p class="empty-state">No watched tokens are available in this export.</p>';
      return;
    }
    liveTarget.innerHTML = tokens.map((token) => {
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
      return `<article class="token-card${token.verdict === "INSUFFICIENT_DATA" ? " insufficient" : ""}">
        <div class="token-head">
          <div class="token-name"><p class="eyebrow">SOLANA MINT</p><p class="mint">${esc(token.tokenAddress)}</p></div>
          <span class="verdict ${verdictClass(token.verdict)}">${esc(token.verdict.replaceAll("_", " "))}</span>
        </div>
        <div class="bento-grid">
          ${metricPanel({
            title: "Holders / 24h · 72h",
            value: `${signed(holder.change24hPct)} / ${signed(holder.change72hPct)}`,
            status: holder.status,
            evidence: [...holder.evidence, ...holderPoints.map((point) => point.evidence)],
            chart: sparkline(holderPoints, holderThreshold, "Holder count, last 72 hours"),
            caption: holderPoints.length ? `Holder count · ${holderPoints.length} samples · dashed line is a 72h threshold guide from first sample` : "Holder history unavailable",
            subline: `Risk thresholds ${signed(holder.thresholds.change24hPct)} / ${signed(holder.thresholds.change72hPct)}`,
          })}
          ${metricPanel({
            title: "Pinned-pool liquidity",
            value: signed(liquidity.changeReservePct),
            status: liquidity.status,
            evidence: [...liquidity.evidence, ...liquidityPoints.map((point) => point.evidence)],
            chart: sparkline(liquidityPoints, liquidityThreshold, "Pinned pool reserve in USD"),
            caption: liquidityPoints.length ? `USD reserve · ${liquidityPoints.length} samples · dashed line is a decay guide from first sample` : "Pinned-pool history unavailable",
            subline: `Risk threshold ${signed(liquidity.thresholdPct)}`,
          })}
          <section class="metric-panel concentration-panel">
            <div class="metric-heading"><h3>Top-holder concentration</h3><span class="factor-value${token.factors.concentrationDrift.status === "UNAVAILABLE" ? " unavailable" : ""}">${token.factors.concentrationDrift.status === "AVAILABLE" ? signed(token.factors.concentrationDrift.changeTop10PctPoints, " pp") : "UNAVAILABLE"}</span></div>
            ${donut(token)}
            <div class="metric-tools">${evidenceButton([...token.factors.concentrationDrift.evidence, ...(token.series.top10Share ?? []).map((point) => point.evidence)], "Evidence trace")}</div>
          </section>
        </div>
        ${missingLine(token)}
        <a class="card-attribution" href="https://www.coingecko.com/" target="_blank" rel="noreferrer">Data provided by CoinGecko / GeckoTerminal</a>
      </article>`;
    }).join("");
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

  function factorBars(factors) {
    return [
      replayFactor("Holders · 72h", factors.holderTrend.change72hPct, factors.holderTrend.thresholds.change72hPct, factors.holderTrend.evidence, factors.holderTrend.status, factors.holderTrend.breached),
      replayFactor("Concentration", factors.concentrationDrift.changeTop10PctPoints, factors.concentrationDrift.thresholdPctPoints, factors.concentrationDrift.evidence, factors.concentrationDrift.status, factors.concentrationDrift.breached),
      replayFactor("Liquidity", factors.liquidityDecay.changeReservePct, factors.liquidityDecay.thresholdPct, factors.liquidityDecay.evidence, factors.liquidityDecay.status, factors.liquidityDecay.breached),
    ].join("");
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
        unit: "%",
      },
      {
        key: "concentrationDrift",
        label: "Top-10 concentration drift",
        color: "concentration",
        value: (event) => event.factors.concentrationDrift.changeTop10PctPoints,
        threshold: timeline[0]?.factors.concentrationDrift.thresholdPctPoints,
        unit: " pp",
      },
      {
        key: "liquidityDecay",
        label: "Pinned-pool reserve change",
        color: "liquidity",
        value: (event) => event.factors.liquidityDecay.changeReservePct,
        threshold: timeline[0]?.factors.liquidityDecay.thresholdPct,
        unit: "%",
      },
    ];
  }

  function renderAreaChart(scenario, selectedIndex) {
    const timeline = scenario.timeline;
    const width = 900;
    const height = 328;
    const left = 185;
    const right = 18;
    const top = 10;
    const laneHeight = 96;
    const plotWidth = width - left - right;
    const exitIndex = timeline.findIndex((event) => event.verdict === "EXIT");
    const x = (index) => left + (timeline.length <= 1 ? 0 : index * plotWidth / (timeline.length - 1));
    const lanes = replaySeries(scenario).map((series, laneIndex) => {
      const laneTop = top + laneIndex * laneHeight;
      const plotTop = laneTop + 20;
      const plotBottom = laneTop + laneHeight - 8;
      const values = timeline.map((event) => {
        const factor = event.factors[series.key];
        const value = series.value(event);
        return factor.status === "AVAILABLE" && Number.isFinite(value) ? value : null;
      });
      const finiteValues = [...values.filter(Number.isFinite), series.threshold, 0].filter(Number.isFinite);
      if (!finiteValues.length) {
        return `<g><text class="replay-svg-label" x="8" y="${laneTop + 42}">${esc(series.label)}</text><text class="replay-svg-muted" x="${left}" y="${laneTop + 48}">UNAVAILABLE</text></g>`;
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
      const areaPath = samples.length
        ? `${linePath} L${samples.at(-1).x.toFixed(1)},${y(0).toFixed(1)} L${samples[0].x.toFixed(1)},${y(0).toFixed(1)} Z`
        : "";
      const selectedValue = values[selectedIndex];
      const selectedDot = selectedValue === null
        ? ""
        : `<circle class="replay-selected-dot ${series.color}" cx="${x(selectedIndex).toFixed(1)}" cy="${y(selectedValue).toFixed(1)}" r="4"></circle>`;
      return `<g class="replay-lane ${series.color}">
        <text class="replay-svg-label" x="8" y="${laneTop + 38}">${esc(series.label)}</text>
        <text class="replay-svg-muted" x="8" y="${laneTop + 57}">threshold ${Number(series.threshold).toFixed(1)}${esc(series.unit)}</text>
        <line class="replay-zero-line" x1="${left}" x2="${width - right}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"></line>
        <line class="replay-threshold-line" x1="${left}" x2="${width - right}" y1="${y(series.threshold).toFixed(1)}" y2="${y(series.threshold).toFixed(1)}"></line>
        <path class="replay-area" d="${areaPath}"></path>
        <path class="replay-series-line" d="${linePath}"></path>
        ${selectedDot}
      </g>`;
    }).join("");
    const exitMarker = exitIndex >= 0
      ? `<line class="replay-exit-marker" x1="${x(exitIndex).toFixed(1)}" x2="${x(exitIndex).toFixed(1)}" y1="${top}" y2="${top + laneHeight * 3 - 10}"><title>SYNTHETIC EXIT point</title></line>
         <text class="replay-exit-label" x="${Math.min(x(exitIndex) + 5, width - 58).toFixed(1)}" y="15">EXIT</text>`
      : "";
    const scrubMarker = `<line class="replay-scrub-marker" x1="${x(selectedIndex).toFixed(1)}" x2="${x(selectedIndex).toFixed(1)}" y1="${top}" y2="${top + laneHeight * 3 - 10}"></line>`;
    const first = esc(timeline[0]?.timestamp ?? "");
    const last = esc(timeline.at(-1)?.timestamp ?? "");
    replayChart.innerHTML = `<svg class="replay-area-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="SYNTHETIC replay factor area chart with configured threshold lines">
      ${lanes}${exitMarker}${scrubMarker}
      <text class="replay-axis-label" x="${left}" y="${height - 5}">${first}</text>
      <text class="replay-axis-label" text-anchor="end" x="${width - right}" y="${height - 5}">${last}</text>
    </svg>`;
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
      { label: "Risk verdict", passed: event?.verdict === "EXIT", equation: `${event?.verdict ?? "UNAVAILABLE"} = EXIT` },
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
    const gates = syntheticGateResults(event);
    const timestamp = event?.timestamp ?? "synthetic timeline unavailable";
    gateTarget.innerHTML = gates.map((gate) => `<li class="gate-item${gate.locked ? " locked-gate" : ""}${gate.passed ? "" : " gate-failed"}">
      <span class="gate-indicator" aria-hidden="true">${gate.passed ? "✓" : "×"}</span>
      <div class="gate-copy"><strong>${esc(gate.label)}</strong><span class="synthetic-equation">SYNTHETIC · ${esc(gate.equation)}</span>
      <small>Checked at ${esc(timestamp)}</small></div>
      ${gate.locked ? `<div class="vault-frame" aria-label="Live send locked"><svg viewBox="0 0 48 48" role="img" aria-label="Locked vault"><path class="vault-shackle" d="M14 21v-7a10 10 0 0 1 20 0v7"></path><rect class="vault-body" x="8" y="20" width="32" height="24" rx="4"></rect><circle class="vault-keyhole" cx="24" cy="30" r="3"></circle><path class="vault-keyhole-stem" d="M24 33v5"></path></svg><span>LOCKED</span></div>` : `<span class="gate-status${gate.passed ? "" : " fail"}">${gate.passed ? "PASS" : "BLOCKED"}</span>`}
    </li>`).join("");
    dryRunLog.textContent = [
      "SYNTHETIC DRY-RUN · no wallet, network, signing, or send",
      `Replay point: ${timestamp}`,
      ...gates.map((gate) => `${gate.passed ? "[PASS]" : "[BLOCK]"} SYNTHETIC · ${gate.label}: ${gate.equation}`),
      "RESULT · live transaction not sent",
    ].join("\n");
  }

  function renderReplay() {
    const scenario = dataset?.replays?.[scenarioSelect.value];
    if (!scenario?.timeline?.length) {
      replayTarget.innerHTML = '<p class="empty-state">Replay data unavailable. Run <code>npm run export-web</code>.</p>';
      return;
    }
    slider.max = String(scenario.timeline.length - 1);
    slider.value = String(Math.min(Number(slider.value), scenario.timeline.length - 1));
    const index = Number(slider.value);
    const event = scenario.timeline[index];
    const exitEvent = scenario.timeline.find((point) => point.verdict === "EXIT");
    const verdictBadge = event.verdict === "EXIT"
      ? `<button type="button" class="verdict exit exit-evidence" data-exit-position="${index}" aria-label="Open SYNTHETIC EXIT evidence">EXIT · EVIDENCE</button>`
      : `<span class="verdict ${verdictClass(event.verdict)}">${esc(event.verdict.replaceAll("_", " "))}</span>`;
    scrubberPosition.textContent = `${index + 1} / ${scenario.timeline.length} · ${event.timestamp}`;
    renderAreaChart(scenario, index);
    replayTarget.innerHTML = `<div class="section-heading"><div><span class="badge synthetic">SYNTHETIC</span><h3>${esc(scenario.id === "slow-rug" ? "Structural decline" : "Price shock only")}</h3></div>${verdictBadge}</div>
      <p>${esc(scenario.description)}</p>
      <p class="replay-date mono">Timeline point: ${esc(event.timestamp)} · ${index + 1} of ${scenario.timeline.length}</p>
      ${scenario.id === "price-crash" && !exitEvent ? '<p class="no-exit-callout">NO EXIT — price crash alone does not trigger a structural exit.</p>' : ""}
      ${factorBars(event.factors)}`;
    timelineTarget.innerHTML = scenario.timeline.map((point, position) => {
      const badge = point.verdict === "EXIT"
        ? `<button class="verdict exit exit-evidence" type="button" data-exit-position="${position}">EXIT</button>`
        : `<span class="verdict ${verdictClass(point.verdict)}">${esc(point.verdict)}</span>`;
      return `<div class="timeline-row${position === index ? " active" : ""}" data-position="${position}"><time>${esc(point.timestamp)}</time>${badge}</div>`;
    }).join("");
    renderGates(event);
  }

  function refreshAge() {
    if (!summary?.dataAsOf) {
      statusAge.textContent = "Unavailable";
      staleFlag.hidden = true;
      return;
    }
    const ageMs = Math.max(0, Date.now() - Date.parse(summary.dataAsOf));
    const hours = Math.floor(ageMs / 3_600_000);
    const minutes = Math.floor((ageMs % 3_600_000) / 60_000);
    statusAge.textContent = `${hours}h ${minutes}m`;
    staleFlag.hidden = ageMs <= 2 * 3_600_000;
  }

  function showExitEvidence(position) {
    const scenario = dataset?.replays?.[scenarioSelect.value];
    const event = scenario?.timeline?.[position];
    if (!scenario || event?.verdict !== "EXIT") return;
    slider.value = String(position);
    renderReplay();
    openSyntheticPayload(scenario, event);
  }

  liveTarget.addEventListener("click", (event) => {
    const button = event.target.closest("[data-evidence-index]");
    if (button) openEvidence(Number(button.dataset.evidenceIndex));
  });
  replayTarget.addEventListener("click", (event) => {
    const exitBadge = event.target.closest("[data-exit-position]");
    if (exitBadge) {
      showExitEvidence(Number(exitBadge.dataset.exitPosition));
      return;
    }
    const button = event.target.closest("[data-evidence-index]");
    if (button) openEvidence(Number(button.dataset.evidenceIndex));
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
    const button = event.target.closest("[data-evidence-index]");
    if (button) openEvidence(Number(button.dataset.evidenceIndex));
  });
  evidenceClose.addEventListener("click", () => evidenceDrawer.close());
  evidenceDrawer.addEventListener("click", (event) => {
    if (event.target === evidenceDrawer) evidenceDrawer.close();
  });
  scenarioSelect.addEventListener("change", () => { slider.value = "0"; renderReplay(); });
  slider.addEventListener("input", renderReplay);
  playButton.addEventListener("click", () => {
    if (playback) {
      clearInterval(playback);
      playback = undefined;
      playButton.textContent = "Play";
      return;
    }
    const scenario = dataset?.replays?.[scenarioSelect.value];
    if (!scenario?.timeline?.length) return;
    if (Number(slider.value) >= scenario.timeline.length - 1) slider.value = "0";
    playButton.textContent = "Pause";
    playback = setInterval(() => {
      if (Number(slider.value) >= Number(slider.max)) {
        clearInterval(playback);
        playback = undefined;
        playButton.textContent = "Play";
        return;
      }
      slider.value = String(Number(slider.value) + 1);
      renderReplay();
    }, 850);
  });

  renderLive();
  renderReplay();
  refreshAge();
  setInterval(refreshAge, 60_000);
})();
