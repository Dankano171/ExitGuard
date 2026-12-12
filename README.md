# ExitGuard

A stop-loss watches price. ExitGuard explains why a token's structure is deteriorating, using observations you can check yourself.

Most tools tell you a token is falling. ExitGuard answers the harder question: what changed underneath it? It measures three structural signals on Solana tokens with CoinGecko onchain data, which are the holder base, who owns the top of the supply, and the liquidity in the pinned pool. It then explains each verdict as a short list of measurements. Every measurement names its endpoint, its parameters, when it was fetched and how it was derived, so a reader can check it without trusting ExitGuard.

- **Live demo:** https://dankano171.github.io/ExitGuard/
- **Demo video:** https://youtu.be/emSTfhYCul4?si=ON-c-h1aYsadmRht
- **Alert channel (new EXIT verdicts):** https://t.me/exitguard_alerts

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

## What makes it different

1. **It explains, it does not just alert.** A verdict comes with the factors that crossed their thresholds and by how much, for example "6 of the 10 largest holders left, and the wallets that replaced them hold 8.1 points less of the supply".
2. **Every number is checkable.** Each figure carries a data trail: the CoinGecko endpoint, key-free parameters, fetch time, the parsed value and a one-line derivation. Even the thresholds cite the config file they come from.
3. **It says "I don't know" when it doesn't.** A mint with too little comparable history gets `INSUFFICIENT_DATA`, never a guessed verdict. Price is not an input, and no model sits in the decision path.
4. **It never moves money on its own.** Exits are previewed as unsigned Jupiter transactions and simulated on Solana RPC. Any live send sits behind separate, locked gates.

## What an explanation is, and is not

An explanation reports measured changes against fixed thresholds. It does not infer intent, name a cause, predict a price or call anything a scam. A mint can be EXIT because holders left and liquidity drained; ExitGuard can show that, but it cannot know why they left.

## Anatomy of an explanation

A real example, recorded from the live dashboard on 2026-12-09 for the mint `Bn9o…68T8`. The engine returned `EXIT`, with two of three factors past their thresholds:

| Factor | Measurement | Threshold | Result |
|---|---|---|---|
| Pinned-pool liquidity | Reserve change of -31.6% | -20% | Breached |
| Top-10 concentration (cohort turnover) | 6 of the 10 largest holders left; 13.60% of supply departed, 5.49% entered, so 8.11 points net left the top 10 | 5 wallets and 2.0 points, during a liquidity breach | Breached |
| Holder count | -2.6% over 24h, -5.4% over 72h | -10% over 24h, -20% over 72h | Not breached |

Each row opens an evidence entry on the dashboard. This is the real entry for the departed-wallet count:

```text
departed wallet count: 6
  Endpoint    /onchain/networks/solana/tokens/{token_address}/top_holders
  Parameters  holders=40, comparisonStartTimestamp=2026-12-06T06:30:54.047Z,
              comparisonEndTimestamp=2026-12-09T05:41:45.366Z
  Fetched     2026-12-09T05:42:11.201Z
  Value       6
  Derivation  Count baseline top-10 addresses absent from the current top-10.
```

By 2026-12-10 liquidity had recovered to about -14% and the card showed SAFE again. The verdict follows the structure, not a stored label.

## How to verify an explanation yourself

1. **Read the data trail.** On the dashboard, tap Evidence trace under any factor. You get the entry above for every number behind the verdict, including the thresholds, which cite `config/policy.json`.

2. **Re-run the observation against CoinGecko.** The endpoint and parameters are in the trail. With a CoinGecko key that has onchain holder access (Analyst plan), compare the current reading:

   ```bash
   curl -s -H "$COINGECKO_KEY_HEADER: $COINGECKO_API_KEY" \
     "$COINGECKO_BASE_URL/onchain/networks/solana/tokens/<mint>/holders_chart?days=7"
   ```

   The same works for `top_holders?holders=40` and `pools/{pool}?include_composition=true`.

3. **Re-derive the verdict locally.** `npm test` runs the rules against fixed fixtures. `npm run replay -- slow-rug --execute` walks a synthetic slow rug and a price-only crash through the same engine, and `npm run check -- <mint>` prints the evidence behind a live reading (needs a CoinGecko key and local history).

Two honest limits on verification. Past top-holder snapshots cannot be re-fetched from CoinGecko afterwards, so the trail records what the poller saw at fetch time. The dashboard shows derived values, not raw API responses.

## How it works

1. Poll CoinGecko holder, top-holder and pinned-pool observations on a schedule.
2. Score comparable history with configured deterministic rules. Price is never a factor.
3. Trace every exported value to its endpoint, parameters, fetch time and derivation.
4. Simulate an unsigned Jupiter swap with Solana RPC `simulateTransaction`.
5. Gate any live-send path separately behind risk and execution checks.
6. Alert a public Telegram channel when a mint newly becomes EXIT.

## What "agent" means here

The monitor runs without a person: a workflow polls, scores, simulates, exports, deploys and alerts on a schedule. Decisions are deterministic rules, so each verdict can be reproduced from its evidence. `agent:triage` writes an evidence-backed report from local snapshots, and the dashboard's Agent Report shows a structural factor summary and an evidence table. Nothing in the repository lets a model change a verdict, threshold or trade gate.

## A 60-second tour for judges

1. Open the live demo. The status bar shows data age, poll health and watchlist counts.
2. Open any card's Evidence trace and read the data trail behind one number.
3. Check the not yet scorable group: mints without enough comparable history say so, with the reason.
4. Run Scenario replay (labelled synthetic) to see a slow rug and a price-only crash side by side.
5. Open the Executor preview to see the dry-run simulation. Live send is locked.
6. Run the no-keys path below to reproduce the tests and the replay locally.

## What is built (hackathon window: since 1 Dec)

- A static dashboard with exported poll health, freshness, verdict-ordered cards, a group for mints that are not yet scorable, evidence traces with units, an Agent Report, a deterministic gate checklist, a portfolio verdict check and an Executor preview. It makes no browser API calls and holds no keys.
- Deterministic SAFE, WATCH, EXIT and INSUFFICIENT_DATA verdicts from holder decline, top-10 concentration drift and pinned-pool reserve decay.
- A cohort-turnover rule that can mark concentration as breached during a pinned-pool liquidity breach when its configured turnover thresholds are met. This is the rule behind the example above.
- A CoinGecko poller with per-mint snapshots, pinned-pool discovery, cached candidate screening, a bounded request counter and per-mint error counts.
- A tracked universe of 14 mints on 2026-12-12 (the pinned watchlist plus screened candidates).
- Synthetic time-compressed replay, static export and evidence-backed triage from local snapshots.
- Unsigned Jupiter and Solana simulations, including public-holder watchlist simulations that run in CI without wallet secrets.
- A scheduled poll workflow (external dispatch every 30 minutes with an hourly GitHub fallback) that runs the tests, polls, records poll health, simulates, exports and deploys.
- A Telegram alert step in the poll workflow that posts when a mint newly becomes EXIT.

## Run it in 2 minutes (no keys)

Requires Node.js 20 or later and npm.

```bash
npm ci
npm test
npm run replay -- slow-rug --execute
npm run export-web
python3 -m http.server 4173 --directory web
```

Open http://localhost:4173. Replay uses synthetic inputs and mocked quote and simulation objects; it does not call a browser API, create a wallet, sign or send. `export-web` reads local files and does not make CoinGecko requests.

## How CoinGecko API is used

CoinGecko is the evidence source, not decoration: every verdict is built from these endpoints and nothing else. `COINGECKO_BASE_URL`, `COINGECKO_API_KEY` and `COINGECKO_KEY_HEADER` are supplied through the environment. The browser receives only static exported data, never API credentials.

| Purpose | Relative endpoint called by the code | Plan evidence |
|---|---|---|
| Holder history | `GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=7` | Analyst or above per the reference notes in `docs/ENDPOINTS.md`. |
| Top-holder snapshots | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40` | Analyst or above per the reference notes in `docs/ENDPOINTS.md`. |
| Pin a pool for a tracked mint | `GET /onchain/networks/solana/tokens/{mint}/pools?page={1..10}` | The poller scans at most ten pages and selects the greatest returned `reserve_in_usd`; minimum plan is not established in project evidence. |
| Read pinned-pool liquidity | `GET /onchain/networks/solana/pools/{pool}?include_composition=true` | Minimum plan is not established in project evidence. |
| Candidate pool screen | `GET /onchain/pools/megafilter` with configured filters | Analyst or above per the reference notes in `docs/ENDPOINTS.md`. |
| Candidate metadata and history | `GET /onchain/networks/solana/tokens/{mint}/info` and `GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=7` | The minimum plan for token info is not established in project evidence; holder history is Analyst or above per the reference notes. |

For a mint whose pool is already pinned, `poll:once` uses three CoinGecko requests: holder chart, top holders and pool details. First-time pool discovery adds one to ten pool-list requests, then pool details if a pool is confirmed. Candidate refresh is cached for 24 hours and has a code-level maximum of 33 requests (one megafilter request plus at most two lookups for each of up to 16 candidates).

The poll workflow sets a 133-request per-run cap and a 100,000-request monthly cap (raised from 20,000 on 2026-12-12; see Limits). The default local `COINGECKO_MAX_REQUESTS` is 100 and `.env.example` keeps the local per-run cap at 100. The dashboard shows the cumulative request count.

**Scheduling.** The repository workflow declares an hourly fallback at minute 17 and allows `workflow_dispatch`. An external scheduler (cron-job.org, configured outside this repository) calls `workflow_dispatch` at minutes 07 and 37; its history showed HTTP 204 responses on 2026-12-10, and GitHub run history shows the resulting dispatched runs.

**Attribution:** On-chain data provided by GeckoTerminal. Powered by CoinGecko API.

## How Solana is used

- Jupiter Swap V2 `/swap/v2/order` and `/swap/v2/build` provide the quote and unsigned transaction instructions.
- The executor checks serialized transactions against Solana's 1,232-byte packet limit. The simulate-live path can attach a compact Memo containing a version, mint prefix, verdict and SHA-256 evidence digest, so an exit can carry a fingerprint of the evidence behind it; the compact message is capped at 160 bytes.
- Solana RPC `simulateTransaction` is called with signature verification disabled and recent-blockhash replacement enabled. These commands simulate; they do not sign or send.
- CI's `simulate:watchlist` chooses public holder wallets from stored top-holder snapshots, uses Jupiter and RPC, and sets `EXECUTE_LIVE=false`. This path does not attach the compact evidence Memo. Its results are simulations against a public holder wallet, not real positions.
- `guard` is the separately gated live-send command. It requires the execution configuration, a wallet secret for the send path, an EXIT verdict, holdings, trade, impact and slippage limits, cooldown and daily-limit checks, and an absent STOP file. No live send or mainnet confirmation is verified.

## Risk engine and safety gates

Risk decisions are deterministic; the engine does not use price alone or an LLM. Configured thresholds are holder decline of -10% over 24h or -20% over 72h, top-10 concentration increase of +5 percentage points, and pinned-pool reserve decay of -20%. Holder coverage requires 72 hours; point-history factors require comparable observations spanning at least 24 hours. At least two factors must be available; two or more breaches produce EXIT, one produces WATCH and none produces SAFE. Fewer than two available factors produce INSUFFICIENT_DATA.

The cohort-turnover rule is enabled in `config/policy.json`: during a breached pinned-pool liquidity factor, at least five departed top-10 wallets and at least 2.0 percentage points of net share leaving are required for concentration to be treated as available and breached. It does not change the exact-cohort concentration comparison.

The live-send gate requires `EXECUTE_LIVE=true` plus a positive per-trade maximum, impact and slippage limits, cooldown, daily trade limit, wallet holdings, valid wallet and RPC configuration, and no STOP file. The `.env.example` values are configuration examples, not evidence that a live send has been exercised.

## Telegram alerts

The poll workflow runs `scripts/telegram-alert.sh` after the export and before the Pages upload. It compares the new export with the previously published export and alerts only on mints that are EXIT now and were not EXIT before, at most three per run. If the previous export cannot be fetched or either file is unreadable, it sends nothing. The step is continue-on-error, so an alert failure cannot fail a poll or a deploy. The bot token and chat ID live in GitHub Actions secrets, never in the browser or the repository.

## Observed on the live dashboard

Dated observations of the running system, recorded from the dashboard and its evidence traces. They are not part of the automated tests.

- **2026-12-09, Bn9o…68T8:** EXIT, explained in full above. By 2026-12-10 it showed SAFE after liquidity recovered.
- **2026-12-09 and 2026-12-10, PgFt…pump:** EXIT with holders (about -98% over 72h) and pinned-pool liquidity both past threshold. By 2026-12-11 the card showed SAFE because the rolling 72-hour window no longer contained the collapse.

## Verified (dated)

- **2026-12-12:** A dispatched CoinGecko poll run logged `COINGECKO_CREDIT_CAP: 100000` and the 133-request per-run cap, after the cap change was pushed.
- **2026-12-11:** `npm run lint` and `npm run typecheck` passed. `npm test` passed (145 tests across 26 files), once normally and once with `.exitguard/` moved aside to reproduce a clean CI checkout.
- **2026-12-11:** Consecutive CoinGecko poll runs (#119 through #129) completed successfully in GitHub Actions, including a scheduled run.
- **2026-12-11:** A test message sent through the Telegram Bot API to the public alert channel was delivered.
- **2026-12-10:** `npm test` passed in the working checkout and in a fresh clone after `npm ci` (143 tests across 26 files); the web-export tests passed separately (17 tests).
- **2026-12-10:** Poll workflow run 48485519420 logged six errored mints out of eleven, 63 of 133 per-run requests and 3,409 of 20,000 monthly requests. Three pool-list responses failed validation because `reserve_in_usd` was null; three searches reached ten full pages without confirming a final page. The log showed no request-cap stop and no HTTP 429.
- **2026-12-10:** The external scheduler's history showed HTTP 204 responses for `workflow_dispatch` calls at minutes 07 and 37, and GitHub run history showed the resulting dispatched polls.
- **2026-12-09:** CI ran `simulate:watchlist` with real Jupiter and Solana RPC for the watched mints; the Executor preview shows each result with its timestamp, and a mint with no simulatable holder is reported as such.
- **2026-12-06:** `docs/ENDPOINTS.md` records a successful read-only Jupiter quote probe. It does not verify signing, sending or confirmation.
- **2026-12-05:** `docs/ENDPOINTS.md` records HTTP 200 results for the listed live CoinGecko REST probes. This verifies access for the configured key at that time, not the account's plan.

## Limits and why

- **Verification has edges.** Evidence trails record the endpoint, parameters and fetch time, but past top-holder snapshots cannot be re-fetched from CoinGecko afterwards, and the dashboard exports derived values, not raw responses. Re-running an observation needs a CoinGecko key with onchain holder access. A fresh clone has no poll history, so check reports INSUFFICIENT_DATA until history builds; the dashboard's evidence panel is the history record.
- **Explanations report measurements, not causes.** ExitGuard cannot know why holders sold or why liquidity left, and it makes no prediction or fraud claim.
- **New mints need history.** Up to 72 hours for holder factors and at least 24 hours for concentration and liquidity comparisons. Until then, unavailable factors fail closed and the verdict is INSUFFICIENT_DATA. A guess would be worse than no answer.
- **A finished collapse stops showing EXIT.** The rolling 72-hour holder window means a completed collapse ages out of the evidence. ExitGuard flags structure that is decaying now; it is not a historical rug database.
- **Some tracked mints lack pool data.** On 2026-12-12 the dashboard reported 14 tracked mints with 9 poll errors. For the 2026-12-10 run, the errors came from pool discovery (null `reserve_in_usd`, or ten pool-list pages without a confirmed last page); the request cap and HTTP 429 did not cause them. The cause of the 2026-12-12 errors was not re-verified. A mint whose pool was never found can show a verdict on two factors instead of three.
- **Budget.** The request counter was about 13,900 on 2026-12-12 and was projected to pass the old 20,000 cap around 2026-12-14, so the cap was raised to 100,000. The hackathon Analyst key allows 500,000 requests a month and expires on 2026-12-31.
- **Polling gaps.** A failing test blocked polls for much of 2026-12-10 until it was fixed. The history has gaps from that outage, and the dashboard shows the resulting sample gaps.
- **The scheduler is external.** GitHub's own cron can skip runs, so the 30-minute cadence depends on an outside scheduler configured outside this repository. The hourly fallback keeps polling if it stops.
- **No browser API calls.** The dashboard is static and holds no keys, so judges choose from the tracked mints and cannot look up an arbitrary mint live.
- **Simulations are not positions.** They use public top-holder wallets, and a mint may have no valid simulatable holder in its saved snapshot.
- **Live sends are not demonstrated.** No live send, memo send or mainnet confirmation has been run. WebSocket OnchainOHLCV has only partial verification and is unused by the risk engine.
- **Telegram alerts are untested end to end.** No mint has newly become EXIT since the alert step was added, so no live alert has fired. If a deploy fails after an export, the same EXIT can alert again on the next run.
- **CoinGecko credit costs and the account's exact plan are unverified.**

## Roadmap (not built)

ExitGuard's autonomy is a ladder, and each step is gated by evidence:

1. Monitor and score on a schedule (built).
2. Alert on a new EXIT (built).
3. Simulate the exit transaction (built, public holder wallets).
4. Human-approved exit through the gated guard command (built; no live send demonstrated yet).
5. Wallet-signed exits: the user connects a wallet and signs an unsigned transaction built by ExitGuard, through a Solana Action or Blink. ExitGuard never holds keys. Needs a public HTTPS endpoint (not built).
6. Automated exit within user-set limits. Not built, and deliberately last: it needs a funded wallet secret, a tested live send and proven spend limits first.

Any model-written explanation would be optional and could never change a verdict, threshold or trade gate.

## Reproducibility notes

- **No keys:** `npm test`, `npm run replay -- slow-rug --execute` and `npm run agent:triage` (triage reads local snapshots). `npm run export-web` also makes no API requests and exports t
