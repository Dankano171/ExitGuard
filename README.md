# ExitGuard

A stop-loss watches price. ExitGuard watches structure.

CoinGecko REST observations are stored as snapshots and evaluated by a deterministic risk engine; the dashboard is a static export, while transaction previews use Jupiter and Solana RPC simulation.

## How it works

1. **Poll** CoinGecko holder, top-holder, and pinned-pool observations.
2. **Score** comparable history with configured deterministic rules; price is not an exit factor.
3. **Trace** exported values to endpoint, key-free parameters, fetch time, and source value.
4. **Simulate** an unsigned Jupiter swap transaction using Solana RPC simulation.
5. **Gate** any live-send path separately behind the configured risk and execution checks.

Live demo: https://dankano171.github.io/ExitGuard/

YouTube: https://youtu.be/emSTfhYCul4?si=ON-c-h1aYsadmRht

![Live dashboard](docs/1796888588911.jpg)

![Replay chart](docs/1796888917209.jpg)

![Replay chart](docs/1796888952028.jpg)

![Dry-run executor](docs/Screenshot_20261210-085404.jpg)

## What is built (hackathon window: since 1 Dec)

- A static dashboard with exported poll health, freshness, verdict-priority cards, blocker-specific not-yet-scorable grouping, evidence traces with sample-gap units, and portfolio counts.
- Deterministic SAFE, WATCH, EXIT, and INSUFFICIENT_DATA verdicts from holder decline, top-10 concentration drift, and pinned-pool reserve decay.
- A cohort-turnover rule that can mark concentration breached during a pinned-pool liquidity breach when its configured turnover thresholds are met.
- A CoinGecko poller with per-mint snapshots, pinned-pool discovery, cached candidate screening, a bounded request counter, and per-mint poll-error counts.
- Synthetic time-compressed replay, static export, and evidence-backed triage from local snapshots.
- Unsigned Jupiter/Solana simulations, including public-holder watchlist simulations that run without wallet secrets.

## Run it in 2 minutes (no keys)

Requires Node.js 20 or later and npm.

```bash
npm ci
npm test
npm run replay -- slow-rug --execute
npm run export-web
python3 -m http.server 4173 --directory web
```

Open http://localhost:4173. Replay uses synthetic inputs and mocked quote/simulation objects; it does not call a browser API, create a wallet, sign, or send. `export-web` reads local files and does not make CoinGecko requests.

## How CoinGecko API is used

`COINGECKO_BASE_URL`, `COINGECKO_API_KEY`, and `COINGECKO_KEY_HEADER` are supplied through the environment. The browser receives only static exported data, never API credentials.

| Purpose | Relative endpoint called by the code | Plan evidence |
|---|---|---|
| Holder history | `GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=7` | Analyst or above per the reference notes in `docs/ENDPOINTS.md`. |
| Top-holder snapshots | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40` | Analyst or above per the reference notes in `docs/ENDPOINTS.md`. |
| Pin a pool for a tracked mint | `GET /onchain/networks/solana/tokens/{mint}/pools?page={1..10}` | The poller scans at most ten pages and selects the greatest returned `reserve_in_usd`; minimum plan is not established in project evidence. |
| Read pinned-pool liquidity | `GET /onchain/networks/solana/pools/{pool}?include_composition=true` | Minimum plan is not established in project evidence. |
| Candidate pool screen | `GET /onchain/pools/megafilter` with configured filters | Analyst or above per the reference notes in `docs/ENDPOINTS.md`. |
| Candidate metadata and history | `GET /onchain/networks/solana/tokens/{mint}/info` and `GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=7` | The minimum plan for token info is not established in project evidence; holder history is Analyst or above per the reference notes. |

For a mint whose pool is already pinned, `poll:once` uses three CoinGecko requests: holder chart, top holders, and pool details. First-time pool discovery adds one to ten pool-list requests, then pool details if a pool is confirmed. Candidate refresh is cached for 24 hours and has a code-level maximum of 33 requests (one megafilter request plus at most two lookups for each of up to 16 candidates).

The poll workflow sets a 133-request per-run cap and a 20,000-request monthly cap. The default local `COINGECKO_MAX_REQUESTS` is 100, and `.env.example` keeps the local per-run cap at 100; `poll:once` uses that separate run-cap setting. The repository workflow schedules an hourly fallback at minute 17 and allows `workflow_dispatch`. GitHub run history shows dispatched polls at minutes 07 and 37; the external dispatcher itself is not configured in this repository.

Attribution: On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com). Powered by [CoinGecko API](https://www.coingecko.com/en/api/).

## How Solana is used

- Jupiter Swap V2 `/swap/v2/order` and `/swap/v2/build` provide the quote and unsigned transaction instructions.
- The executor checks serialized transactions against Solana's 1,232-byte packet limit. The `simulate-live` path can attach a compact Memo containing a version, mint prefix, verdict, and SHA-256 evidence digest; the compact message is capped at 160 bytes.
- Solana RPC `simulateTransaction` is called with signature verification disabled and recent-blockhash replacement enabled. These commands simulate; they do not sign or send.
- CI's `simulate:watchlist` chooses public holder wallets from stored top-holder snapshots, uses Jupiter and RPC, and sets `EXECUTE_LIVE=false`. This path does **not** attach the compact evidence Memo.
- `guard` is the separately gated live-send command. It requires the execution configuration, a wallet secret for the send path, an EXIT verdict, holdings, trade/impact/slippage limits, cooldown and daily-limit checks, and an absent STOP file. No live send or mainnet confirmation is verified.

## Risk engine and safety gates

Risk decisions are deterministic; the engine does not use price alone or an LLM. Configured thresholds are holder decline of -10% over 24h or -20% over 72h, top-10 concentration increase of +5 percentage points, and pinned-pool reserve decay of -20%. Holder coverage requires 72 hours; point-history factors require comparable observations spanning at least 24 hours. At least two factors must be available; two or more breaches produce EXIT, one produces WATCH, and none produces SAFE. Fewer than two available factors produce INSUFFICIENT_DATA.

The cohort-turnover rule is enabled in `config/policy.json`: during a breached pinned-pool liquidity factor, at least five departed top-10 wallets and at least 2.0 percentage points of net share leaving are required for concentration to be treated as available and breached. It does not change the exact-cohort concentration comparison.

The live-send gate requires `EXECUTE_LIVE=true` plus a positive per-trade maximum, impact and slippage limits, cooldown, daily trade limit, wallet holdings, valid wallet/RPC configuration, and no STOP file. The `.env.example` values are configuration examples, not evidence that a live send has been exercised.

## Verified

- **2026-12-10** — `npm run lint` and `npm run typecheck` passed. `npm test` passed (143 tests across 26 files); `tests/web-export.test.ts` passed separately (17 tests) in both the working checkout and a fresh clone after `npm ci`.
- **2026-12-10** — `npm run lint` and `npm run typecheck` passed with local state present and with `.exitguard/` moved aside. `npm test` passed three times (142 tests across 26 files each): once with local state present and twice with `.exitguard/` moved aside; `docs/simulations/` was absent for both clean-state runs.
- **2026-12-11** — Focused web-export tests, `npm run typecheck`, `npm run lint`, and full `npm test` results are recorded after final validation below.
- **2026-12-10** — Poll workflow run `48485519420` logged six errored mints out of eleven, 63/133 requests used, and monthly usage of 3,409/20,000. Three pool-list responses failed validation because `reserve_in_usd` was null; three reached ten full pages without confirming a final page. The log did not show a request-cap stop or HTTP 429.
- **2026-12-10** — GitHub Actions run history recorded `workflow_dispatch` poll starts at :07 and :37; `.github/workflows/poll.yml` declares the hourly :17 fallback.
- **2026-12-05** — `docs/ENDPOINTS.md` records HTTP 200 results for the listed live CoinGecko REST probes; this verifies access for the configured key at that time, not the account's plan.
- **2026-12-06** — `docs/ENDPOINTS.md` records a successful read-only Jupiter quote probe; it does not verify signing, sending, or transaction confirmation.

## Limits and why

- New mints need comparable history: up to 72 hours for holder factors and at least 24 hours for concentration/liquidity point comparisons. Until then, unavailable factors fail closed.
- The rolling 72-hour holder window means a completed collapse can age out of the evidence and stop appearing as EXIT. A CI outage on **2026-12-10** left gaps in the collected history.
- The dashboard is static and makes no browser API calls; keys remain on the server/CLI side.
- Public-holder simulations use top-holder wallets, not actual position wallets; a mint may have no valid simulatable holder in its saved snapshot.
- Live sends and mainnet confirmations have not been demonstrated. WebSocket OnchainOHLCV has only partial verification and is unused by the risk engine.
- CoinGecko REST credit costs and the configured account's exact plan are unverified.
- In the **2026-12-10** poll run cited above, all six partial errors came from pool discovery: three responses had null `reserve_in_usd` values rejected by the parser, and three searches filled all ten pages without confirming the final page. The run used 63 of 133 per-run requests and 3,409 of the 20,000 monthly requests; neither cap nor a 429 rate limit caused those six errors.
- The suggested **2026-12-09** episode (six wallets out, 8.1 percentage points leaving, liquidity at -31.6%, later SAFE) is omitted: the saved triage report contains no breached-factor figures, and the available local snapshot evidence does not verify that episode or its later recovery.

## reproducibility notes

- No keys: `npm test`, `npm run replay -- slow-rug --execute`, and `npm run agent:triage` (triage reads local snapshots). `npm run export-web` also makes no API requests and exports the local files available.
- CoinGecko access: `probe`, `check`, `watch`, `poll:once`, and `candidates` need the configured CoinGecko base URL, key, and header name.
- `simulate-live` needs CoinGecko Analyst-level access for the holder endpoints, `JUPITER_API_KEY`, `SOLANA_RPC_URL`, `AGENT_WALLET_PUBKEY`, and local snapshots with sufficient history. It also requires the execution configuration values validated by the CLI; it does not need `AGENT_WALLET_SECRET`.
- `simulate:watchlist` needs `JUPITER_API_KEY`, `SOLANA_RPC_URL`, and usable saved top-holder snapshots; it does not make CoinGecko calls.
- `quote-test` uses Jupiter Price V3 and Swap V2 `/order`; the recorded guide says a key is optional under Jupiter's keyless limits. `ws-check` requires its CoinGecko WebSocket configuration and is not used by the engine.
- `guard` is not a demo command: its live-send path additionally needs `AGENT_WALLET_SECRET` and all gates to pass.

## CLI reference, safety disclaimer, and attribution

Available package scripts include `probe`, `check`, `watch`, `poll:once`, `replay`, `guard`, `simulate-live`, `simulate:watchlist`, `agent:triage`, `quote-test`, `verify-report`, `export-web`, `candidates`, and `ws-check`. Argument forms are shown above where relevant; inspect each command's usage output for required positional arguments.

ExitGuard is a hackathon prototype, not financial advice. Signals can be delayed, incomplete, or wrong; do not treat a simulation as a successful trade.

On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com). Powered by [CoinGecko API](https://www.coingecko.com/en/api/). See the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide).
