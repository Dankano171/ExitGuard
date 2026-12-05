# ExitGuard: project rules

Product: an autonomous agent that watches Solana token positions for slow-rug signals (falling holder count, rising top-holder concentration, decaying pool liquidity) using CoinGecko API data, then exits via Jupiter and logs an on-chain memo with the evidence.

## Hard rules
- TypeScript (strict), Node 20, vitest for tests.
- NEVER commit or log secrets. Keys come from env only. Keep `.env.example` current. Never print full request URLs or headers containing keys.
- CoinGecko base URL, API key, and header name are env vars (COINGECKO_BASE_URL, COINGECKO_API_KEY, COINGECKO_KEY_HEADER). Never hardcode them.
- Do not invent endpoint paths or response fields. Use the CoinGecko Docs MCP and the real responses saved in /fixtures. If unsure, ask me.
- All risk decisions are deterministic code, never an LLM. An LLM may only write the plain-English explanation from a structured evidence object.
- Every number shown to a user must come with an evidence record: endpoint, params (no key), timestamp, raw value.
- Money safety: dry-run by default. Live execution needs EXECUTE_LIVE=true, a per-trade max, max slippage, and a cooldown. Refuse to run if any are missing.
- Credit budget: cache every API response with a TTL, tier polling, and keep a request counter that stops the agent at a configured cap.
- Show CoinGecko attribution wherever its data is displayed.

## Style
Small modules, pure functions for logic, no giant files. Every module gets tests. Explain changes briefly after each step. Do one phase at a time and stop for my review.
