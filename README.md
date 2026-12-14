# ExitGuard

*A token can still look normal on a price chart while its underlying structure is deteriorating.*

By the time a red candle triggers a price-based stop-loss on a Solana slow rug, holders may already have slipped away, supply may have concentrated in a few top wallets, and pool reserves may have thinned. The trader sees the price move last—and can be left trying to exit through illiquid, high-slippage routes.

ExitGuard's thesis is simple: continuously monitor a position's structure after entry, then turn quiet on-chain decay into a deterministic, evidence-backed exit assessment before price alone tells the story. It does not ask an LLM to decide risk.

**Superteam Earn x CoinGecko Hackathon · Long Tail: AI Agents with CoinGecko Data**

## See the product

- **[Open the live dashboard](https://dankano171.github.io/ExitGuard/)** — a static, inspectable view of the latest exported telemetry.
- **[Inspect live telemetry](https://dankano171.github.io/ExitGuard/data/live-summary.json)** — poll health, tracked mints, verdicts, simulations, request counts, and evidence.
- **[Inspect live AI evidence notes](https://dankano171.github.io/ExitGuard/data/narratives.json)** — generated entries, `validation.checks`, `validation.passed`, and `factsUsed`.
- **[Watch the demo video](https://youtu.be/emSTfhYCul4?si=ON-c-h1aYsadmRht)** · **[Open the Telegram alert channel](https://t.me/exitguard_alerts)**.

The dashboard makes the agent inspectable instead of asking judges to take a summary on faith. Its five hash-routed views are:

| View | What to inspect |
|---|---|
| [Dashboard](https://dankano171.github.io/ExitGuard/#dashboard) | Latest status, portfolio-level structure, poll health, and incident history. |
| [Watchlist](https://dankano171.github.io/ExitGuard/#watchlist) | Tracked mints, verdicts, factor coverage, and the watchlist. |
| [Agent Report](https://dankano171.github.io/ExitGuard/#agent-report) | Evidence-backed report and the interactive **Scenario / Structural Replay** timeline. Play or scrub the synthetic slow-rug sequence step by step; compare it with a price-crash-only scenario where structure does not change. |
| [Dry-Run Gate](https://dankano171.github.io/ExitGuard/#dry-run-gate) | Jupiter route and Solana RPC simulation previews, with live execution locked by default. |
| [Evidence](https://dankano171.github.io/ExitGuard/#evidence) | CoinGecko endpoint, key-free request parameters, observation time, raw value, and derivation. |

The replay is explicitly synthetic—not a claim about a live market event. The live summary exposes its current poll status and coverage so judges can distinguish fresh observations from partial or unavailable data.

### Dashboard screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <strong>Live Dashboard</strong><br>
      <img src="docs/1797030094911.jpg" width="100%" alt="ExitGuard Live Dashboard">
    </td>
    <td align="center" width="50%">
      <strong>Dry-Run Gate</strong><br>
      <img src="docs/1797030354660.jpg" width="100%" alt="ExitGuard Dry-Run Gate">
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <strong>Structural Replay</strong><br>
      <img src="docs/1797030334924.jpg" width="100%" alt="ExitGuard Structural Replay">
    </td>
    <td align="center" width="50%">
      <strong>Scenario Replay</strong><br>
      <img src="docs/1797030614328.jpg" width="100%" alt="ExitGuard Scenario Replay">
    </td>
  </tr>
</table>

## Prove the intelligence

### Does it act reliably on its own—and are its answers grounded in data?

#### Deterministic structural engine

The scheduled agent evaluates three signals; price is not an exit factor:

| Signal | What the engine measures | Policy |
|---|---|---|
| Holder attrition | Holder-count change over comparable history | At or below -10% over 24 hours or -20% over 72 hours |
| Top-10 concentration drift | Change in concentration for the same eligible ten wallets | At or above +5 percentage points |
| Pinned-pool liquidity decay | Change in reserves for the tracked pool | At or below -20% |

These are configured in [`config/policy.json`](config/policy.json) and evaluated in [`src/risk/engine.ts`](src/risk/engine.ts). The engine checks sample coverage and time gaps instead of filling missing history with guesses: holder history must cover 72 hours, holder comparison anchors must be within 12 hours, and point-history factors need at least two comparable samples spanning 24 hours. A changed top-10 cohort is not treated as a like-for-like concentration comparison.

The verdicts are deterministic:

- `EXIT`: at least two available factors breach their thresholds.
- `WATCH`: exactly one available factor breaches.
- `SAFE`: sufficient factor coverage and no breaches.
- `INSUFFICIENT_DATA`: fewer than two factors can be evaluated.

The cohort-turnover rule is also explicit: during a pinned-pool liquidity breach, concentration can qualify as breached when at least five top-10 wallets departed and net share leaving is at least 2.0 percentage points. See the policy and rule implementation in [`src/risk/engine.ts`](src/risk/engine.ts), with focused coverage in [`tests/risk-engine.test.ts`](tests/risk-engine.test.ts).

Every displayed measurement can be followed to its endpoint, key-free parameters, fetch timestamp, raw value, and derivation through [`src/evidence/evidence.ts`](src/evidence/evidence.ts) and the dashboard's Evidence view.

#### Fail-closed, post-verdict AI explainer

ExitGuard uses an LLM to phrase a note about an already-locked verdict—not to produce that verdict. In CI, [`poll.yml`](.github/workflows/poll.yml) runs `npm run explain` after polling and static export. The configured workflow uses `LLM_PROVIDER=gemini`, `LLM_MODEL=gemini-3.5-flash-lite`, and `LLM_ENABLED=true`; the API key remains a GitHub Actions secret.

[`scripts/explain.ts`](scripts/explain.ts) and [`src/explain/facts.ts`](src/explain/facts.ts) build a small structured input from fact IDs (`F1`, `F2`, ...), a shortened mint address, and the fixed verdict. Token names and symbols are excluded. The model returns digit-free placeholder templates such as `[[F3.value]]`; code validates the template and inserts the exact values and units only after validation.

[`src/explain/validator.ts`](src/explain/validator.ts) enforces nine checks: exact JSON shape, known placeholders, no digits outside placeholders, no prohibited advice/prediction/cause language, field limits, required verdict placeholder, no free-text verdict restatement, sentence-level grounding, and factor-claim grounding. Valid templates are cached; rejected, unavailable, or over-cap model output cannot change the deterministic assessment. The UI renders available notes as a collapsed, muted **Optional Evidence Note** and leaves the deterministic view intact if a note is unavailable ([`web/app.js`](web/app.js)).

Inspect the deployed [`narratives.json`](https://dankano171.github.io/ExitGuard/data/narratives.json) directly: each generated entry exposes `validation.checks`, `validation.passed`, and `factsUsed`. The local tests cover validation and rendering in [`tests/explain/validator.test.ts`](tests/explain/validator.test.ts) and [`tests/web-narratives.test.ts`](tests/web-narratives.test.ts).

## Architecture: CoinGecko + Solana + autonomous CI

### How CoinGecko API is used

The scheduled workflow in [`poll.yml`](.github/workflows/poll.yml) runs the poll, records health, simulates watched mints, exports the static dashboard, generates the optional evidence note, and deploys to GitHub Pages. The workflow has an hourly scheduled run and supports `workflow_dispatch`.

The poller uses CoinGecko's Solana on-chain data:

| Purpose | Endpoint | Poller behavior |
|---|---|---|
| Holder history | `GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=7` | Stores holder-count observations. |
| Holder distribution | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40` | Uses the returned eligible wallets for comparable top-10 measurements. |
| Pool discovery | `GET /onchain/networks/solana/tokens/{mint}/pools?page=...` | Pins a discovered pool for the tracked mint. |
| Pinned-pool state | `GET /onchain/networks/solana/pools/{pool}?include_composition=true` | Adds reserve observations to the liquidity history. |

Endpoint handling is in [`src/poller/poll-once.ts`](src/poller/poll-once.ts); the tiered poller in [`src/poller/poller.ts`](src/poller/poller.ts) schedules holder and top-holder refreshes every 30 minutes and pinned-pool liquidity refreshes every 5 minutes. The CoinGecko client caches responses (60 seconds in the one-shot poll path), counts requests, retries transient errors, and redacts credentials from logs ([`src/coingecko/client.ts`](src/coingecko/client.ts)). Persistent snapshots and request state support comparisons across polls. CI caps a run at 133 requests and cumulative use at 100,000 credits/requests as configured by the workflow.

CoinGecko credentials are server-side environment values only. **Attribution:** On-chain data provided by GeckoTerminal. Powered by CoinGecko API.

### How Solana is used

Tracked assets are Solana mints. Read-only Solana RPC calls verify token balances and decimals and simulate the unsigned transaction; Jupiter Swap V2 supplies the `/swap/v2/order` quote and `/swap/v2/build` transaction plan ([`src/exec/jupiter.ts`](src/exec/jupiter.ts), [`src/exec/simulate-live.ts`](src/exec/simulate-live.ts)).

Freshness and gaps are surfaced in exported poll health and evidence timestamps, while sample coverage and pinned-pool reserve decay feed the risk report before execution. The separately guarded live-send path requires an `EXIT` verdict, wallet holdings, trade-size cap, impact and slippage limits, cooldown, daily limit, absent stop file, and successful RPC simulation ([`src/exec/guards.ts`](src/exec/guards.ts)). `EXECUTE_LIVE=false` is the example configuration; enabling a send also requires the wallet and all guard configuration. The dashboard's public-holder simulations are unsigned simulations, not real positions or proof of a live send.

### Zero-backend and secret-safe by design

GitHub Actions exports the data files and deploys the static [`web/`](web/) dashboard to GitHub Pages. The browser makes no CoinGecko or Jupiter API requests and receives no API keys. The export's key-leak checks are in [`tests/web-export.test.ts`](tests/web-export.test.ts); the Pages deployment workflow also runs that focused test ([`deploy-web.yml`](.github/workflows/deploy-web.yml)).

Repository map:

- [`src/risk/`](src/risk/) — deterministic policy and verdict engine.
- [`src/poller/`](src/poller/) and [`src/coingecko/`](src/coingecko/) — polling, snapshots, request cache, and CoinGecko access.
- [`src/evidence/`](src/evidence/) — provenance records for displayed values.
- [`src/explain/`](src/explain/) and [`scripts/explain.ts`](scripts/explain.ts) — post-verdict fact construction, validation, caching, and generation.
- [`src/exec/`](src/exec/) — Jupiter transaction planning, RPC simulation, and guarded execution.
- [`web/`](web/), [`scenarios/`](scenarios/), [`tests/`](tests/) — static dashboard, synthetic replay inputs, and automated checks.

## Reproduce it

### Run in two minutes—no API keys required

Requires Node.js 20 or later and npm. From the repository root:

```bash
npm ci
npm test
npm run replay -- slow-rug --execute
npm run export-web
python3 -m http.server 4173 --directory web
```

Open <http://localhost:4173>. The test suite currently passes **188 tests across 34 files**. The slow-rug replay uses synthetic data and mocked quote/simulation objects; it does not call an API, create a wallet, sign, or send a transaction. `export-web` reads local files and does not call CoinGecko.

### Full polling and explainer setup

Start from [`.env.example`](.env.example); it contains blank credential placeholders, not real keys. Set only the values required for the commands you intend to run:

| Use | Environment variables |
|---|---|
| CoinGecko polling | `COINGECKO_BASE_URL`, `COINGECKO_API_KEY`, `COINGECKO_KEY_HEADER`, `COINGECKO_MAX_REQUESTS`, `COINGECKO_RUN_REQUEST_CAP`, `COINGECKO_CREDIT_CAP` |
| Jupiter/Solana simulations | `JUPITER_API_KEY`, `SOLANA_RPC_URL` |
| Optional local explainer | `LLM_ENABLED=true`, `LLM_PROVIDER=gemini`, `LLM_MODEL=gemini-3.5-flash-lite`, `LLM_API_KEY` |
| Separately gated live execution | `EXECUTE_LIVE=true`, `AGENT_WALLET_PUBKEY`, `AGENT_WALLET_SECRET`, `MAX_TRADE_USD`, `MAX_IMPACT_PCT`, `MAX_SLIPPAGE_BPS`, `EXIT_COOLDOWN_HOURS`, `MAX_TRADES_PER_DAY`, plus Jupiter and RPC configuration |

Keep credentials in environment variables or the appropriate GitHub Actions secrets—never in this README or browser-exported data. Live execution remains disabled unless explicitly enabled and every required safety limit is present. For local narratives, run `npm run explain` after `npm run export-web`.

### Built from December 1, 2026 onward

The commit history records the hackathon work in this repository:

- **Dec 5–6 — foundations:** CoinGecko client and endpoint probe ([`6ec0515`](https://github.com/abdulautomates-dev/ExitGuard/commit/6ec0515)), evidence-backed risk engine ([`f15eb02`](https://github.com/abdulautomates-dev/ExitGuard/commit/f15eb02)), polling and replay ([`ecef1dc`](https://github.com/abdulautomates-dev/ExitGuard/commit/ecef1dc)), and static dashboard export ([`b622d07`](https://github.com/abdulautomates-dev/ExitGuard/commit/b622d07)).
- **Dec 8–11 — autonomous operation and safety:** unified poll/export/deploy workflow ([`8223f83`](https://github.com/abdulautomates-dev/ExitGuard/commit/8223f83)), Jupiter and RPC transaction simulation ([`783c8a1`](https://github.com/abdulautomates-dev/ExitGuard/commit/783c8a1)), public-holder watchlist simulations ([`23ce78c`](https://github.com/abdulautomates-dev/ExitGuard/commit/23ce78c)), and new-EXIT Telegram alerts ([`f0aae85`](https://github.com/abdulautomates-dev/ExitGuard/commit/f0aae85)).
- **Dec 14 — Telegram evidence notes and live ledger reconciliation:** validated optional evidence summaries attached to Telegram `EXIT` alerts (`f2fd6c4`), full 17/17 watchlist coverage, and archived incident ledger export.
- **Dec 12–13 — judge-facing inspection and grounded AI:** persistent incident history and replay ([`3711b08`](https://github.com/abdulautomates-dev/ExitGuard/commit/3711b08)), five dedicated hash-routed dashboard views ([`63d5dfe`](https://github.com/abdulautomates-dev/ExitGuard/commit/63d5dfe)), post-verdict evidence explainer ([`ed7e3f8`](https://github.com/abdulautomates-dev/ExitGuard/commit/ed7e3f8)), collapsed evidence-note UI ([`464fd10`](https://github.com/abdulautomates-dev/ExitGuard/commit/464fd10)), and static-export key audit hardening ([`427d287`](https://github.com/abdulautomates-dev/ExitGuard/commit/427d287)).

## Disclaimer

ExitGuard is a hackathon research prototype, not financial advice or a guarantee of safety or execution. Signals can be delayed, incomplete, or wrong. Synthetic replays and unsigned simulations are for inspection only; they are not live trades, and this README does not claim that a live transaction has been sent.

**On-chain data provided by GeckoTerminal. Powered by CoinGecko API.** See the [CoinGecko attribution guide](https://www.coingecko.com/en/api/documentation).
