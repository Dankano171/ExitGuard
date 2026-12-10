# ExitGuard
Post-entry structural slow-rug monitor for Solana: holder, concentration and liquidity history with a deterministic verdict.

ExitGuard is an autonomous Solana position watcher for slow-rug structure: it watches holder counts, holder-concentration drift, and pinned-pool liquidity decay using CoinGecko onchain data, then evaluates those signals with a deterministic engine before any execution decision. The engine never uses price as a factor by itself and can issue only SAFE, WATCH, EXIT, or INSUFFICIENT_DATA. Every displayed numeric result carries an evidence trace containing an endpoint template, key-free parameters, fetch timestamp, parsed value, and derivation.

## Live demo

Live demo: https://dankano171.github.io/ExitGuard/

## YouTube 

https://youtu.be/emSTfhYCul4?si=ON-c-h1aYsadmRht

### Screenshots


![Live dashboard](docs/1796765596731.jpg)


![Replay chart](docs/1796765575429.jpg)


![Dry-run executor](docs/1796765553202.jpg)

## Run it in 2 minutes

Requirements: Node.js 20 or later and npm. No API keys are needed for this synthetic demo path.

```bash
npm install
cp .env.example .env
npm test
npm run replay -- slow-rug --execute
npm run export-web
python3 -m http.server 4173 --directory web
```

Open [http://localhost:4173](http://localhost:4173). The replay uses synthetic data and stays in dry-run preview mode. It does not create a wallet or send a transaction.

For live CoinGecko data, configure the CoinGecko variables in `.env`. For Jupiter simulations, configure `JUPITER_API_KEY` and `SOLANA_RPC_URL`. The public demo path above does not need them.

| Variable | Used by |
|---|---|
| `COINGECKO_BASE_URL`, `COINGECKO_API_KEY`, `COINGECKO_KEY_HEADER` | CoinGecko-backed commands (`check`, `watch`, `poll:once`, `candidates`, and `simulate-live`) |
| `COINGECKO_MAX_REQUESTS` | Per-client request limit |
| `COINGECKO_RUN_REQUEST_CAP`, `COINGECKO_CREDIT_CAP` | Poll per-run and global request caps |
| `WATCH_CYCLE_INTERVAL_MS` | Optional `watch` polling interval |
| `JUPITER_API_KEY`, `SOLANA_RPC_URL` | Jupiter and real-RPC simulation |
| `AGENT_WALLET_PUBKEY` | Public taker for `simulate-live`; never needed for the public demo |
| `EXECUTE_LIVE`, `MAX_TRADE_USD`, `MAX_IMPACT_PCT`, `MAX_SLIPPAGE_BPS`, `MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS`, `EXIT_COOLDOWN_HOURS`, `MAX_TRADES_PER_DAY`, `STOP_FILE` | Live-executor gates and limits |
| `AGENT_WALLET_SECRET` | Required only by the explicitly enabled live-send path; never used by the demo or CI simulation |

The primary poll trigger is an external cron dispatching the poll workflow every 30 minutes at :07 and :37. GitHub's hourly schedule at :17 is a fallback. The workflow gives CoinGecko credentials only to polling. Its separate `simulate:watchlist` step receives only `JUPITER_API_KEY`, `SOLANA_RPC_URL`, and `EXECUTE_LIVE=false`; it never receives `AGENT_WALLET_SECRET` or an agent wallet public key. This optional step is non-blocking and uses stored top-holder snapshots without extra CoinGecko requests.

Run a live check with a Solana mint:

```bash
npm run check -- <mint>
```

### Run an unsigned live simulation

1. Copy `.env.example` to `.env` if you have not already.
2. Set `COINGECKO_BASE_URL`, `COINGECKO_API_KEY`, and `COINGECKO_KEY_HEADER`; set `JUPITER_API_KEY` and `SOLANA_RPC_URL`; and set `AGENT_WALLET_PUBKEY` to the public key of a wallet holding the mint. Use a mainnet RPC URL to simulate against mainnet state.
3. Keep `EXECUTE_LIVE=false` and the numeric safety settings in `.env.example` or set your own fail-closed limits. `MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS` defaults to `0`. No wallet secret is required.
4. Ensure local snapshots have enough history for the risk factors to be comparable, then run:

   ```bash
   npm run simulate-live -- <mint>
   ```

The command uses live CoinGecko, Jupiter `/order` and `/build`, and Solana RPC `simulateTransaction`. Its compact pipe-delimited Memo is `version|mint-prefix|verdict|full-evidence-SHA-256` and is limited to 160 UTF-8 bytes; the Memo program's documented upper bound is 566 bytes. The command checks serialized transaction size against Solana's 1,232-byte packet limit. If the swap plus compact Memo is still too large after one refreshed `/order` and `/build` retry using `maxAccounts=32`, it simulates the swap without the Memo and a separate memo-only transaction. The live executor is designed to send that memo-only transaction only after the swap confirms; live sends and that confirmation sequence have not been demonstrated. `maxAccounts` is used on `/build`, not `/order`. The command never loads a wallet secret, signs, or sends—even if `EXECUTE_LIVE=true`.

## How Coingecko API is used

ExitGuard reads real CoinGecko onchain responses from fixtures and live requests; it does not invent endpoint fields. The REST paths below are exact relative paths used by the implementation.

| Endpoint | Purpose in ExitGuard | Analyst plan / verification |
|---|---|---|
| `GET /onchain/networks/solana/tokens/{token_address}/holders_chart?days=7` | Holder-count history and 24h/72h holder change | Analyst or above according to the reference; live HTTP 200 verified |
| `GET /onchain/networks/solana/tokens/{token_address}/top_holders?holders=40` | Eligible top-holder addresses and concentration drift | Analyst or above according to the reference; live HTTP 200 verified |
| `GET /onchain/networks/solana/tokens/{token_address}/pools?page={1..10}` | Discover and pin the highest-liquidity pool first seen for a mint | Live path and fields verified; minimum plan not established in project evidence |
| `GET /onchain/networks/solana/pools/{pool_address}?include_composition=true` | Point-in-time pool reserve, base liquidity, quote liquidity | HTTP 200 verified; minimum plan not established in project evidence |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | Optional token price evidence; price is never used as an exit factor | HTTP 200 verified; minimum plan not established in project evidence |
| `GET /onchain/networks/solana/tokens/{token_address}/info` | Candidate token metadata, categories, and holder count | HTTP 200 verified; minimum plan not established in project evidence |
| `GET /onchain/pools/megafilter?...` | Candidate discovery pool filtering | Analyst or above according to the reference; live HTTP 200 verified |
| `GET /onchain/networks/solana/pools/{pool_address}/ohlcv/minute?aggregate=1&limit=100` | Optional probe of minute OHLCV data | HTTP 200 verified; minimum plan not established in project evidence |
| `GET /onchain/wallets/{address}/balances?networks=solana` | Optional read-only wallet-balance research | Analyst or above according to the reference; live HTTP 200 verified |
| `wss://stream.coingecko.com/v1` (`OnchainOHLCV`) | Optional live pool OHLCV stream probe | Basic or above according to the reference; partial live verification only |

Each already-pinned mint uses three CoinGecko requests per poll: holders-chart, top-holders, and pinned-pool details. A first poll also discovers the pinned pool; the recorded fixture counter shows five requests for that case (two pool-list pages plus pool details). The poll refreshes the megafilter candidate screen at most once per 24 hours, using the filters in `config/candidates.json`, and tracks up to 16 additional mints. New candidates remain tracked for at least seven days. The daily screen uses one megafilter call plus at most two calls per candidate (33 maximum). The run cap is 133, sized for 20 first-poll mints at the measured five-call cost plus the 33-call screen; the global cap remains 20,000. The primary poll trigger is an external cron dispatching the workflow every 30 minutes at :07 and :37; GitHub's hourly schedule at :17 is a fallback. Manual dispatch is also supported. The workflow exports and deploys in the same run and records the last poll outcome in the dashboard. REST credit costs and the exact account plan remain unverified. `check` additionally requests onchain token price; the probe command can request pool OHLCV and wallet balances.

Before export, the workflow attempts public-holder transaction simulations using up to eight wallets from each mint's latest stored top-holder snapshot. The step caps itself at 40 Jupiter and 40 RPC calls per run, caches sanitized per-mint results in `.exitguard/simulations/`, and reuses a result for two hours while its risk verdict remains unchanged. It is explicitly dry-run, has no agent wallet credentials, and is configured to continue on failure or timeout so it cannot block export or deployment.

The WebSocket OnchainOHLCV stream fields are only partially verified: live attempts received updates but did not complete three-update verification, and the polling/data engine does not use WebSocket data.

## How Solana is used

- CoinGecko supplies Solana mint, holder, pool, concentration, and liquidity observations; the poller stores snapshots under `.exitguard/`.
- Jupiter Swap V2 `/order` supplies a quote and `/build` supplies transaction instructions. Jupiter credentials are sent in the `x-api-key` header.
- `npm run simulate-live -- <mint>` gets current position data, builds an unsigned swap, adds the compact evidence Memo when it fits, checks serialized size against Solana's 1,232-byte packet limit, then calls the configured RPC's `simulateTransaction` with signature verification disabled and recent-blockhash replacement enabled. On an oversized swap-plus-Memo it refreshes the route once with `maxAccounts=32`, then can simulate the swap and a separate memo-only transaction. This command does not sign or send.
- `npm run simulate:watchlist` takes candidate takers from each mint's stored top-holder snapshot, tries up to eight in order, and uses Jupiter `/order` plus `/build` followed by real-RPC `simulateTransaction`. It stops on the first successful simulation, applies 40-call caps for Jupiter and RPC, and caches sanitized results for two hours.
- The CI watchlist simulation uses public holder wallets, not actual position wallets. It never receives, reads, or requires an agent secret key; `EXECUTE_LIVE=false`, and the step cannot send a transaction. The CI poll run on 2026-12-09 returned PASS simulations for 3 of 4 watched mints; the remaining mint had no simulatable holder.
- The separate `npm run guard -- <mint>` command is the gated live-send path. A live swap and follow-up memo send are not implied by either simulation command.

### Grounded triage

Run `npm run agent:triage` to produce `docs/triage-report.md` and `docs/triage-report.json` from the watchlist's stored holder, concentration, and liquidity snapshots. It makes no CoinGecko requests, uses fixed templates without an LLM key, and includes only deterministic verdicts and breached-factor figures tied to evidence endpoints and fetch times. The validator checks each figure and endpoint against that mint's stored risk evidence before either report is written; invalid output fails closed. Running `npm run candidates` separately stores its megafilter screening result in `.exitguard/candidate-screening.json`, which triage includes when available. Any LLM credentials are ignored; no rephrasing request is made.

## Safety model

Live execution is dry-run by default. The executor refuses unless every applicable gate passes:

| Gate | Default |
|---|---|
| `EXECUTE_LIVE` | `false` |
| `MAX_TRADE_USD` | `5` USD |
| `MAX_IMPACT_PCT` | `3` percent |
| `MAX_SLIPPAGE_BPS` | `300` basis points |
| `MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS` | `0` micro-lamports per compute unit |
| `EXIT_COOLDOWN_HOURS` | `6` hours |
| `MAX_TRADES_PER_DAY` | `2` |
| STOP file | A file named `STOP`, or `STOP_FILE` if configured |

Required safe configuration also includes `SOLANA_RPC_URL`, `AGENT_WALLET_PUBKEY`, and `AGENT_WALLET_SECRET` for an actually enabled live send. The secret is read only inside the live-send path, never logged or persisted. CoinGecko, Jupiter, wallet, and execution environment variables are secrets-only; CI polls never receive wallet secrets or execute-live authorization.

Numeric guards are fail closed. A missing, non-finite, negative, or wrongly shaped numeric value refuses the operation. Absolute price-impact comparison is used for the impact gate. Stop-file presence, missing holdings, cooldown failure, daily-limit failure, and missing configuration all block execution. The default compact memo is capped at 160 UTF-8 bytes; all memo transactions enforce the 566-byte program limit.

## Risk engine rules

The deterministic factors and thresholds are configured in `config/policy.json`:

| Factor | Threshold | Coverage |
|---|---:|---|
| Holder decline 24h | `-10%` | 72h holder history |
| Holder decline 72h | `-20%` | 72h holder history |
| Top-10 concentration drift | `+5` percentage points | 24h, at least 2 comparable snapshots |
| Pinned-pool reserve decay | `-20%` | 24h, at least 2 pinned-pool snapshots |
| Top-10 cohort turnover during liquidity decay | At least `5` departed wallets and `2.0` pp net share leaving | Comparable top-10 snapshots; only when pinned-pool reserve decay is breached |

When pinned-pool reserve decay is breached, the enabled turnover rule promotes concentration to AVAILABLE and BREACHED with reason `cohort turnover during liquidity decay` only when both configured thresholds are met. It fails closed if any count or share is missing or non-finite. Both thresholds (`turnoverMinWallets`, default `5`, and `turnoverMinNetSharePp`, default `2.0`) and the `enabled` flag are configured in `config/policy.json`. Every evaluation evidences departed and entrant wallet counts, both supply shares, net share leaving the top 10, the compared snapshot timestamps, and both thresholds. This rule does not alter the exact-cohort comparison used for concentration drift.

Weights are 40/30/30 for holder/concentration/liquidity. A factor with insufficient or non-comparable history is UNAVAILABLE and cannot force INSUFFICIENT_DATA by itself. At least two factors must be available. Two or more available breaches produce EXIT, exactly one produces WATCH, and no breaches produce SAFE. Fewer than two available factors produce INSUFFICIENT_DATA. Price alone never contributes.

## Architecture

```text
CoinGecko REST / onchain endpoints
                |
                v
       tiered poller or check
                |
                v
     append-only snapshot store
    .exitguard/snapshots/*.jsonl
                |
                v
 deterministic risk engine
      coverage + evidence
                |
        +-------+-------+
        v               v
  report / executor  web export
  Jupiter + Solana   web/data/*.json
```

## What is built

- Deterministic cohort-turnover evidence and the configured liquidity-decay interaction, preserving exact-cohort concentration comparisons.
- Executor previews in the exported dashboard, including sanitized simulation results and dry-run/live-snapshot status.
- Public-holder watchlist simulations using Jupiter and real Solana RPC simulation, with bounded calls and sanitized caching.
- Up to 16 additional megafilter candidates in the tracked universe, retained for at least seven days and included in the exported dashboard summary.
- A searchable portfolio verdict check that preselects the pinned watchlist and rolls up counts from static exported data only; judges can try it on the [dashboard](https://dankano171.github.io/ExitGuard/).
- A phone-first static dashboard with verdict-priority sorting, a collapsed warming-up group, EXIT-to-preview navigation, and success/partial/failure poll status. Freshness is based on the latest exported observation, and partial runs include the number of errored mints; export tests use an isolated three-mint fixture for each poll outcome.
- Poll-health reporting and an external cron dispatch every 30 minutes at :07 and :37, with GitHub's hourly schedule as a fallback.
- CoinGecko snapshots, deterministic risk evaluation, synthetic replay, and static dashboard export.
- Grounded triage builds evidence-linked Markdown and JSON reports from stored watchlist snapshots; run `npm run agent:triage` to generate and inspect them.

## Verified

- On 2026-12-10, `npm run lint` and `npm run typecheck` passed. `npm test` passed normally and with `.exitguard/` moved aside, reporting 140 passing tests across 26 test files in both runs. `docs/simulations/` was absent for the clean-state run. The web export tests cover success, partial, and failure poll outcomes; portfolio counts from a controlled fixture; verdict ordering; warming-up display; attribution; and local-only browser assets.
- CI poll run on 2026-12-09 produced PASS simulations for 3 of 4 watched mints; the remaining mint had no simulatable public holder.

## Limits and why

- Triage reads stored snapshots only and makes no live CoinGecko requests; without adequate comparable history, risk factors can be unavailable. Concentration drift and pinned-pool liquidity decay require comparable snapshots spanning 24 hours.
- Newly tracked mints are evaluated only with samples at or after their tracking start. All factors stay UNAVAILABLE and the verdict stays INSUFFICIENT_DATA until enough comparable history is accumulated; this avoids treating pre-tracking chart backfill as observed position history.
- The dashboard's overall data age reflects the newest exported observation; check individual card ages when one mint may have older data. A partial poll status reports errored mints even when the remaining poll results were exported. The poll-status export tests use explicit temporary input paths and fixed fixtures, so they do not depend on `.exitguard/` or `docs/simulations/` contents.
- The per-run cap is based on the measured five-call first-poll path; if a pool requires more than the recorded two discovery pages, the cap can stop polling before all tracked mints finish. Failed requests remain visible as poll errors.
- The triage command was validated by tests but was not run against the current local snapshot store; generated reports depend on the snapshots available where it is run. Cached candidate screening is optional and appears only if `npm run candidates` has produced its cache.
- CI simulations use public holder wallets, not actual position wallets. The 2026-12-09 run had no simulatable holder for one mint, and that result does not verify other mints, routes, or RPC providers.
- The public-holder `simulate:watchlist` path builds and simulates an unsigned Jupiter Swap V2 transaction but does not attach the compact SHA-256 evidence Memo; that memo is built by the separate `simulate-live` path.
- No live swap send, evidence-memo send, or final transaction confirmation has been demonstrated; live sends remain gated until explicitly configured and the required EXIT verdict is available.
- WebSocket OnchainOHLCV is only partially verified: live attempts received updates but did not complete the required three-update verification. The risk engine does not use it.
- CoinGecko REST credit costs, account-specific rate-limit headers, and the configured account's exact plan are unverified.
- A confirmed swap followed by a failed memo send, wallet fee balance, and live-send recovery behavior have not been demonstrated.

## Attribution and caveats

On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com). Powered by [CoinGecko API](https://www.coingecko.com/en/api/).

Attribution guide: https://brand.coingecko.com/resources/attribution-guide

This project is a hackathon prototype, not financial advice. ExitGuard can be wrong, delayed, or incomplete.
