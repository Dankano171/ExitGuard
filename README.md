# ExitGuard

*A stop-loss watches price. ExitGuard watches structure.*

ExitGuard is a post-entry slow-rug monitor for Solana token positions. A scheduled workflow polls CoinGecko onchain data, a deterministic engine scores holder decline, top-10 concentration drift and pinned-pool liquidity decay, every exported number carries its evidence, and an unsigned Jupiter exit is previewed with Solana RPC simulation. Live sends stay behind separate gates. No LLM is in the decision path.

**Live demo:** https://dankano171.github.io/ExitGuard/

**Demo video:** https://youtu.be/emSTfhYCul4?si=ON-c-h1aYsadmRht

**Alert channel (new EXIT verdicts):** https://t.me/exitguard_alerts

---

## Dashboard Preview

<table>
  <tr>
    <td align="center" width="50%">
      <strong>Live Dashboard</strong><br>
      <img src="docs/1797030094911.jpg" width="100%" alt="ExitGuard Live Dashboard">
    </td>
    <td align="center" width="50%">
      <strong>Dry-Run Executor</strong><br>
      <img src="docs/1797030354660.jpg" width="100%" alt="ExitGuard Dry-Run Executor">
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <strong>Structural Replay</strong><br>
      <img src="docs/1797030334924.jpg" width="100%" alt="Structural Replay">
    </td>
    <td align="center" width="50%">
      <strong>Scenario Replay</strong><br>
      <img src="docs/1797030614328.jpg" width="100%" alt="Scenario Replay">
    </td>
  </tr>
</table>
---

## How It Works

1. Poll CoinGecko holder, top-holder and pinned-pool observations on a schedule.
2. Score comparable history with configured deterministic rules. Price is never an exit factor.
3. Trace every exported value to its endpoint, key-free parameters, fetch time and derivation.
4. Simulate an unsigned Jupiter swap with Solana RPC `simulateTransaction`.
5. Gate any live-send path separately behind risk and execution checks.
6. Alert a public Telegram channel when a mint newly becomes EXIT.

## What "Agent" Means Here

The monitor runs without a person: a workflow polls, scores, simulates, exports, deploys and alerts on a schedule.

Decisions are deterministic rules, not model output, so each verdict can be traced and reproduced from its evidence.

`agent:triage` writes an evidence-backed report from local snapshots. Nothing in the repository lets a model change a verdict, threshold or trade gate.

## A 60-Second Tour for Judges

1. Open the live demo. The status bar shows data age, poll health, watchlist counts and API calls.
2. Cards are ordered EXIT, WATCH, SAFE. Tap **Evidence trace** on any card to see each number's endpoint, timestamp and formula.
3. Mints that cannot be scored yet are grouped separately, with the reason for each. They are never given a guessed verdict.
4. Scenario replay (clearly labelled synthetic) shows a slow rug against a price-only crash.
5. Executor preview shows the dry-run simulation for a tracked mint. Live send is locked.
6. Run the no-keys path below to reproduce the tests and the replay locally.

## What Is Built

- A static dashboard with exported poll health, freshness, verdict-ordered cards, a group for mints that are not yet scorable, evidence traces with units, a portfolio verdict check and an Executor preview. It makes no browser API calls and holds no keys.
- Deterministic SAFE, WATCH, EXIT and INSUFFICIENT_DATA verdicts from holder decline, top-10 concentration drift and pinned-pool reserve decay.
- A cohort-turnover rule that can mark concentration as breached during a pinned-pool liquidity breach when its configured turnover thresholds are met.
- A CoinGecko poller with per-mint snapshots, pinned-pool discovery, cached candidate screening, a bounded request counter and per-mint error counts.
- A tracked universe of 12 mints (the pinned watchlist plus screened candidates).
- Synthetic time-compressed replay, static export and evidence-backed triage from local snapshots.
- An optional evidence explainer that phrases only fixed facts from the completed static export; validation and code substitution keep its output out of the decision path.
- Unsigned Jupiter and Solana simulations, including public-holder watchlist simulations that run in CI without wallet secrets.
- A scheduled poll workflow (external dispatch every 30 minutes with an hourly GitHub fallback) that runs the tests, polls, records poll health, simulates, exports and deploys.
- A Telegram alert step in the poll workflow that posts when a mint newly becomes EXIT (see below).

## Run It in 2 Minutes (No Keys)

Requires Node.js 20 or later and npm.

```bash
npm ci
npm test
npm run replay -- slow-rug --execute
npm run export-web
python3 -m http.server 4173 --directory web
```

Open http://localhost:4173.

Replay uses synthetic inputs and mocked quote and simulation objects; it does not call a browser API, create a wallet, sign or send.

`export-web` reads local files and does not make CoinGecko requests.

## Optional evidence explainer

The optional explainer runs in CI after the deterministic verdict and static export are final. It reads only `web/data/live-summary.json`; the model receives a short mint form and fixed verdict, factor, threshold, sample, coverage, data-quality, and cohort facts. It does not receive token names, symbols, raw snapshots, or evidence prose.

The model writes short text with fact placeholders. Code validates the exact JSON shape, known placeholders, prohibited language, factor grounding, length, and absence of digit characters outside placeholders; code then inserts every displayed figure and its unit. Invalid output is discarded and the deterministic report is used as the fallback. The explainer cannot change a verdict, threshold, alert, or trade gate.

To run it locally, set `LLM_ENABLED=true`, `LLM_PROVIDER=gemini`, `LLM_MODEL` to a model available to your API key, and `LLM_API_KEY`, then run `npm run explain` after `npm run export-web`. It makes no request when disabled or when the key is missing. Generated narratives are ignored by Git.

## How CoinGecko API Is Used

`COINGECKO_BASE_URL`, `COINGECKO_API_KEY` and `COINGECKO_KEY_HEADER` are supplied through the environment.

The browser receives only static exported data, never API credentials.

### Endpoints and Plan Evidence

| Purpose | Relative endpoint called by the code | Plan evidence |
|---|---|---|
| Holder history | `GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=7` | Analyst or above per the reference notes in `docs/ENDPOINTS.md`. |
| Top-holder snapshots | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40` | Analyst or above per the reference notes in `docs/ENDPOINTS.md`. |
| Pin a pool for a tracked mint | `GET /onchain/networks/solana/tokens/{mint}/pools?page={1..10}` | The poller scans at most ten pages and selects the greatest returned `reserve_in_usd`; minimum plan is not established in project evidence. |
| Read pinned-pool liquidity | `GET /onchain/networks/solana/pools/{pool}?include_composition=true` | Minimum plan is not established in project evidence. |
| Candidate pool screen | `GET /onchain/pools/megafilter` with configured filters | Analyst or above per the reference notes in `docs/ENDPOINTS.md`. |
| Candidate metadata and history | `GET /onchain/networks/solana/tokens/{mint}/info` and `GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=7` | The minimum plan for token info is not established in project evidence; holder history is Analyst or above per the reference notes. |

For a mint whose pool is already pinned, `poll:once` uses three CoinGecko requests: holder chart, top holders and pool details.

First-time pool discovery adds one to ten pool-list requests, then pool details if a pool is confirmed.

Candidate refresh is cached for 24 hours and has a code-level maximum of 33 requests (one megafilter request plus at most two lookups for each of up to 16 candidates).

### Request Limits

The poll workflow sets a 133-request per-run cap and a 100,000-request monthly cap.

The default local `COINGECKO_MAX_REQUESTS` is 100 and `.env.example` keeps the local per-run cap at 100.

The dashboard shows the cumulative request count.

### Scheduling

The repository workflow declares an hourly fallback at minute 17 and allows `workflow_dispatch`.

An external scheduler (cron-job.org, configured outside this repository) calls `workflow_dispatch` at minutes 07 and 37; its history showed HTTP 204 responses on 2026-12-10, and GitHub run history shows the resulting dispatched runs.

**Attribution:** On-chain data provided by GeckoTerminal. Powered by CoinGecko API.

## How Solana Is Used

- Jupiter Swap V2 `/swap/v2/order` and `/swap/v2/build` provide the quote and unsigned transaction instructions.
- The executor checks serialized transactions against Solana's 1,232-byte packet limit.
- The `simulate-live` path can attach a compact Memo containing a version, mint prefix, verdict and SHA-256 evidence digest; the compact message is capped at 160 bytes.
- Solana RPC `simulateTransaction` is called with signature verification disabled and recent-blockhash replacement enabled. These commands simulate; they do not sign or send.
- CI's `simulate:watchlist` chooses public holder wallets from stored top-holder snapshots, uses Jupiter and RPC, and sets `EXECUTE_LIVE=false`. This path does not attach the compact evidence Memo. Its results are simulations against a public holder wallet, not real positions.
- `guard` is the separately gated live-send command. It requires the execution configuration, a wallet secret for the send path, an EXIT verdict, holdings, trade, impact and slippage limits, cooldown and daily-limit checks, and an absent STOP file. No live send or mainnet confirmation is verified.

## Risk Engine and Safety Gates

Risk decisions are deterministic; the engine does not use price alone or an LLM.

### Configured Thresholds

| Risk factor | Threshold |
|---|---|
| Holder decline | -10% over 24h or -20% over 72h |
| Top-10 concentration increase | +5 percentage points |
| Pinned-pool reserve decay | -20% |

Holder coverage requires 72 hours; point-history factors require comparable observations spanning at least 24 hours.

At least two factors must be available:

- Two or more breaches produce `EXIT`.
- One breach produces `WATCH`.
- No breaches produce `SAFE`.
- Fewer than two available factors produce `INSUFFICIENT_DATA`.

### Cohort-Turnover Rule

The cohort-turnover rule is enabled in `config/policy.json`: during a breached pinned-pool liquidity factor, at least five departed top-10 wallets and at least 2.0 percentage points of net share leaving are required for concentration to be treated as available and breached.

It does not change the exact-cohort concentration comparison.

### Live-Send Gate

The live-send gate requires:

- `EXECUTE_LIVE=true`.
- A positive per-trade maximum.
- Impact and slippage limits.
- Cooldown.
- Daily trade limit.
- Wallet holdings.
- Valid wallet and RPC configuration.
- No STOP file.

The `.env.example` values are configuration examples, not evidence that a live send has been exercised.

## Telegram Alerts

The poll workflow runs `scripts/telegram-alert.sh` after the export and before the Pages upload.

It compares the new export with the previously published export and alerts only on mints that are EXIT now and were not EXIT before, at most three per run.

If the previous export cannot be fetched or either file is unreadable, it sends nothing.

The step is `continue-on-error`, so an alert failure cannot fail a poll or a deploy.

The bot token and chat ID live in GitHub Actions secrets, never in the browser or the repository.

Messages are short: the mint, the data-trail link and a dry-run, not-financial-advice note.

When a matching validated optional explainer summary is available, a new EXIT alert also includes it as a clearly labeled non-decision note and identifies the model; missing or fallback narratives leave the deterministic alert unchanged.

## Observed on the Live Dashboard

These are dated observations of the running system, recorded from the dashboard and its evidence traces. They are not part of the automated tests.

### 2026-12-09 — Bn9o…68T8

`EXIT` with two of three factors past threshold.

Pinned-pool liquidity was -31.6%.

Concentration was breached through the cohort-turnover rule: the evidence trace showed 6 departed and 6 entering top-10 wallets, 13.60% departed against 5.49% entrant supply share, and 8.11 percentage points net leaving the top 10 (thresholds: 5 wallets, 2.0 points).

By 2026-12-10 liquidity had recovered to about -14% and the card showed `SAFE`.

### 2026-12-09 and 2026-12-10 — PgFt…pump

`EXIT` with holders (about -98% over 72h) and pinned-pool liquidity both past threshold.

By 2026-12-11 the card showed `SAFE` because the rolling 72-hour window no longer contained the collapse.

## Verified (Dated)

### 2026-12-13

- `npm run lint` and `npm run typecheck` passed.
- `npm test` passed twice (174 tests across 31 files): with a temporary empty `.exitguard/` present and with that directory moved aside. No pre-existing local `.exitguard/` state was present.
- `npm test -- tests/web-export.test.ts` passed in a fresh `/tmp` clone after `npm ci` (19 tests).
- Explainer tests use a fake provider; no live Gemini request was made.

### 2026-12-11

- `npm run lint` and `npm run typecheck` passed.
- `npm test` passed (145 tests across 26 files), once normally and once with `.exitguard/` moved aside to reproduce a clean CI checkout.
- Consecutive CoinGecko poll runs (#119 through #129) completed successfully in GitHub Actions, including a scheduled run.
- A test message sent through the Telegram Bot API to the public alert channel was delivered.

### 2026-12-10

- `npm test` passed in the working checkout and in a fresh clone after `npm ci` (143 tests across 26 files); the web-export tests passed separately (17 tests).
- A later run passed 142 tests across 26 files three times, with and without local state.
- Poll workflow run `48485519420` logged six errored mints out of eleven, 63 of 133 per-run requests and 3,409 of 20,000 monthly requests.
- Three pool-list responses failed validation because `reserve_in_usd` was null; three searches reached ten full pages without confirming a final page.
- The log showed no request-cap stop and no HTTP 429.
- The external scheduler's history showed HTTP 204 responses for `workflow_dispatch` calls at minutes 07 and 37, and GitHub run history showed the resulting dispatched polls.

### 2026-12-09

- CI ran `simulate:watchlist` with real Jupiter and Solana RPC for the watched mints; the Executor preview shows each result with its timestamp, and a mint with no simulatable holder is reported as such.

### 2026-12-06

- `docs/ENDPOINTS.md` records a successful read-only Jupiter quote probe. It does not verify signing, sending or confirmation.

### 2026-12-05

- `docs/ENDPOINTS.md` records HTTP 200 results for the listed live CoinGecko REST probes. This verifies access for the configured key at that time, not the account's plan.

## Limits and Why

### Optional Explainer

The model sees only exported, structured evidence facts and can write wording only; code inserts all figures after validation. If the provider is unavailable, rate-limited, or returns invalid text, the explainer records a fallback and does not publish model text for that mint. Each run is capped at six model requests, with a persistent input-hash cache to avoid unchanged calls.

Rate limits can therefore leave some mints with the deterministic fallback. Wording may be generic because the model has no free-text context or web research, and evidence-only context intentionally limits causal interpretation.

### New Mints Need History

Up to 72 hours for holder factors and at least 24 hours for concentration and liquidity comparisons.

Until then, unavailable factors fail closed and the verdict is `INSUFFICIENT_DATA`. A guess would be worse than no answer.

### A Finished Collapse Stops Showing EXIT

The rolling 72-hour holder window means a completed collapse ages out of the evidence.

ExitGuard flags structure that is decaying now; it is not a historical rug database.

### Some Tracked Mints Do Not Score

As of 2026-12-11 the dashboard reports 12 tracked mints with 5 scored and 7 errored.

For the 2026-12-10 run, the six errors came from pool discovery (`null reserve_in_usd`, or ten pool-list pages without a confirmed last page); neither the request cap nor a 429 caused them.

The cause of the 2026-12-11 errors was not re-verified.

### Polling Gaps

A failing test blocked polls for much of 2026-12-10 until it was fixed.

The history has gaps from that outage, and the dashboard shows the resulting sample gaps.

### The Scheduler Is External

GitHub's own cron can skip runs, so the 30-minute cadence depends on an outside scheduler that is configured outside this repository.

The hourly fallback keeps polling if it stops.

### No Browser API Calls

The dashboard is static and holds no keys, so judges choose from the tracked mints and cannot look up an arbitrary mint live.

### Simulations Are Not Positions

They use public top-holder wallets, and a mint may have no valid simulatable holder in its saved snapshot.

### Live Sends Are Not Demonstrated

No live send, memo send or mainnet confirmation has been run.

WebSocket OnchainOHLCV has only partial verification and is unused by the risk engine.

### Telegram Alerts Are Untested End to End

No mint has newly become EXIT since the alert step was added, so no live alert has fired.

If a deploy fails after an export, the same EXIT can alert again on the next run.

### CoinGecko Costs

CoinGecko credit costs and the account's exact plan are unverified.

## Reproducibility Notes

### No Keys

The following commands run without API keys:

```bash
npm test
npm run replay -- slow-rug --execute
npm run agent:triage
```

Triage reads local snapshots.

`npm run export-web` also makes no API requests and exports the local files available.

### CoinGecko Access

The following commands need the configured CoinGecko base URL, key and header name:

- `probe`
- `check`
- `watch`
- `poll:once`
- `candidates`

### Live Simulation

`simulate-live` needs:

- CoinGecko Analyst-level access for the holder endpoints.
- `JUPITER_API_KEY`.
- `SOLANA_RPC_URL`.
- `AGENT_WALLET_PUBKEY`.
- Local snapshots with sufficient history.

It also requires the execution configuration values validated by the CLI.

It does not need `AGENT_WALLET_SECRET`.

### Watchlist Simulation

`simulate:watchlist` needs:

- `JUPITER_API_KEY`.
- `SOLANA_RPC_URL`.
- Usable saved top-holder snapshots.

It does not make CoinGecko calls.

### Quote and WebSocket Checks

`quote-test` uses Jupiter Price V3 and Swap V2 `/order`; the recorded guide says a key is optional under Jupiter's keyless limits.

`ws-check` requires its CoinGecko WebSocket configuration and is not used by the engine.

### Live Execution

`guard` is not a demo command.

Its live-send path additionally needs `AGENT_WALLET_SECRET` and all gates to pass.

### Telegram Alerts

Telegram alerts need `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as GitHub Actions secrets.

Without them the alert step prints a skip message and the workflow carries on.

## CLI Reference, Safety Disclaimer and Attribution

Available package scripts include:

- `probe`
- `check`
- `watch`
- `poll:once`
- `replay`
- `guard`
- `simulate-live`
- `simulate:watchlist`
- `agent:triage`
- `quote-test`
- `verify-report`
- `export-web`
- `candidates`
- `ws-check`

Argument forms are shown above where relevant; inspect each command's usage output for required positional arguments.

---

**On-chain data provided by GeckoTerminal. Powered by CoinGecko API.**

See the [CoinGecko attribution guide](https://www.coingecko.com/en/api/documentation).
