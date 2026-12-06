# ExitGuard

ExitGuard monitors Solana token holder trends, holder concentration, and pool liquidity using CoinGecko / GeckoTerminal data. Risk decisions are deterministic. This project does not execute trades.

## Setup

```sh
npm install
cp .env.example .env
```

Set `COINGECKO_BASE_URL`, `COINGECKO_API_KEY`, and `COINGECKO_KEY_HEADER` in `.env`. Never commit `.env`. Policy thresholds and minimum history requirements are in [config/policy.json](./config/policy.json).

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

**Replay data is synthetic and clearly labelled `SYNTHETIC`; it is not live market data.** Live `check` and `watch` use real CoinGecko / GeckoTerminal responses. A structural EXIT requires at least two of the holder, concentration, and liquidity factors to breach, with the configured history coverage satisfied. Price alone cannot cause EXIT.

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

## Development

```sh
npm test
npm run typecheck
npm run lint
```

Market data output is provided by CoinGecko / GeckoTerminal.
