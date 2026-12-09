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
| Top-pool discovery | `GET /onchain/networks/solana/tokens/{token_address}/pools?page={1..10}` | `data[].attributes.address`, `name`, `reserve_in_usd`, `volume_usd` | Official docs say results are ranked by a combination of liquidity and 24-hour volume, with up to 20 pools per page. Poller scans pages until a short/empty page (maximum 10 pages), selects the greatest `reserve_in_usd` among discovered pools, and pins that address in poller state. |
| Pool details / liquidity | `GET /onchain/networks/solana/pools/{address}?include_composition=true` | `data.attributes.address`, `name`, `reserve_in_usd`, `base_token_balance`, `quote_token_balance`, `base_token_liquidity_usd`, `quote_token_liquidity_usd` | HTTP 200. |
| Pool OHLCV (minute) | `GET /onchain/networks/solana/pools/{pool_address}/ohlcv/minute?aggregate=1&limit=100` | `data.attributes.ohlcv_list` (`[timestamp, open, high, low, close, volume]`); `meta.base`, `meta.quote` | HTTP 200. |
| Onchain token price | `GET /onchain/simple/networks/solana/token_price/{addresses}` | `data.attributes.token_prices`; optionally `market_cap_usd`, `h24_volume_usd`, `h24_price_change_percentage`, `total_reserve_in_usd`, `last_trade_timestamp` | HTTP 200. |
| Wallet balances | `GET /onchain/wallets/{address}/balances?networks=solana` | `data.attributes.wallet_address`, `total_value_usd`, `total_holdings`, `networks[]`, `balances[]` | HTTP 200; live key access **VERIFIED**. Reference says Analyst plan and above; probe used the first returned top-holder wallet. |

`{address}`/`{token_address}` are the documented token or pool addresses as appropriate. The probe preserves response bodies in same-named fixture JSON files. HTTP status, returned field names, and response headers are recorded in `fixtures/probe-report.json`.

## Candidate discovery endpoints

The `npm run candidates` command uses at most 13 REST requests: one pool listing and up to six each of token-info and holders-chart requests. The client enforces a 14-request cap, below the requested 15-request ceiling. The listing returns up to 20 pools per page and the command reads only page 1 sorted by descending 24-hour volume. The printed list is limited to six complete, unique candidates so the holder-count and history lookups stay within budget.

The poller uses a different, first-sight pool selection rule: the official Top Pools by Token Address endpoint ranks by combined liquidity and volume, so it scans up to ten pages and selects the pool with the highest returned `reserve_in_usd`. It persists that pool address and requests that same pool for subsequent liquidity snapshots. Results still cannot establish a global maximum if all ten pages contain 20 pools; in that case discovery fails closed rather than pinning an unconfirmed pool.

Concentration drift compares the ten eligible wallet addresses selected at the beginning of the comparison window with those same wallet addresses in later snapshots. LP-labelled holders are excluded before defining the cohort. A poll that omits any cohort member is not treated as a comparable concentration sample.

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

## Phase 3: Jupiter Swap API and Solana transactions

The current official Jupiter documentation was rechecked on 2026-12-06. ExitGuard uses the Router path because it needs the raw instructions to simulate and submit through its configured Solana RPC. No swap was sent during implementation, and `npm run simulate-live` has not been run against live credentials. Unit tests use local response fixtures and a mocked RPC.

| Purpose | Exact request | Fields used | Verification |
|---|---|---|---|
| Quote | `GET https://api.jup.ag/swap/v2/order?inputMint={mint}&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount={raw_amount}&slippageBps={bps}` | `inputMint`, `outputMint`, `inAmount`, `outAmount`, `outUsdValue`, `priceImpact`, `slippageBps`, `router`, `routePlan[].swapInfo.label`, optional `transaction`, optional `errorCode` | **DOCS VERIFIED** against the official V2 Order reference. No `taker` is sent; the command rejects a non-null transaction, missing router, or present error code. |
| Build transaction | `GET https://api.jup.ag/swap/v2/build?inputMint={mint}&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount={raw_amount}&taker={wallet_pubkey}&slippageBps={bps}&transactionVersion=0` (single size retry adds `maxAccounts=32`) | `inAmount`, `outAmount`, `priceImpactPct`, `slippageBps`, `routePlan`, `computeBudgetInstructions`, `setupInstructions`, `swapInstruction`, `cleanupInstruction`, `otherInstructions`, `addressesByLookupTableAddress`, `blockhashWithMetadata.blockhash`, `blockhashWithMetadata.lastValidBlockHeight` | **DOCS VERIFIED** against official V2 Build/OpenAPI docs. The documented `maxAccounts` parameter accepts 1–64 and defaults to 64; `/order` does not expose it. `priceImpactPct` is a decimal ratio; ExitGuard prints the raw ratio and normalizes it for gates. The build omits a compute-unit limit. |
| Unsigned simulation | Standard Solana RPC `simulateTransaction` through `SOLANA_RPC_URL` | `unitsConsumed`, error status; unsigned options `replaceRecentBlockhash: true`, `sigVerify: false` | Implemented and fixture/unit-tested with mocked RPC only. ExitGuard appends the evidence-hash Memo instruction, clamps the compute-unit price to `MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS` (default `0`), simulates, then rebuilds with a 1.2x compute-unit limit capped at 1,400,000 and simulates again. Live provider behavior remains **UNVERIFIED**. |
| Evidence memo | SPL Memo program `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`; separate transaction after confirmed exit in the live executor | Compact UTF-8 memo: `version|mint-prefix|verdict|full-evidence-SHA-256` | **DOCS VERIFIED** against the Solana Program Memo documentation; the program cap is 566 bytes. ExitGuard generates a compact memo of at most 160 bytes, keeps the full evidence JSON off-chain, and simulates a separate memo transaction when the swap transaction cannot fit the memo. |

Both Jupiter requests send the key only in the `x-api-key` header. `JUPITER_API_KEY` must be obtained from the [Jupiter Developer Portal](https://developers.jup.ag/portal). The key is never put in request parameters, logs, or surfaced error bodies.

`npm run simulate-live -- <mint>` performs the CoinGecko live check and then calls Jupiter `/order` and `/build`, reads the token balance using only `AGENT_WALLET_PUBKEY`, and runs unsigned RPC simulations. If the swap plus compact evidence memo exceeds 1,232 bytes, it refreshes `/order` and retries `/build` once with `maxAccounts=32`; the order request omits `maxAccounts` because that parameter is not documented for `/order`. If the retry still cannot fit the memo but the swap itself fits, it simulates the swap and a separate memo-only transaction. The command prints final transaction size, gates, `unitsConsumed`, `outAmount`, and `priceImpactPct` with evidence. It is strictly simulation-only: it does not load a wallet secret, sign, or send, even when `EXECUTE_LIVE=true`. The checked-in `fixtures/jupiter-*-simulation.json` files are test fixtures, not live captures.

### Read-only quote test: live response

`npm run quote-test -- <mint> <usd>` is a wallet-free, read-only quote probe. It fetches the token's price and decimals, computes the approximate raw token amount for the requested USD value, then makes exactly one quote-only Swap V2 `/order` request. It sends no `taker`, so no transaction is requested; it never calls `/build`, simulation, signing, or a send endpoint. A configured `JUPITER_API_KEY` is sent in `x-api-key`; the key is optional for testing under Jupiter's documented keyless limits. One invocation made two HTTP requests total (one `/price/v3`, one `/swap/v2/order`) and returned a route.

Live probe run: 2026-12-06 using mint `Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump` and a $10 target. It used the real Price V3 response's `usdPrice=0.008931529825804379` and `decimals=6` to request `1119629021` raw units (about `1119.629021` tokens). The real order returned price impact `-0.012792252298908836` and the route label `JupiterZ`. These figures are observed response data, not example constants; every invocation is dynamic.

The verified response key sets from that run:

| Response | Live keys observed | Difference from published docs |
|---|---|---|
| `/price/v3` token object | `blockId`, `createdAt`, `decimals`, `launchpad`, `liquidity`, `priceChange24h`, `usdPrice` | `launchpad` appeared in the live payload but is not in the published Price V3 response examples/field descriptions; the other observed keys are documented. |
| `/swap/v2/order` | `feeBps`, `feeMint`, `gasless`, `guaranteedPrice`, `inAmount`, `inUsdValue`, `inputMint`, `jitOptimized`, `maker`, `mode`, `otherAmountThreshold`, `outAmount`, `outUsdValue`, `outputMint`, `platformFee`, `priceImpact`, `priceImpactPct`, `prioritizationFeeLamports`, `prioritizationFeePayer`, `quoteId`, `rentFeeLamports`, `rentFeePayer`, `requestId`, `routePlan`, `router`, `signatureFeeLamports`, `signatureFeePayer`, `slippageBps`, `swapMode`, `swapType`, `swapUsdValue`, `taker`, `totalTime`, `transaction` | `guaranteedPrice` and `jitOptimized` were present live but are not listed in the published Order response schema. All other observed top-level keys are listed in the current schema. The docs describe `priceImpactPct` as deprecated; the CLI displays `priceImpact`, which the docs define as percentage points. |
| `/swap/v2/order` `routePlan[0]` | `bps`, `percent`, `swapInfo`, `usdValue` | Matches the documented route-step schema, including `usdValue`. |
| `/swap/v2/order` `routePlan[0].swapInfo` | `ammKey`, `inAmount`, `inputMint`, `label`, `outAmount`, `outputMint` | Matches the documented swap-info schema. |

This shape and the additional fields above are **VERIFIED for that single live response only**; they are not guaranteed fields for every route or mint. The command intentionally ignores unknown response fields. It prints only documented quote values and observed field names, never response headers or the API key. The observed `JupiterZ` route also confirms `/order` can select an RFQ route; that routing information was documented, not a schema surprise.

The current Jupiter docs list these rate limits: keyless 0.5 requests/second and 30/minute; Free 1/second and 60/minute; Developer 10/second and 600/minute; Launch 50/second and 3,000/minute; Pro 150/second and 9,000/minute. The user's assigned plan and any portal firewall overrides are **UNVERIFIED**. The official rate-limit docs name `x-ratelimit-remaining`, `x-ratelimit-current`, and `x-ratelimit-reset`; they appear on successful and 429 responses when applicable. ExitGuard does not log or persist these Jupiter response headers.

The official plans/credits docs list `/swap/v2/order` and `/swap/v2/build` at 1 credit each; `/swap/v2/execute` costs 0 credits. ExitGuard does not call `/execute`; a normal quote/build uses 2 Jupiter credits, and one oversize retry can add up to 2 more. Free tier credits are unlimited but rate-limited; paid-tier credit allowance depends on the plan.

### Remaining UNVERIFIED assumptions and limits

- **UNVERIFIED:** The Solana RPC HTTP reference for `simulateTransaction` could not be retrieved from `solana.com` or `docs.solana.com` during implementation because the documentation host returned HTTP 429. Simulation request options follow the official Jupiter Build guide example (`sigVerify: false`, `replaceRecentBlockhash: true`); behavior with the user's RPC provider has not been live-tested.
- **UNVERIFIED:** RPC provider availability, simulation fidelity, transaction landing, confirmation behavior, wallet fee balance, token-account parsing, and memo transaction success have not been tested against a live wallet or cluster.
- **UNVERIFIED:** The user's Jupiter API key, account plan, actual rate-limit headers, and account-level credit accounting have not been tested with a live request.
- **UNVERIFIED:** The API's current route availability and price impact can change between `/order` and `/build`; ExitGuard takes the stricter maximum impact and slippage observed and uses the larger output-value estimate for its max-trade check, but no live quote comparison was performed.
- **UNVERIFIED:** A swap may confirm while the following separate memo transaction fails. In that case the trade is already executed; inspect the saved report/state before retrying.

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
- [Jupiter Swap V2 Order](https://developers.jup.ag/docs/api-reference/swap/order)
- [Jupiter Swap V2 Build](https://developers.jup.ag/docs/api-reference/swap/build)
- [Jupiter Build and simulation guide](https://developers.jup.ag/docs/swap/build)
- [Jupiter API rate limits](https://developers.jup.ag/docs/portal/rate-limits)
- [Jupiter plans and credit costs](https://developers.jup.ag/docs/portal/plans)
- [Solana Program Memo](https://www.solana-program.com/docs/memo)
- [Solana simulateTransaction RPC reference](https://solana.com/docs/rpc/http/simulatetransaction) (**UNVERIFIED: HTTP 429 during this phase**)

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

