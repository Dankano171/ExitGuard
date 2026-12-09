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

## Quick start

Requirements: Node.js 20 or later and npm.

Tested on Node 24 (CI uses Node 24).

```bash
npm install
cp .env.example .env
npm test
npm run replay -- slow-rug --execute
npm run export-web
python3 -m http.server 4173 --directory web
```

Open `http://localhost:4173`.

The replay and static demo need no API keys. `npm run replay -- slow-rug --execute` uses synthetic data and stays in dry-run preview mode. It does not create a wallet or send a transaction.

For live market data, set these variables in `.env`:

| Variable | Required by |
|---|---|
| `COINGECKO_BASE_URL` | `check`, `watch`, `poll:once`, and candidate discovery |
| `COINGECKO_API_KEY` | Live CoinGecko requests |
| `COINGECKO_KEY_HEADER` | Header name used for CoinGecko authentication |
| `JUPITER_API_KEY` | Optional CI public-holder simulation step |
| `SOLANA_RPC_URL` | Optional CI public-holder simulation step |

The poll workflow gives CoinGecko credentials only to polling. Its separate `simulate:watchlist` step receives only `JUPITER_API_KEY`, `SOLANA_RPC_URL`, and `EXECUTE_LIVE=false`; it never receives `AGENT_WALLET_SECRET` or an agent wallet public key. This optional step is non-blocking and uses stored top-holder snapshots without extra CoinGecko requests.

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

The command uses live CoinGecko, Jupiter `/order` and `/build`, and Solana RPC simulation. Its compact pipe-delimited Memo is `version|mint-prefix|verdict|full-evidence-SHA-256` and is limited to 160 UTF-8 bytes; the separate 566-byte limit remains the Memo program's upper bound. The command prints the gate trace, final transaction size, `unitsConsumed`, Jupiter `outAmount`, and `priceImpactPct`. If the swap plus compact Memo is still too large after one refreshed `/order` and `/build` retry using the documented lower `maxAccounts=32`, it simulates the swap without the Memo and a separate memo-only transaction. The live executor sends that memo-only transaction only after the swap confirms. Full evidence JSON remains in the off-chain report. `maxAccounts` is supported by `/build`, not `/order`, so the refreshed `/order` uses its documented parameters without that option. The command never loads a wallet secret, signs, or sends—even if `EXECUTE_LIVE=true`. The checked-in Jupiter response fixtures are used only by offline unit tests. RPC/provider simulation behavior has not been live-demonstrated.

## How CoinGecko API is used

ExitGuard reads real CoinGecko onchain responses from fixtures and live requests; it does not invent endpoint fields. The REST paths below are exact relative paths used by the implementation.

| Endpoint | Purpose in ExitGuard | Plan / verification |
|---|---|---|
| `GET /onchain/networks/solana/tokens/{token_address}/holders_chart?days=7` | Holder-count history and 24h/72h holder change | Analyst or above according to the reference; live HTTP 200 verified |
| `GET /onchain/networks/solana/tokens/{token_address}/top_holders?holders=40` | Eligible top-holder addresses and concentration drift | Analyst or above according to the reference; live HTTP 200 verified |
| `GET /onchain/networks/solana/tokens/{token_address}/pools?page={1..10}` | Discover and pin the highest-liquidity pool first seen for a mint | Path and fields verified in the probe; poller implementation verified by tests |
| `GET /onchain/networks/solana/pools/{pool_address}?include_composition=true` | Point-in-time pool reserve, base liquidity, quote liquidity | HTTP 200 verified |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | Optional token price evidence; price is never used as an exit factor | HTTP 200 verified |
| `GET /onchain/wallets/{address}/balances?networks=solana` | Read-only wallet-balance research | Analyst or above according to the reference; live HTTP 200 verified |
| `GET /onchain/pools/megafilter?...` | Candidate discovery pool filtering | HTTP 200 live verified; candidate command uses at most 13 requests |

The normal live check makes five HTTP requests. `npm run poll:once` makes holders-chart, top-holders, and pinned-pool-detail requests for each mint, plus first-sight pool discovery if no pool address is stored. The primary poll trigger is an external cron dispatching the workflow every 30 minutes at :07 and :37; GitHub's hourly schedule at :17 is a fallback. Manual dispatch is also supported, and GitHub scheduled events are best-effort and may be delayed or skipped. The workflow exports and deploys in the same run, caps polling at 100 requests per run and 20,000 requests globally, and records the last poll outcome in the dashboard. CoinGecko REST credit costs were not verified, so request counts are a conservative operational budget rather than confirmed account credit debits. Candidate discovery is capped below 15 requests.

Before export, the workflow attempts public-holder transaction simulations using up to eight wallets from each mint's latest stored top-holder snapshot. The step caps itself at 40 Jupiter and 40 RPC calls per run, caches sanitized per-mint results in `.exitguard/simulations/`, and reuses a result for two hours while its risk verdict remains unchanged. It is explicitly dry-run, has no agent wallet credentials, and is configured to continue on failure or timeout so it cannot block export or deployment.

The WebSocket OnchainOHLCV script and stream fields are honest partial/unverified status: live attempts received updates but did not complete three-update verification, and the polling/data engine does not use WebSocket data.

## How Solana is used

- CoinGecko onchain endpoints supply Solana mint, holder, pool, concentration, and liquidity data. The onchain poller stores snapshots under `.exitguard/`.
- Jupiter Swap V2 `/order` supplies a quote. Jupiter `/build` supplies the raw transaction instructions. `JUPITER_API_KEY` is sent only as `x-api-key`.
- `npm run simulate-live -- <mint>` runs live position checks, risk evaluation, Jupiter quote/build requests, and unsigned Solana RPC `simulateTransaction`. It requests `replaceRecentBlockhash: true` and `sigVerify: false`, prefers the compact evidence-hash Memo in the swap transaction, and falls back to simulating a memo-only transaction if needed after one smaller-route retry. It applies a compute-unit limit of 1.2x simulated usage capped at 1,400,000 units. The default `MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS=0` clamps the priority fee to zero.
- `npm run simulate:watchlist` runs an unsigned public-holder simulation for each watched mint using stored top-holder addresses, with per-run request caps and sanitized two-hour result caching. It neither reads nor requires an agent wallet and never sends transactions.
- `simulate-live` is strictly simulation-only and never loads a wallet secret, signs, or sends, regardless of `EXECUTE_LIVE`. The separate `npm run guard -- <mint>` command is the gated live-send path.
- A confirmed swap is followed by a separate SPL Memo-only transaction containing `version|mint-prefix|verdict|full-evidence-SHA-256`. The full evidence JSON stays in the off-chain report; the generated memo is at most 160 UTF-8 bytes, within the 566-byte program cap.
- Live execution expects a dedicated `AGENT_WALLET_PUBKEY` and loads `AGENT_WALLET_SECRET` only in the live-send path.

The quote/test and fixture-backed build/simulation paths are implemented and have unit tests. Jupiter live quote probing has been verified for one mint. Live Jupiter builds, wallet-balance checks, and RPC simulation remain unverified; live sends, memo sends, and final confirmation have not been demonstrated.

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

## Built during the hackathon

ExitGuard was built beginning 5 Dec 2026. The major pieces are the CoinGecko client and probes, data normalizers and evidence ledger, append-only snapshot store, deterministic risk engine, scenario replay, poller and GitHub Actions poll, candidate discovery, static web dashboard and exporter, Jupiter read-only quote test, guarded executor, simulation, memo/report support, and secret-redaction tests.

## Known limitations

- GitHub Actions uses a cache rather than durable database state; cache misses require bootstrap, and stale cache or cron delays can make coverage incomplete.
- Concentration and liquidity require 24h comparable history by default. Holder history requires 72h.
- CoinGecko response credit costs and account-specific rate-limit headers remain unverified.
- WebSocket OnchainOHLCV remains partial/unverified and is unused in the risk engine.
- Solana's `simulateTransaction` documentation could not be fetched during development due to documentation access limitations; live simulation behaviour is unverified.
- Jupiter live-build, live-send, and account-plan behavior are not demonstrated.
- No wallet-connect UI is included; an agent wallet is environment-configured.
- `npm audit` reports 4 moderate transitive advisories via `@solana/web3.js` (`stream-json`, `uuid`); fixes require a breaking upgrade and are assessed low risk for a local agent.
- The guard and check CLIs evaluate only the local snapshot store. The published dashboard uses the history accumulated by the GitHub Actions poller, so the two can differ.
- `simulate-live` is unit-tested with local Jupiter response fixtures and a mocked RPC; no live Solana RPC simulation has been demonstrated. Keep the existing RPC behavior marked unverified until a real invocation succeeds.

## Attribution and caveats

On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com). Powered by [CoinGecko API](https://www.coingecko.com/en/api/).

Attribution guide: https://brand.coingecko.com/resources/attribution-guide

This project is a hackathon prototype, not financial advice. ExitGuard can be wrong, delayed, or incomplete.
