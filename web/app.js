(() => {
  "use strict";

  const dataset = window.EXITGUARD_DATA;
  const liveTarget = document.querySelector("#live-cards");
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
  const number = (value, unit = "%", digits = 1) => value === null || !Number.isFinite(value)
    ? "Not available" : `${value.toFixed(digits)}${unit}`;
  const verdictClass = (verdict) => verdict.toLowerCase();
  const factorEvidence = (factor) => factor.evidence.map((ref) =>
    `<li><strong>${esc(ref.metric)}: ${esc(ref.value === null ? "Not available" : ref.value)}</strong><small>${esc(ref.endpoint)}<br>${esc(ref.timestamp)}<br>params: ${esc(JSON.stringify(ref.params))}</small></li>`,
  ).join("");

  function bar(name, value, thresholds, evidence, breached) {
    const metrics = typeof value === "object" && value !== null
      ? [value.change24hPct, value.change72hPct] : [value];
    const thresholdMagnitude = Math.max(...Object.values(thresholds).map(Math.abs), 1);
    const ratio = metrics.every((metric) => metric === null)
      ? 0
      : Math.min(100, Math.max(...metrics.filter(Number.isFinite).map(Math.abs)) / thresholdMagnitude * 100);
    const metricText = name === "Holder trend"
      ? `24h ${number(value.change24hPct)} · 72h ${number(value.change72hPct)}`
      : number(value, name === "Top-holder concentration" ? " pp" : "%");
    const thresholdText = Object.entries(thresholds)
      .map(([label, threshold]) =>
        `${label}: ${number(threshold, label.includes("(pp)") ? " pp" : "%")}`,
      ).join(" · ");
    return `<div class="factor">
      <div class="factor-top"><span class="factor-name">${esc(name)}</span><span class="factor-value">${esc(metricText)} / ${esc(thresholdText)}</span></div>
      <div class="bar-track" role="img" aria-label="${esc(name)} value against threshold"><div class="bar-fill${breached ? " breached" : ""}" style="width:${ratio}%"></div></div>
      <details><summary>Evidence (${evidence.length})</summary><ul class="evidence-list">${factorEvidence({ evidence }) || "<li>Evidence is not available yet.</li>"}</ul></details>
    </div>`;
  }

  function renderLive() {
    const tokens = dataset?.liveSummary ?? [];
    if (!tokens.length) {
      liveTarget.innerHTML = '<p class="empty-state">No watched tokens were exported. Add mints to watchlist.txt and run <code>npm run export-web</code>.</p>';
      return;
    }
    liveTarget.innerHTML = tokens.map((token) => {
      const factors = token.factors;
      return `<article class="token-card">
        <div class="token-head"><div><p class="eyebrow">WATCHED TOKEN</p><p class="mint">${esc(token.tokenAddress)}</p></div><span class="verdict ${verdictClass(token.verdict)}">${esc(token.verdict.replaceAll("_", " "))}</span></div>
        ${bar("Holder trend", factors.holderTrend, factors.holderTrend.thresholds, factors.holderTrend.evidence, factors.holderTrend.breached)}
        ${bar("Top-holder concentration", factors.concentrationDrift.changeTop10PctPoints, { "Threshold (pp)": factors.concentrationDrift.thresholdPctPoints }, factors.concentrationDrift.evidence, factors.concentrationDrift.breached)}
        ${bar("Pool liquidity", factors.liquidityDecay.changeReservePct, { "Threshold": factors.liquidityDecay.thresholdPct }, factors.liquidityDecay.evidence, factors.liquidityDecay.breached)}
        <div class="coverage">${Object.entries(token.coverageHours).map(([name, hours]) =>
          `<span class="coverage-chip">${esc(name.replace(/([A-Z])/g, " $1"))}: ${hours.toFixed(1)} evidence-backed hours</span>`,
        ).join("")}</div>
        <p class="source-note">Evaluated ${esc(token.evaluatedAt)} · CoinGecko / GeckoTerminal</p>
      </article>`;
    }).join("");
  }

  function factorBars(factors) {
    return [
      bar("Holder trend", factors.holderTrend, factors.holderTrend.thresholds, factors.holderTrend.evidence, factors.holderTrend.breached),
      bar("Top-holder concentration", factors.concentrationDrift.changeTop10PctPoints, { "Threshold (pp)": factors.concentrationDrift.thresholdPctPoints }, factors.concentrationDrift.evidence, factors.concentrationDrift.breached),
      bar("Pool liquidity", factors.liquidityDecay.changeReservePct, { "Threshold": factors.liquidityDecay.thresholdPct }, factors.liquidityDecay.evidence, factors.liquidityDecay.breached),
    ].join("");
  }

  function renderGates(event) {
    const exitReached = event?.verdict === "EXIT";
    const gates = [
      ["Risk verdict is EXIT", exitReached, { verdict: event?.verdict ?? "unavailable" }],
      ["Mint holding confirmed (synthetic mock)", true, { holding: "true" }],
      ["Trade size $1 ≤ $5 maximum (synthetic quote)", true, { tradeSizeUsd: "1", maxTradeUsd: "5" }],
      ["Impact 0.1% ≤ 3% maximum (synthetic quote)", true, { impactPct: "0.1", maxImpactPct: "3" }],
      ["Slippage 100 bps ≤ 300 bps maximum (synthetic quote)", true, { slippageBps: "100", maxSlippageBps: "300" }],
      ["Cooldown elapsed (synthetic state)", true, { cooldownElapsed: "true" }],
      ["Daily trade limit not reached (synthetic state)", true, { dailyTrades: "0", maxTradesPerDay: "2" }],
      ["STOP file absent (synthetic state)", true, { stopFilePresent: "false" }],
      ["Live-send authorization enabled", false, { executeLive: "false" }],
    ];
    const scenarioId = scenarioSelect.value;
    const timestamp = event?.timestamp ?? "synthetic timeline unavailable";
    gateTarget.innerHTML = gates.map(([label, passed, values]) =>
      `<li><span>${esc(label)}<small class="gate-evidence">synthetic:executor-preview · ${esc(timestamp)} · params: ${esc(JSON.stringify({ scenario: scenarioId, mode: "dry-run", ...values }))}</small></span><span class="gate-status${passed ? "" : " fail"}">${passed ? "PASS" : "FAIL — BLOCKED"}</span></li>`,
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
