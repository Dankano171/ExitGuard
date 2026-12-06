(() => {
  "use strict";

  const dataset = window.EXITGUARD_DATA;
  const liveTarget = document.querySelector("#live-cards");
  const exportMeta = document.querySelector("#export-meta");
  const scenarioSelect = document.querySelector("#scenario-select");
  const slider = document.querySelector("#timeline-slider");
  const replayTarget = document.querySelector("#replay-view");
  const timelineTarget = document.querySelector("#timeline-list");
  const gateTarget = document.querySelector("#gate-list");
  const playButton = document.querySelector("#play-button");
  let playback;

  const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const signed = (value, unit = "%") => value === null || !Number.isFinite(value)
    ? "not available" : `${value > 0 ? "+" : ""}${value.toFixed(1)}${unit}`;
  const verdictClass = (verdict) => verdict.toLowerCase();
  const paramsText = (params) => Object.entries(params)
    .map(([name, value]) => `${name} ${value}`).join(", ") || "none";
  const factorEvidence = (evidence) => evidence.map((ref) =>
    `<li><strong>${esc(ref.metric)}: ${esc(ref.value === null ? "not available" : ref.value)}</strong><small>${esc(ref.endpoint)}<br>${esc(ref.timestamp)}<br>Query: ${esc(paramsText(ref.params))}</small></li>`,
  ).join("");

  function bar(name, value, thresholds, evidence, breached) {
    const metrics = typeof value === "object" && value !== null
      ? [value.change24hPct, value.change72hPct] : [value];
    const availableMetrics = metrics.filter(Number.isFinite);
    const thresholdMagnitude = Math.max(...Object.values(thresholds).map(Math.abs), 1);
    const ratio = availableMetrics.length
      ? Math.min(100, Math.max(...availableMetrics.map(Math.abs)) / thresholdMagnitude * 100)
      : 0;
    let metricText;
    let signalText;
    if (name === "Holders") {
      metricText = `Holders: ${signed(value.change24hPct)} in 24h, ${signed(value.change72hPct)} in 72h`;
      signalText = `(exit signal at ${signed(thresholds.change24hPct)} / ${signed(thresholds.change72hPct)})`;
    } else if (name === "Top-holder concentration") {
      metricText = `Top-holder concentration: ${signed(value, " pp")}`;
      signalText = `(exit signal at +${thresholds["Threshold (pp)"].toFixed(1)} pp)`;
    } else {
      metricText = `Pool liquidity: ${signed(value)}`;
      signalText = `(exit signal at ${signed(thresholds.Threshold)})`;
    }
    return `<div class="factor">
      <div class="factor-top"><span class="factor-name">${esc(`${metricText} ${signalText}`)}</span></div>
      <div class="bar-track" role="img" aria-label="${esc(`${name} metric compared with its exit signal`)}"><div class="bar-fill${breached ? " breached" : ""}" style="width:${ratio}%"></div></div>
      <details><summary>Evidence (${evidence.length})</summary><ul class="evidence-list">${factorEvidence(evidence) || "<li>Evidence is not available yet.</li>"}</ul></details>
    </div>`;
  }

  function coverageCopy(token) {
    const factors = token.coverage.factors;
    const entries = [
      ["Holders", factors.holderTrend],
      ["Concentration", factors.concentrationDrift],
      ["Liquidity", factors.liquidityDecay],
    ];
    const history = entries.map(([name, factor]) =>
      `${name}: ${factor.hours.toFixed(1)}h of ${factor.minimumHours.toFixed(0)}h needed`,
    ).join(" · ");
    const missing = token.verdict === "INSUFFICIENT_DATA" && token.coverage.reasons.length
      ? `<div class="missing-copy"><strong>Insufficient data:</strong><ul>${token.coverage.reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul></div>`
      : "";
    return `<p class="coverage-copy">History: ${history}</p>${missing}`;
  }

  function renderLive() {
    const summary = dataset?.liveSummary;
    const tokens = summary?.tokens ?? [];
    if (summary?.exportedAt) {
      const time = new Date(summary.exportedAt);
      exportMeta.textContent = `Exported at ${time.toLocaleString()}. Live cards show a local snapshot, not streaming data.`;
    }
    if (summary?.status === "no-live-data") {
      liveTarget.innerHTML = `<p class="empty-state"><strong>No live data yet.</strong><br>${esc(summary.message ?? "No restored poll snapshot cache was found.")}</p>`;
      return;
    }
    if (!tokens.length) {
      liveTarget.innerHTML = '<p class="empty-state">No watched tokens were exported. Add mints to watchlist.txt and run <code>npm run export-web</code>.</p>';
      return;
    }
    liveTarget.innerHTML = tokens.map((token) => {
      const factors = token.factors;
      return `<article class="token-card">
        <div class="token-head"><div><p class="eyebrow">WATCHED TOKEN</p><p class="mint">${esc(token.tokenAddress)}</p></div><span class="verdict ${verdictClass(token.verdict)}">${esc(token.verdict.replaceAll("_", " "))}</span></div>
        ${bar("Holders", factors.holderTrend, factors.holderTrend.thresholds, factors.holderTrend.evidence, factors.holderTrend.breached)}
        ${bar("Top-holder concentration", factors.concentrationDrift.changeTop10PctPoints, { "Threshold (pp)": factors.concentrationDrift.thresholdPctPoints }, factors.concentrationDrift.evidence, factors.concentrationDrift.breached)}
        ${bar("Pool liquidity", factors.liquidityDecay.changeReservePct, { Threshold: factors.liquidityDecay.thresholdPct }, factors.liquidityDecay.evidence, factors.liquidityDecay.breached)}
        ${coverageCopy(token)}
        <p class="source-note">Evaluated ${esc(token.evaluatedAt)} · CoinGecko / GeckoTerminal</p>
      </article>`;
    }).join("");
  }

  function factorBars(factors) {
    return [
      bar("Holders", factors.holderTrend, factors.holderTrend.thresholds, factors.holderTrend.evidence, factors.holderTrend.breached),
      bar("Top-holder concentration", factors.concentrationDrift.changeTop10PctPoints, { "Threshold (pp)": factors.concentrationDrift.thresholdPctPoints }, factors.concentrationDrift.evidence, factors.concentrationDrift.breached),
      bar("Pool liquidity", factors.liquidityDecay.changeReservePct, { Threshold: factors.liquidityDecay.thresholdPct }, factors.liquidityDecay.evidence, factors.liquidityDecay.breached),
    ].join("");
  }

  function renderGates(event) {
    const exitReached = event?.verdict === "EXIT";
    const gates = [
      ["Risk verdict is EXIT", exitReached, `Verdict: ${event?.verdict ?? "unavailable"}`],
      ["Mint holding confirmed (synthetic mock)", true, "Mock holding check: pass"],
      ["Trade size is within the $5 maximum", true, "Mock trade size: $1 · Maximum: $5"],
      ["Price impact is within the 3% maximum", true, "Mock price impact: 0.1% · Maximum: 3%"],
      ["Slippage is within the 300 bps maximum", true, "Mock slippage: 100 bps · Maximum: 300 bps"],
      ["Cooldown elapsed (synthetic state)", true, "Synthetic cooldown check: elapsed"],
      ["Daily trade limit not reached (synthetic state)", true, "Synthetic trades today: 0 · Maximum: 2"],
      ["STOP file absent (synthetic state)", true, "Synthetic STOP-file check: absent"],
      ["Live-send authorization enabled", false, "Live execution: disabled"],
    ];
    const timestamp = event?.timestamp ?? "synthetic timeline unavailable";
    gateTarget.innerHTML = gates.map(([label, passed, details]) =>
      `<li><span>${esc(label)}<details class="gate-details"><summary>Details</summary><small>synthetic:executor-preview · ${esc(timestamp)}<br>${esc(details)}</small></details></span><span class="gate-status${passed ? "" : " fail"}">${passed ? "PASS" : "FAIL — BLOCKED"}</span></li>`,
    ).join("");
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
    replayTarget.innerHTML = `<div class="section-heading"><div><span class="badge synthetic">SYNTHETIC</span><h3>${esc(scenario.id === "slow-rug" ? "Structural decline" : "Price shock only")}</h3></div><span class="verdict ${verdictClass(event.verdict)}">${esc(event.verdict.replaceAll("_", " "))}</span></div>
      <p>${esc(scenario.description)}</p><p class="replay-date">Timeline point: ${esc(event.timestamp)} · ${index + 1} of ${scenario.timeline.length}</p>
      ${factorBars(event.factors)}`;
    timelineTarget.innerHTML = scenario.timeline.map((point, position) =>
      `<div class="timeline-row${position === index ? " active" : ""}" data-position="${position}"><time>${esc(point.timestamp)}</time><span class="verdict ${verdictClass(point.verdict)}">${esc(point.verdict)}</span></div>`,
    ).join("");
    renderGates(scenario.timeline.find((point) => point.verdict === "EXIT") ?? event);
  }

  scenarioSelect.addEventListener("change", () => { slider.value = "0"; renderReplay(); });
  slider.addEventListener("input", renderReplay);
  timelineTarget.addEventListener("click", (event) => {
    const row = event.target.closest("[data-position]");
    if (row) { slider.value = row.dataset.position; renderReplay(); }
  });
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
})();
