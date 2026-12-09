(() => {
  "use strict";

  const validVerdicts = ["SAFE", "WATCH", "EXIT", "INSUFFICIENT_DATA"];

  function searchTrackedMints(tokens, query) {
    const rawQuery = String(query ?? "").trim();
    const normalized = rawQuery.toLocaleLowerCase();
    const fullMintAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(rawQuery);
    return (Array.isArray(tokens) ? tokens : []).filter((token) =>
      token && typeof token.tokenAddress === "string" &&
      (!normalized || (fullMintAddress
        ? token.tokenAddress === rawQuery
        : token.tokenAddress.toLocaleLowerCase().includes(normalized)))
    );
  }

  function defaultExecutorPreview(previews) {
    const available = Array.isArray(previews) ? previews : [];
    return available.find((preview) =>
      preview?.snapshotEvaluation?.verdict === "EXIT"
    ) ?? available.find((preview) =>
      preview?.snapshotEvaluation?.verdict === "WATCH"
    ) ?? available[0] ?? null;
  }

  function rollupPortfolio(tokens, selectedMints) {
    const selected = new Set(selectedMints);
    const counts = Object.fromEntries(validVerdicts.map((verdict) => [verdict, 0]));
    for (const token of Array.isArray(tokens) ? tokens : []) {
      if (selected.has(token?.tokenAddress) && validVerdicts.includes(token?.verdict)) {
        counts[token.verdict] += 1;
      }
    }
    return counts;
  }

  window.EXITGUARD_PORTFOLIO = Object.freeze({
    searchTrackedMints,
    rollupPortfolio,
    defaultExecutorPreview,
  });
})();
