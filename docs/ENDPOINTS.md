# CoinGecko endpoint probe

## Probe status

Live probing is **UNVERIFIED**: no `COINGECKO_API_KEY`, base URL, or key-header configuration was present when this phase ran. No live response fixtures or observed HTTP status/rate-limit headers were available. Run `npm run probe` with a configured CoinGecko key to create the JSON fixtures and `fixtures/probe-report.json`. Without configuration, the script writes explicitly marked `UNVERIFIED` placeholders and a status table instead of issuing requests.

The paths and fields below are sourced from the official CoinGecko API reference (the Docs MCP was not connected in this environment). Documentation availability does not confirm that the configured key has plan access or that a request succeeds.

The probe uses the documented Solana token `Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump` (Pippin) and discovers its top pool before querying pool-specific endpoints.

## REST endpoints

The base URL is configured by `COINGECKO_BASE_URL`. All paths below are relative to that base. Authentication is sent only in the configured `COINGECKO_KEY_HEADER` header; the key is never put in the URL.

| Purpose | Exact path and parameters | Documented fields | Key access / result |
|---|---|---|---|
| Top holders | `GET /onchain/networks/solana/tokens/{address}/top_holders?holders=10` | `data.attributes.last_updated_at`; `holders[].rank`, `address`, `amount`, `percentage`, `value` | Analyst plan and above required. Live result: **UNVERIFIED**. |
| Holder history | `GET /onchain/networks/solana/tokens/{token_address}/holders_chart?days=7` | `data.attributes.token_holders_list` (`[timestamp, holder_count]` pairs); `meta.token.name`, `symbol`, `address` | Analyst plan and above required. Live result: **UNVERIFIED**. |
| Top-pool discovery | `GET /onchain/networks/solana/tokens/{token_address}/pools?page=1` | `data[].attributes.address`, `name`, `reserve_in_usd`, `volume_usd` | Used to choose the pool for the next two calls. Live result: **UNVERIFIED**. |
| Pool details / liquidity | `GET /onchain/networks/solana/pools/{address}?include_composition=true` | `data.attributes.address`, `name`, `reserve_in_usd`, `base_token_balance`, `quote_token_balance`, `base_token_liquidity_usd`, `quote_token_liquidity_usd` | Live result: **UNVERIFIED**. |
| Pool OHLCV (minute) | `GET /onchain/networks/solana/pools/{pool_address}/ohlcv/minute?aggregate=1&limit=100` | `data.attributes.ohlcv_list` (`[timestamp, open, high, low, close, volume]`); `meta.base`, `meta.quote` | Live result: **UNVERIFIED**. |
| Onchain token price | `GET /onchain/simple/networks/solana/token_price/{addresses}` | `data.attributes.token_prices`; optionally `market_cap_usd`, `h24_volume_usd`, `h24_price_change_percentage`, `total_reserve_in_usd`, `last_trade_timestamp` | Live result: **UNVERIFIED**. |
| Wallet balances | `GET /onchain/wallets/{address}/balances?networks=solana` | `data.attributes.wallet_address`, `total_value_usd`, `total_holdings`, `networks[]`, `balances[]` | Analyst plan and above required. Probe uses the top holder wallet when available. Live result: **UNVERIFIED**. |

`{address}`/`{token_address}` are the documented token or pool addresses as appropriate. The probe preserves response bodies in same-named fixture JSON files. HTTP status, returned field names, and response headers are recorded in `fixtures/probe-report.json`.

## WebSocket

`wss://stream.coingecko.com/v1`, channel `OnchainOHLCV`; subscribe with `{"command":"subscribe","identifier":"{\"channel\":\"OnchainOHLCV\"}"}` and send `{"command":"message","identifier":"{\"channel\":\"OnchainOHLCV\"}","data":"{\"network_id:pool_addresses\":[\"solana:{pool_address}\"],\"interval\":\"1m\",\"token\":\"base\",\"action\":\"set_pools\"}"}`.

Documented update fields: `ch`, `n`, `pa`, `to`, `i`, `o`, `h`, `l`, `c`, `v`, `t`. A live connection and three update messages are **UNVERIFIED**.

## Rate limits and credits

- CoinGecko documentation states Demo plan rate limit is 100 requests/minute; paid plans vary by plan. All requests, including 4xx/5xx, count toward rate limits.
- No request-specific credit cost is published on the endpoint reference pages consulted. Per-endpoint credit costs are **UNVERIFIED**.
- The WebSocket documentation states Basic and above include 0.1 credit per response and allow up to 100 token or pool subscriptions per channel per socket (Basic plan: up to 5 concurrent sockets; Analyst and above: up to 10).
- The references consulted do not specify response rate-limit header names. Observed headers are **UNVERIFIED**; the probe records response headers when requests can be made.
- Wallet balances, top holders, and holder history each require Analyst plan or above according to their reference pages. Higher-plan access on this API key remains **UNVERIFIED**.

## Official references

- [Top Token Holders](https://docs.coingecko.com/reference/top-token-holders-token-address)
- [Historical Token Holders Chart](https://docs.coingecko.com/reference/token-holders-chart-token-address)
- [Top Pools by Token Address](https://docs.coingecko.com/reference/top-pools-contract-address)
- [Specific Pool Data](https://docs.coingecko.com/reference/pool-address)
- [Pool OHLCV](https://docs.coingecko.com/reference/pool-ohlcv-contract-address)
- [Onchain Token Price](https://docs.coingecko.com/reference/onchain-simple-price)
- [Wallet Token Balances](https://docs.coingecko.com/reference/wallet-token-balances)
- [WebSocket OnchainOHLCV](https://docs.coingecko.com/websocket/onchainohlcv)
- [Errors and Rate Limits](https://docs.coingecko.com/docs/errors-and-rate-limits)
