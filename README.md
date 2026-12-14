# ExitGuard

**A stop-loss watches price. ExitGuard watches structure.**

ExitGuard detects deterioration in Solana token positions, traces every deterministic verdict to on-chain observations, and keeps live execution locked behind an explicit safety gate.

[Live Dashboard](https://dankano171.github.io/ExitGuard/) · [Repository](https://github.com/abdulautomates-dev/ExitGuard) · [Demo Video](https://youtu.be/emSTfhYCul4?si=ON-c-h1aYsadmRht) · [Telegram Alerts](https://t.me/exitguard_alerts)

![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6)
![Node](https://img.shields.io/badge/Node.js-20+-339933)
![Tests](https://img.shields.io/badge/tests-196%20passing-4C1)
![Execution](https://img.shields.io/badge/execution-dry--run%20by%20default-orange)

---

## Product overview

Price-based monitoring is late. A Solana token can decline sharply after holders leave, top wallets become more concentrated, or liquidity leaves the pinned pool. ExitGuard watches those three structural signals continuously and turns sufficient comparable evidence into a deterministic verdict.

The system does not use an LLM to decide risk or authorize a trade:

- **CoinGecko / GeckoTerminal data** supplies historical holder, top-holder, and pool observations.
- **The deterministic engine** evaluates coverage, thresholds, breach counts, and cohort turnover.
- **The evidence layer** retains key-free endpoint parameters, fetch timestamps, parsed values, JSON pointers, and derivations.
- **The explainer** can phrase a post-verdict note only from fixed structured facts.
- **Jupiter and Solana RPC** support unsigned quote/build and simulation previews.
- **Live sending** is disabled unless every execution guard passes and live mode is explicitly enabled.

## What ExitGuard monitors

The active policy is [`config/policy.json`](config/policy.json). It uses a 72-hour comparison window and the following thresholds.

| Indicator | Comparison window | Exact condition | Policy threshold |
|---|---:|---|---:|
| Holder attrition | 24 hours | Latest holder count versus an anchor within 12 hours of the 24-hour point | `<= -10%` |
| Holder attrition | 72 hours | Latest holder count versus an anchor within 12 hours of the 72-hour point | `<= -20%` |
| Top-10 concentration | 72 hours | Change in share held by the same eligible 10-wallet cohort | `>= +5 percentage points` |
| Pinned-pool liquidity | 72 hours | Latest reserve against the earliest reserve in the comparable pool history | `<= -20%` |

Availability and coverage are separate from breach status:

- Holder data requires at least 72 hours of stored history and usable 24-hour and 72-hour comparison anchors.
- Concentration and pinned-pool data require at least 24 hours and at least two comparable snapshots.
- Two factors must be available for the risk engine to issue a structural verdict.
- Concentration is unavailable if the latest top-holder response cannot be matched to the same eligible cohort.
- Liquidity is evaluated only for the latest persisted pinned-pool address.

The engine includes a cohort-turnover rule. If pinned-pool liquidity breaches and at least five top-10 wallets depart while net share leaving the top 10 reaches at least 2.0 percentage points, concentration can be marked breached during that liquidity decay even if raw top-10 share does not rise by 5 points.

## How it works

```mermaid
flowchart LR
    A[GitHub Actions poll] --> B[CoinGecko or GeckoTerminal endpoints]
    B --> C[Append-only snapshot history]
    C --> D[Deterministic risk engine]
    D --> E[SAFE, WATCH, EXIT, or INSUFFICIENT_DATA]
    E --> F[Evidence projection and Incident Ledger]
    F --> G[Static dashboard export]
    E --> H[Post-verdict facts only]
    H --> I[Validated optional evidence note]
    E --> J[Jupiter order and build preview]
    J --> K[Solana RPC simulateTransaction]
    K --> L[Execution gates]
    L -->|Live explicitly enabled and every guard passes| M[Live-send path]
    L -->|Default| N[Locked or dry-run]
```

The scheduled poller first refreshes candidate and watchlist mints, persists snapshots and pool pins, evaluates the risk report, records incident lifecycle transitions, exports static JSON, optionally validates an explainer, and publishes `web/` to GitHub Pages. Polling and static deployment do not run browser-side API calls.

## Risk engine

The verdict is calculated in [`src/risk/engine.ts`](src/risk/engine.ts), not by the explainer or UI.

| Verdict | Exact rule |
|---|---|
| `EXIT` | At least two available factors are breached |
| `WATCH` | Exactly one available factor is breached |
| `SAFE` | At least two factors are available and no factor breaches |
| `INSUFFICIENT_DATA` | Fewer than two factors are available/comparable |

Available breached factors contribute evidence-weighted score points: holder 40, concentration 30, and liquidity 30. The score is exported for inspection; the current verdict rules depend on factor availability and breach count rather than a separate score threshold.

The engine filters out unavailable factors instead of substituting values. Missing holder anchors, missing top-holder members, a short time span, or missing pinned-pool history are reported as explicit coverage gaps. Token price is accepted as an evidence field but never participates in scoring or verdict calculation.

## Evidence and provenance

[`src/evidence/evidence.ts`](src/evidence/evidence.ts) defines the evidence record attached to displayed and derived values:

- `endpoint`
- key-free `paramsWithoutKey`
- `fetchedAt`
- parsed or derived `value`
- `rawValue`
- JSON-pointer `jsonPointer`
- a derivation or pointer for derived values

The static dashboard uses the projected report and incident records in [`src/web/export.ts`](src/web/export.ts). Raw response bodies are not exported. Static JSON exposes the endpoint, key-free parameters, timestamps, parsed values, and derived observations needed to inspect a claim, while preserving the credential boundary.

The [Evidence view](https://dankano171.github.io/ExitGuard/#evidence) inspects selected-mint traces. Evidence traces are also available from token cards and incident replay controls.

Endpoint and parameter details are maintained in [`docs/ENDPOINTS.md`](docs/ENDPOINTS.md), while [`docs/RISK-POLICY.md`](docs/RISK-POLICY.md) summarizes the availability and verdict rules.

## CoinGecko polling and request handling

The one-shot poller is [`scripts/poll-once.ts`](scripts/poll-once.ts), backed by [`src/poller/poll-once.ts`](src/poller/poll-once.ts). A separate tiered poller in [`src/poller/poller.ts`](src/poller/poller.ts) implements 30-minute holder/top-holder intervals and 5-minute liquidity intervals for local cycle use.

| Purpose | Endpoint | Parameters |
|---|---|---|
| Holder history | `/onchain/networks/solana/tokens/{mint}/holders_chart` | `days=7` |
| Top holders | `/onchain/networks/solana/tokens/{mint}/top_holders` | `holders=40` |
| Pool discovery | `/onchain/networks/solana/tokens/{mint}/pools` | `page=1..10` |
| Pinned-pool state | `/onchain/networks/solana/pools/{pool}` | `include_composition=true` |

The poller caches successful CoinGecko responses in the client and persists snapshots, poll state, pinned pool addresses, and a monthly/request counter. The candidate universe can contain four addresses from [`watchlist.txt`](watchlist.txt) plus up to 16 megafilter candidates. Candidate discovery and poll budgets are separate; poll health reports tracked, polled, partial/failed, and warming counts instead of presenting partial coverage as complete.

The one-shot pool discovery:

- accepts pool pages without valid USD reserve values as unusable entries rather than rejecting the whole response;
- searches at most ten 20-pool pages;
- pins the highest observed reserve among usable pools;
- persists successful pins across runs;
- records incomplete discovery, null-liquidity, HTTP, network, and request-budget errors as explicit poll categories.

The GitHub Actions poll run sets a 133-request run cap and a 100,000-request monthly credit cap. Individual per-mint budgets divide the remaining run allowance so early mints cannot consume the entire pool, and unpolled or failed mints remain visible as explicit poll states.

## Persistent Incident Ledger

[`src/incident-ledger.ts`](src/incident-ledger.ts) persists incidents independently under `.exitguard/incidents.json`. It creates a SHA-256 incident ID from mint and original detection timestamp and archives compact holder, top-10, and pinned-pool observations for replay.

The verified lifecycle states are:

- `DETECTED`: a mint entered `WATCH`.
- `CONFIRMED`: the active incident later entered `EXIT`; `confirmedAt` records the original transition.
- `RECOVERED`: the mint returned to `SAFE`; `resolvedAt` records recovery.

Repeated polls update active archive observations without creating duplicate incidents. Recovered records preserve original confirmation evidence and archived observations. The dashboard exports the ledger newest/active first and offers replay from the archived series.

The ledger state is not populated by synthetic replay scenarios. Synthetic replay is separate from real snapshot and incident history.

## Agent Report and optional evidence explainer

The dashboard's Agent Report is an evidence-backed triage view, not an independent risk decision.

The deterministic verdict is final before [`src/explain/facts.ts`](src/explain/facts.ts) builds structured facts. A fact set contains:

- a verdict fact;
- holder 24-hour and 72-hour facts;
- concentration drift facts;
- liquidity reserve facts;
- data-quality facts;
- optional cohort-turnover facts.

Facts use fixed IDs such as `F1` and `F2`. The model receives those facts and a shortened mint form, never names or symbols. [`src/explain/gemini.ts`](src/explain/gemini.ts) implements the Gemini adapter with a JSON schema, a 20-second timeout, and one retry on 429 or 5xx responses.

The model may only write the three plain-language fields `summary`, `unknowns`, and `nearThresholds`. [`src/explain/validator.ts`](src/explain/validator.ts) enforces nine checks:

1. exact JSON keys;
2. known fact placeholders;
3. no digits outside placeholders;
4. no prohibited advice, prediction, or cause language;
5. field length limits;
6. verdict placeholder in the summary;
7. no plain-text verdict restatement;
8. every sentence grounded in a placeholder;
9. factor-specific claims linked to the correct fact.

Code substitutes placeholders with formatted values and units after validation. Invalid output falls back rather than changing a verdict. Cached facts avoid repeated model calls, and the CI queue prioritizes `EXIT`, then `WATCH`, then changed mints under a six-call cap.

The [live narratives JSON](https://dankano171.github.io/ExitGuard/data/narratives.json), when present, exposes validated entries and fallbacks. A Telegram alert can attach a passing summary to a newly transitioned `EXIT` mint; the deterministic alert remains available if the narrative file is missing or invalid.

## Solana integration and execution boundaries

Tracked assets are Solana mint addresses. [`src/exec/jupiter.ts`](src/exec/jupiter.ts) constructs Jupiter Swap V2:

- `/swap/v2/order` for a quote;
- `/swap/v2/build` for an unsigned versioned transaction;
- transaction limits and route information;
- optional account-count retry for oversized transactions.

[`src/exec/simulate-live.ts`](src/exec/simulate-live.ts) uses a read-only token balance, clamps a requested trade to `MAX_TRADE_USD`, and calls Solana RPC `simulateTransaction` with an unsigned transaction. The public-holder watchlist and replay previews are simulations.

When a real execution path is eventually enabled, [`src/exec/report.ts`](src/exec/report.ts) hashes the serialized evidence and can include a compact SPL Memo record using the Memo program. Live sending is implemented behind the gate in [`src/exec/execute.ts`](src/exec/execute.ts), but this repository is configured and documented for simulation/dry-run operation.

[`src/exec/guards.ts`](src/exec/guards.ts) requires:

- deterministic `EXIT`;
- `EXECUTE_LIVE=true`;
- wallet ownership of the mint;
- trade size within `MAX_TRADE_USD`;
- impact within `MAX_IMPACT_PCT`;
- slippage within `MAX_SLIPPAGE_BPS`;
- cooldown elapsed;
- daily limit not reached;
- no `STOP` file;
- successful transaction simulation.

No live send has been verified as completed by this repository. `AGENT_WALLET_SECRET` is never browser-exported.

## Dashboard and demonstrations

The static dashboard has five hash-routed views:

| View | Purpose |
|---|---|
| `#dashboard` | Status, portfolio distribution, gauge, selected mint, and Incident History |
| `#watchlist` | Searchable tracked-mint cards and portfolio table |
| `#agent-report` | Grounded report and incident/synthetic replay workspace |
| `#dry-run-gate` | Execution checklist and Jupiter/RPC preview |
| `#evidence` | Endpoint, parameter, timestamp, and parsed/derived provenance |

### Main dashboard

![ExitGuard dashboard showing portfolio structure and a structural risk gauge](docs/1797030094911.jpg)

The dashboard screenshot shows the live snapshot status, 17-mint-era portfolio distribution, a selected mint, factor gauges, and risk cards.

### Synthetic slow-rug replay

![ExitGuard synthetic structural slow-rug replay](docs/1797030354660.jpg)

This is a replay of [`scenarios/slow-rug.json`](scenarios/slow-rug.json), not an incident observed from a real token or wallet.

### Price-crash-only replay

![ExitGuard synthetic price-crash-only replay](docs/1797030334924.jpg)

The price-crash scenario reduces price while holder count, top-10 share, and pool reserve remain structurally stable. It demonstrates that price alone does not trigger an `EXIT`.

### Dry-run gate

![ExitGuard dry-run execution gate and executor preview](docs/1797030614328.jpg)

This is a deterministic gate checklist and mocked or cached simulation preview. The screenshot's live-send lock is not a completed mainnet transaction.

The repository also contains [`docs/Screenshot_20261210-085404.jpg`](docs/Screenshot_20261210-085404.jpg), an earlier dashboard capture. It is retained as an implementation asset but is not used for current feature claims above.

## Architecture and technology stack

| Area | Implementation |
|---|---|
| Language/runtime | TypeScript, strict mode, Node.js 20+ |
| Data schemas | Zod |
| Solana | `@solana/web3.js`, bs58 |
| Quote/transactions | Jupiter Swap V2 Order and Build APIs |
| Structural data | CoinGecko / GeckoTerminal on-chain REST endpoints |
| Static UI | HTML, CSS, browser JavaScript |
| Testing | Vitest |
| Lint/typecheck | ESLint flat config and `tsc --noEmit` |
| Scheduling/deployment | GitHub Actions, GitHub Pages, Actions Cache |
| Notifications | Telegram Bot API through a shell alert script |

Primary modules:

- [`src/risk/`](src/risk/) — risk policy and verdict calculation
- [`src/coingecko/`](src/coingecko/) — configured API client, caching, retry, and redaction
- [`src/poller/`](src/poller/) and [`scripts/poll-once.ts`](scripts/poll-once.ts) — observation polling
- [`src/evidence/`](src/evidence/) — evidence records and traces
- [`src/incident-ledger.ts`](src/incident-ledger.ts) — persistent lifecycle and archive
- [`src/explain/`](src/explain/) and [`scripts/explain.ts`](scripts/explain.ts) — constrained explainer
- [`src/exec/`](src/exec/) — quote, build, simulation, guards, memo, and execution
- [`src/replay/`](src/replay/) and [`scenarios/`](scenarios/) — synthetic replay
- [`web/`](web/) — static dashboard
- [`tests/`](tests/) — unit and DOM/export verification

## Setup and configuration

Prerequisites:

- Node.js 20 or later
- npm
- Optional: CoinGecko credentials for live polling
- Optional: Jupiter, RPC, and wallet-public-key values for simulations
- Optional: Gemini credentials for evidence notes

```bash
git clone https://github.com/abdulautomates-dev/ExitGuard.git
cd ExitGuard
npm ci
npm run lint
npm run typecheck
npm test
```

For a local static demo:

```bash
npm run export-web
python3 -m http.server 4173 --directory web
```

Open `http://localhost:4173`.

Useful commands from [`package.json`](package.json):

| Command | Behavior |
|---|---|
| `npm run poll:once` | One polling pass across the pinned and candidate universe |
| `npm run replay -- slow-rug --execute` | Synthetic slow-rug replay with a mocked dry-run executor preview |
| `npm run replay -- price-crash --execute` | Synthetic price-crash comparison |
| `npm run replay -- healthy --json` | JSON output for the synthetic healthy timeline |
| `npm run export-web` | Export static JSON and dashboard HTML |
| `npm run explain` | Generate optional post-verdict notes after export |
| `npm run simulate:watchlist` | Generate public-holder simulation previews |
| `npm run simulate-live -- <mint>` | Explicit local live-simulation command; no signing or send |
| `npm run quote-test -- <mint> <usd>` | Read-only Jupiter quote check |
| `npm run probe` | Live REST endpoint probe |
| `npm test`, `npm run lint`, `npm run typecheck` | Verification |

See [`.env.example`](.env.example) for blank variable placeholders. Key-sensitive variables include:

| Group | Variables |
|---|---|
| CoinGecko polling | `COINGECKO_BASE_URL`, `COINGECKO_API_KEY`, `COINGECKO_KEY_HEADER`, request and cap values |
| Jupiter/Solana simulation | `JUPITER_API_KEY`, `SOLANA_RPC_URL` |
| Live execution | `AGENT_WALLET_PUBKEY`, `AGENT_WALLET_SECRET`, `EXECUTE_LIVE`, trade limits, cooldown and stop file |
| Optional explainer | `LLM_ENABLED`, `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY` |

No real key belongs in source, documentation, or exported browser data.

## Scheduled monitoring and deployment

[`.github/workflows/poll.yml`](.github/workflows/poll.yml) runs hourly at minute 17 and supports manual dispatch. It:

1. restores the poll and explainer caches;
2. polls the tracked universe;
3. records partial or complete poll health;
4. saves poll state;
5. exports static demo data;
6. optionally generates evidence narratives;
7. sends Telegram alerts for newly detected `EXIT` verdicts;
8. uploads `web/` as the Pages artifact.

[`.github/workflows/deploy-web.yml`](.github/workflows/deploy-web.yml) also supports push-triggered Pages deployment for dashboard/export changes.

Required GitHub secrets are listed by name only:

- `COINGECKO_API_KEY`
- `COINGECKO_BASE_URL`
- `COINGECKO_KEY_HEADER`
- `JUPITER_API_KEY`
- `SOLANA_RPC_URL`
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `LLM_API_KEY`

The workflow can use variables `LLM_ENABLED`, `LLM_PROVIDER`, and `LLM_MODEL`. It does not configure live trade secrets or `EXECUTE_LIVE=true`.

## Testing

Run the complete verification suite:

```bash
npm run lint
npm run typecheck
npm test
```

The repository currently passes **196 tests across 35 test files**. Coverage spans CoinGecko normalization, risk thresholds and cohort turnover, evidence, polling and cache behavior, persistent incidents, replay, Jupiter/Solana simulation, execution guards, static export, Telegram formatting, and dashboard DOM behavior.

The key static-export sensitivity audit in [`tests/web-export.test.ts`](tests/web-export.test.ts) rejects forbidden property-name patterns such as key, secret, wallet, raw, and report in exported summary objects.

## Limitations and safety boundaries

- Live historical coverage depends on API plan access, response fields, snapshot age, and requested polling budgets.
- Holder history, top-holder cohort completeness, and pinned-pool history can be unavailable or partial.
- A top-pool scan can stop at its page limit before a global highest-reserve pool is established.
- Null `reserve_in_usd` entries are unusable and are not silently presented as liquidity observations.
- Static Pages data may be stale or partial; the status bar and poll-health fields must be read with the snapshot timestamp.
- Static exports contain evidence needed for inspection but not raw API response bodies.
- The dashboard's public-holder simulations are separate from a user's actual wallet or position.
- Jupiter and RPC provider behavior, route availability, and transaction confirmation remain subject to external service limits and network conditions.
- Live sending is not production-verified in this repository and remains dry-run/locked unless every explicit guard is configured.
- Synthetic replay proves engine behavior on constructed timelines only.
- The optional explainer does not change risk verdicts, thresholds, alerts, or transaction gates.
- The Telegram alert script preserves deterministic `EXIT` delivery if optional narrative data is missing or invalid; attaching the narrative requires a passing validated entry.

ExitGuard is a research prototype for inspecting structural risk. It does not provide financial advice or guarantee an exit, route quality, trade landing, or loss avoidance.

## Hackathon implementation timeline

Work from **December 1, 2026 onward** built the documented submission in this repository. Commit-grounded milestones include:

- **Dec 5:** CoinGecko client and live endpoint probe ([`6ec0515`](https://github.com/abdulautomates-dev/ExitGuard/commit/6ec0515)).
- **Dec 5–6:** data/evidence, deterministic risk engine, poller, replay, static export, and candidate discovery ([`f15eb02`](https://github.com/abdulautomates-dev/ExitGuard/commit/f15eb02), [`ecef1dc`](https://github.com/abdulautomates-dev/ExitGuard/commit/ecef1dc), [`f75860d`](https://github.com/abdulautomates-dev/ExitGuard/commit/f75860d), [`b622d07`](https://github.com/abdulautomates-dev/ExitGuard/commit/b622d07)).
- **Dec 6:** guarded dry-run executor, Jupiter quote/build and RPC simulation, and public-holder previews ([`783c8a1`](https://github.com/abdulautomates-dev/ExitGuard/commit/783c8a1), [`23ce78c`](https://github.com/abdulautomates-dev/ExitGuard/commit/23ce78c)).
- **Dec 8–11:** dashboard redesign, cohort-turnover rules, hourly poll/export/deploy integration, and new-EXIT Telegram alerts ([`7836a7a`](https://github.com/abdulautomates-dev/ExitGuard/commit/7836a7a), [`8223f83`](https://github.com/abdulautomates-dev/ExitGuard/commit/8223f83), [`f0aae85`](https://github.com/abdulautomates-dev/ExitGuard/commit/f0aae85)).
- **Dec 12–13:** persistent Incident Ledger, replay UI, five-view SPA, optional explainer, and dashboard narrative note ([`3711b08`](https://github.com/abdulautomates-dev/ExitGuard/commit/3711b08), [`63d5dfe`](https://github.com/abdulautomates-dev/ExitGuard/commit/63d5dfe), [`ed7e3f8`](https://github.com/abdulautomates-dev/ExitGuard/commit/ed7e3f8), [`464fd10`](https://github.com/abdulautomates-dev/ExitGuard/commit/464fd10)).
- **Dec 14:** Telegram validated narrative attachment and poll/ledger/portfolio reconciliation ([`f2fd6c4`](https://github.com/abdulautomates-dev/ExitGuard/commit/f2fd6c4), [`cf84842`](https://github.com/abdulautomates-dev/ExitGuard/commit/cf84842)).

Earlier commits remain in repository history, but the timeline above identifies work recorded from December 1, 2026 through the current submission.

## Credits and data sources

ExitGuard uses:

- [CoinGecko API documentation](https://docs.coingecko.com/)
- [GeckoTerminal / CoinGecko on-chain documentation](https://www.geckoterminal.com/)
- [Jupiter Swap V2 documentation](https://dev.jup.ag/docs/swap/build)
- [Solana Web3.js](https://solana.com/docs/clients/javascript) and [Solana RPC documentation](https://solana.com/docs)
- [Solana Memo program](https://spl.solana.com/memo)

**On-chain data provided by GeckoTerminal. Powered by CoinGecko API.**
