# CoinGecko endpoint probe

## Probe status

The live REST probe completed successfully with HTTP `200` responses for the endpoints listed below on 2026-12-05 (probe report generated at `23:24:13Z`). A later `npm run check` also completed all five HTTP requests. Response bodies are saved in `fixtures/`, and status/header metadata is in `fixtures/probe-report.json`. Each check is capped at five HTTP attempts.

The paths and documented fields below are sourced from the official CoinGecko API reference (the Docs MCP was not connected in this environment). Successful REST responses confirm access for the configured key at probe time.

The probe uses the documented Solana token `Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump` (Pippin) and discovers its top pool before querying pool-specific endpoints.

## REST endpoints

The base URL is configured by `COINGECKO_BASE_URL`. All paths below are relative to that base. Authentication is sent only in the configured `COINGECKO_KEY_HEADER` header; the key is never put in the URL.

| Purpose | Exact path and parameters | Documented fields | Key access / result |
|---|---|---|---|
| Top holders | `GET /onchain/networks/solana/tokens/{address}/top_holders?holders=40` | `data.attributes.last_updated_at`; `holders[].rank`, `address`, `amount`, `percentage`, `value`, `label` | HTTP 200; live key access **VERIFIED**. Check requests the documented Solana maximum of 40 to allow label exclusions before computing top 10. Reference says Analyst plan and above. |
| Holder history | `GET /onchain/networks/solana/tokens/{token_address}/holders_chart?days=7` | `data.attributes.token_holders_list` (`[timestamp, holder_count]` pairs); `meta.token.name`, `symbol`, `address` | HTTP 200; live key access **VERIFIED**. Reference says Analyst plan and above. |
| Top-pool discovery | `GET /onchain/networks/solana/tokens/{token_address}/pools?page=1` | `data[].attributes.address`, `name`, `reserve_in_usd`, `volume_usd` | HTTP 200; used to choose the pool for the next two calls. |
| Pool details / liquidity | `GET /onchain/networks/solana/pools/{address}?include_composition=true` | `data.attributes.address`, `name`, `reserve_in_usd`, `base_token_balance`, `quote_token_balance`, `base_token_liquidity_usd`, `quote_token_liquidity_usd` | HTTP 200. |
| Pool OHLCV (minute) | `GET /onchain/networks/solana/pools/{pool_address}/ohlcv/minute?aggregate=1&limit=100` | `data.attributes.ohlcv_list` (`[timestamp, open, high, low, close, volume]`); `meta.base`, `meta.quote` | HTTP 200. |
| Onchain token price | `GET /onchain/simple/networks/solana/token_price/{addresses}` | `data.attributes.token_prices`; optionally `market_cap_usd`, `h24_volume_usd`, `h24_price_change_percentage`, `total_reserve_in_usd`, `last_trade_timestamp` | HTTP 200. |
| Wallet balances | `GET /onchain/wallets/{address}/balances?networks=solana` | `data.attributes.wallet_address`, `total_value_usd`, `total_holdings`, `networks[]`, `balances[]` | HTTP 200; live key access **VERIFIED**. Reference says Analyst plan and above; probe used the first returned top-holder wallet. |

`{address}`/`{token_address}` are the documented token or pool addresses as appropriate. The probe preserves response bodies in same-named fixture JSON files. HTTP status, returned field names, and response headers are recorded in `fixtures/probe-report.json`.

## Candidate discovery endpoints

The `npm run candidates` command uses at most 13 REST requests: one pool listing and up to six each of token-info and holders-chart requests. The client enforces a 14-request cap, below the requested 15-request ceiling. The listing returns up to 20 pools per page and the command reads only page 1 sorted by descending 24-hour volume. The printed list is limited to six complete, unique candidates so the holder-count and history lookups stay within budget.

| Purpose | Exact path and parameters | Documented fields | Key access / result |
|---|---|---|---|
| Filter Solana pools | `GET /onchain/pools/megafilter?networks=solana&include=base_token,quote_token&page=1&sort=h24_volume_usd_desc&reserve_in_usd_min=100000&reserve_in_usd_max=3000000&h24_volume_usd_min=30000&h24_volume_usd_max=2000000&pool_created_hour_min=336&pool_created_hour_max=4320` | Pool `data[].attributes.address`, `pool_created_at`, `reserve_in_usd`, `volume_usd.h24`, and `relationships.base_token.data.id`; token `included[].attributes.address`, `symbol`, `name` | HTTP 200 live **VERIFIED** on 2026-12-06. Analyst plan or above per docs. Candidate validation rechecks liquidity $100k–$3M, volume $30k–$2M, and age 14–180 days. The base token of each matching pool is treated as the candidate token. A real response is saved as `fixtures/candidates-pools-response.json`. |
| Retrieve holder count and categories | `GET /onchain/networks/solana/tokens/{address}/info` | `data.attributes.address`, `name`, `symbol`, `categories`, `holders.count` | HTTP 200 live **VERIFIED** on 2026-12-06. Holder data is in beta. Only 1,000–150,000 holders qualify; missing/mismatched values and denylisted category/name/symbol values exclude a candidate. |
| Retrieve holder trend | `GET /onchain/networks/solana/tokens/{token_address}/holders_chart?days=7` | `data.attributes.token_holders_list` (`[timestamp, holder_count]` pairs) | Path and response fields **VERIFIED** by the real `fixtures/holders-chart.json` probe. A candidate needs at least six days of observations within the seven-day response window. Percent change is computed from its first and last observed counts, then candidates are sorted ascending (declines first). |

All endpoints use `COINGECKO_BASE_URL` and the configured API key header. Candidate filters and the denylist are configurable in `config/candidates.json`; category/name substring matching and exact/substring symbol matching are heuristic exclusion filters. Each printed numeric value includes its endpoint, key-free parameters, fetch timestamp, raw value, and JSON pointer. The live pool response was a JSON object with `data` (20 pool objects) and `included` (13 token objects), joined by relationship ID. No request-credit cost or rate-limit headers for these calls have been confirmed; **UNVERIFIED**.

## WebSocket

`wss://stream.coingecko.com/v1`, channel `OnchainOHLCV`; subscribe with `{"command":"subscribe","identifier":"{\"channel\":\"OnchainOHLCV\"}"}` and send `{"command":"message","identifier":"{\"channel\":\"OnchainOHLCV\"}","data":"{\"network_id:pool_addresses\":[\"solana:{pool_address}\"],\"interval\":\"1s\",\"token\":\"base\",\"action\":\"set_pools\"}"}`. `npm run ws-check -- [poolAddress] [interval]` defaults to the top pool in `fixtures/top-pools.json` and a documented `1s` interval.

Documented update fields: `ch`, `n`, `pa`, `to`, `i`, `o`, `h`, `l`, `c`, `v`, `t`. Two live attempts each received one actual update but timed out before three messages; stream verification is therefore **PARTIAL / UNVERIFIED**. The script appends field observations and marks them **VERIFIED** only after three matching pool updates.

## Rate limits and credits

- CoinGecko documentation states Demo plan rate limit is 100 requests/minute; paid plans vary by plan. All requests, including 4xx/5xx, count toward rate limits.
- No request-specific credit cost is published on the endpoint reference pages consulted. Per-endpoint credit costs are **UNVERIFIED**.
- The WebSocket documentation states Basic and above include 0.1 credit per response and allow up to 100 token or pool subscriptions per channel per socket (Basic plan: up to 5 concurrent sockets; Analyst and above: up to 10).
- The Phase 1 check used five REST requests. The two WebSocket attempts received two data updates total; the documented rate implies an estimated 0.2 credits for those updates. Control-frame billing and exact account credit debit are **UNVERIFIED**.
- No rate-limit or credit-cost response headers were present in the recorded REST responses. The probe did observe ordinary cache headers: `cache-control`, `cf-cache-status`, `date`, and `x-request-id`. Cache TTL values varied by endpoint; for example, pool detail had `max-age=30, ... s-maxage=10`, while token price had `max-age=0, private, must-revalidate`.
- The references consulted do not specify rate-limit response header names or per-endpoint REST credit costs. REST credit usage is **UNVERIFIED**.
- Wallet balances, top holders, and holder history each require Analyst plan or above according to their reference pages. All three returned HTTP 200 on the configured key; the account's exact plan name is **UNVERIFIED**.

## Official references

- [Top Token Holders](https://docs.coingecko.com/reference/top-token-holders-token-address)
- [Historical Token Holders Chart](https://docs.coingecko.com/reference/token-holders-chart-token-address)
- [Top Pools by Token Address](https://docs.coingecko.com/reference/top-pools-contract-address)
- [Specific Pool Data](https://docs.coingecko.com/reference/pool-address)
- [Pool OHLCV](https://docs.coingecko.com/reference/pool-ohlcv-contract-address)
- [Onchain Token Price](https://docs.coingecko.com/reference/onchain-simple-price)
- [Wallet Token Balances](https://docs.coingecko.com/reference/wallet-token-balances)
- [Pools Megafilter](https://docs.coingecko.com/reference/pools-megafilter)
- [Tokens Data by Token Addresses](https://docs.coingecko.com/reference/tokens-data-contract-addresses) (supports up to 50 addresses, but its documented response does not provide holder counts)
- [Token Info by Token Address](https://docs.coingecko.com/reference/token-info-contract-address)
- [WebSocket OnchainOHLCV](https://docs.coingecko.com/websocket/onchainohlcv)
- [Errors and Rate Limits](https://docs.coingecko.com/docs/errors-and-rate-limits)

### PARTIAL / UNVERIFIED WebSocket update fields (2026-12-05T23:37:05.517Z)

Observed in 1 live update(s); the required three-update verification was not completed:

- `c`: close price in USD
- `ch`: channel type
- `h`: high price in USD
- `i`: candle interval
- `l`: low price in USD
- `n`: network identifier
- `o`: open price in USD
- `pa`: pool address
- `t`: candle open timestamp in Unix seconds
- `to`: base or quote token side
- `v`: volume in USD

### PARTIAL / UNVERIFIED WebSocket update fields (2026-12-05T23:45:52.049Z)

Observed in 2 live update(s); the required three-update verification was not completed:

- `c`: close price in USD
- `ch`: channel type
- `h`: high price in USD
- `i`: candle interval
- `l`: low price in USD
- `n`: network identifier
- `o`: open price in USD
- `pa`: pool address
- `t`: candle open timestamp in Unix seconds
- `to`: base or quote token side
- `v`: volume in USD

