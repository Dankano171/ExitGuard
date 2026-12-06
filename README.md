# ExitGuard

ExitGuard monitors Solana token holder trends, holder concentration, and pool liquidity using CoinGecko / GeckoTerminal data. Risk decisions are deterministic. The guarded executor is dry-run by default.

## Setup

```sh
npm install
cp .env.example .env
```

Set `COINGECKO_BASE_URL`, `COINGECKO_API_KEY`, and `COINGECKO_KEY_HEADER` in `.env`. Never commit `.env`. Policy thresholds, factor availability, and minimum history requirements are in [config/policy.json](./config/policy.json) and [docs/RISK-POLICY.md](./docs/RISK-POLICY.md).

## Commands

Check a token once and print the compact factor report:

```sh
npm run check -- <tokenAddress>
```

Print the complete report, including full raw evidence, for later UI use:

```sh
npm run check -- <tokenAddress> --json
```

The repository `.npmrc` keeps npm's command banner off stdout so JSON mode remains machine-readable.

Watch one or more comma-separated token addresses. Holder chart and top-holder data poll every 30 minutes; pool liquidity polls every 5 minutes. Poll schedules and the cumulative request counter persist across restarts under `.exitguard/`. The default cumulative request cap is 20,000; override with `COINGECKO_CREDIT_CAP`.

```sh
npm run watch -- <addr1,addr2>
```

Replay deterministic scenarios through the same risk engine used in live mode:

```sh
npm run replay -- healthy
npm run replay -- slow-rug
npm run replay -- price-crash
npm run replay -- slow-rug --json
```

**Replay data is synthetic and clearly labelled `SYNTHETIC`; it is not live market data.** Live `check` and `watch` use real CoinGecko / GeckoTerminal responses. A structural verdict needs at least two available factors by default. A factor with insufficient or non-comparable history is marked UNAVAILABLE and ignored; if fewer than two factors are available, the verdict is INSUFFICIENT_DATA. Of the available factors, two or more breaches produce EXIT, one produces WATCH, and none produces SAFE. Price is informational and never affects availability or verdicts. The configured numeric breach thresholds are unchanged.

Top-holder concentration excludes configured LP/pool/burn/exchange labels, then follows the same ten eligible wallet addresses from the start to the end of each comparison window. Liquidity history is pinned to the highest-reserve pool found during first-sight discovery and only snapshots for that pool are compared.

Check a live OnchainOHLCV stream (requires WebSocket access on the API plan):

```sh
npm run ws-check
npm run ws-check -- <poolAddress> 1s
```

Discover qualifying Solana pool candidates:

```sh
npm run candidates
```

Candidate discovery filters pools to $100,000–$3,000,000 liquidity, $30,000–$2,000,000 24-hour volume, and 14–180 days old. It excludes configured stablecoin, wrapped-asset, tokenized-stock, and liquid-staking categories/symbols in [config/candidates.json](./config/candidates.json), then requires 1,000–150,000 holders and at least six days of holders-chart history. Results are sorted by seven-day holder-count change, most negative first. The command enriches at most six tokens and uses at most 13 requests; it prints the actual request count at completion. Candidate metrics include compact CoinGecko / GeckoTerminal evidence.

## Static demo

Export the current local watchlist snapshots and the built-in synthetic scenarios, then open [web/index.html](./web/index.html) directly in a browser. The exporter writes derived-only JSON under `web/data/` and a small local data bundle so it also works with the browser's `file://` restrictions:

```sh
npm run export-web
```

The export contains computed risk metrics and compact evidence references only; it does not include raw API responses, stored snapshots, keys, wallet data, or reports. Refresh the export after polling to update live status. Replay data is always labelled `SYNTHETIC`.

Live demo: **https://<user>.github.io/ExitGuard/** (replace `<user>` with the GitHub account or organization owner). The Pages workflow updates it after a successful `CoinGecko poll` run, on a manual workflow dispatch, or when files under `web/**` are pushed to `main`.

## Guarded exit (Phase 3)

Get a wallet-free, read-only quote for approximately a USD amount of a mint into USDC:

```sh
npm run quote-test -- <mint> <usd>
```

The quote test uses Jupiter Price V3 once to estimate token units and then makes exactly one quote-only Swap V2 `/order` request. It makes no wallet lookup, build, simulation, signing, or send. It prints the request count (two total requests when successful).

Run a live risk check and prepare an exit quote. The default is dry-run: it reads the configured wallet balance, gets a Jupiter quote and build, simulates the transaction, prints each guard, then stops without signing or sending:

```sh
npm run guard -- <mint>
```

Jupiter V2 quote and build requests use `https://api.jup.ag` with the key in the `x-api-key` header. The key must be provided as `JUPITER_API_KEY`; create it at the [Jupiter Developer Portal](https://developers.jup.ag/portal). Keep it in `.env`, never in command-line arguments or logs.

Live execution requires explicitly setting `EXECUTE_LIVE=true` and every limit and wallet variable below. The defaults shown are conservative example values from `.env.example`; the application refuses to start the executor if required configuration is missing or invalid. `AGENT_WALLET_SECRET` is read only after every refusal gate and the transaction simulation pass. The STOP switch is a file named `STOP` in the working directory; its presence blocks sending. Cooldowns and confirmed trade counts are persisted in `.exitguard/executor-state.json`.

| Variable | Safe example/default | Purpose |
|---|---:|---|
| `EXECUTE_LIVE` | `false` | Must be explicitly changed to `true` to allow a send |
| `JUPITER_API_KEY` | empty; required | Jupiter API key, sent only in `x-api-key` |
| `SOLANA_RPC_URL` | empty; required | Read-only checks, simulation, submission, and confirmation |
| `AGENT_WALLET_PUBKEY` | empty; required | Public key used for balance checks and fee payer |
| `AGENT_WALLET_SECRET` | empty; required only for live send | Base58 wallet secret; never logged or written |
| `MAX_TRADE_USD` | `5` | Maximum quoted USDC value per exit |
| `MAX_IMPACT_PCT` | `3` | Maximum absolute Jupiter price impact, in percent |
| `MAX_SLIPPAGE_BPS` | `300` | Maximum slippage in basis points |
| `EXIT_COOLDOWN_HOURS` | `6` | Minimum time between exits for the same mint |
| `MAX_TRADES_PER_DAY` | `2` | Maximum confirmed exits in a UTC day |
| `STOP_FILE` | `STOP` | Optional path for the emergency stop file |

An eligible live exit requires an `EXIT` verdict, sufficient risk-data coverage, a token balance, every configured trade/impact/slippage/cooldown/daily-limit check to pass, no STOP file, and a successful Solana simulation. The swap is sent through the configured RPC only after simulation. After confirmation, ExitGuard stores the full evidence JSON under ignored `reports/`, hashes it with SHA-256, and sends a separate SPL Memo transaction containing the version, mint, verdict, hash, and endpoint paths. The memo transaction is simulated before it is sent. Verify a saved report with:

```sh
npm run verify-report -- reports/<timestamp>.json <sha256>
```

The synthetic replay can exercise the same dry-run executor path with a mocked quote. It never uses a wallet, network, signing, or transaction sender:

```sh
npm run replay -- slow-rug --execute
npm run replay -- slow-rug --execute --json
```

**WARNING: Setting `EXECUTE_LIVE=true` can spend real funds and incur network, rent, swap, or transaction costs.** This is a hackathon prototype, not financial advice. Review the code, wallet, limits, RPC, and STOP procedure before enabling live execution. Solana's official `simulateTransaction` reference could not be fetched during implementation due to HTTP 429; see [docs/ENDPOINTS.md](./docs/ENDPOINTS.md) for verification details and unverified assumptions.

## Running on GitHub Actions

The [poll workflow](./.github/workflows/poll.yml) polls `watchlist.txt` every 30 minutes and can also be started manually. Edit that file so it contains one Solana mint per line. In repository **Settings → Secrets and variables → Actions**, add these repository secrets:

- `COINGECKO_API_KEY`
- `COINGECKO_BASE_URL`
- `COINGECKO_KEY_HEADER`

To run it manually, open **Actions → CoinGecko poll → Run workflow**. The first run bootstraps holder history from `holders_chart`; point-in-time concentration and liquidity have only one sample, so `INSUFFICIENT_DATA` is expected until later polls. Poll state is restored from and saved to the Actions cache, and uploaded as a downloadable artifact retained for 14 days.

The workflow runs 48 times per day. Each warmed-up mint uses 3 requests per run (holders chart, top holders, and pinned-pool details), or `3 × mints × 48` requests per day. First sight adds pool discovery: one request per page, scanning at most 10 pages and stopping once the final page is confirmed. So the first run uses at most `13 × mints` requests; actual cost is lower when discovery spans fewer pages. The per-run cap defaults to 100 requests and can be set with `COINGECKO_RUN_REQUEST_CAP`; the cumulative persisted cap defaults to 20,000 and can be set with `COINGECKO_CREDIT_CAP`. Failed individual requests are logged and do not fail the poll.

## Development

```sh
npm test
npm run typecheck
npm run lint
```

Market data output is provided by CoinGecko / GeckoTerminal.
