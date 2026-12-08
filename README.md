# 📡 TailScope — Solana Long-Tail Token Radar

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![CoinGecko API](https://img.shields.io/badge/Data-CoinGecko%20API-8dc63f.svg)](https://www.coingecko.com/en/api)
[![Solana](https://img.shields.io/badge/Chain-Solana-9945ff.svg)](https://solana.com)
[![Static site](https://img.shields.io/badge/Stack-Vanilla%20JS%20·%20no%20build%20step-blue.svg)](#architecture)
[![CI](https://github.com/Shiroganeeygy/tailscope/actions/workflows/ci.yml/badge.svg)](https://github.com/Shiroganeeygy/tailscope/actions/workflows/ci.yml)

**TailScope is a discovery radar for the tokens everyone else scrolls past.**
It loads the Solana ecosystem on CoinGecko, deliberately removes the top 20
tokens by market cap, and ranks what remains — the *long tail* — with a fully
transparent **Under-the-Radar Score**. No black box, no backend, no build step:
one static page powered end-to-end by the CoinGecko API.

Built for the **Superteam “Long Tail” hackathon** (Solana × CoinGecko).

## 📸 Screenshots

> _Drop screenshots into `docs/` and link them here._
> Run the app locally (see [Setup](#-setup)), then capture the radar table,
> the token detail modal with its price chart, and the DEX pools section.

| Radar (table) | Token detail | DEX pools |
| --- | --- | --- |
| `docs/radar.png` | `docs/detail.png` | `docs/pools.png` |

## ✨ Features

- **Long-tail radar** — top 250 Solana-ecosystem tokens by market cap, with the
  top 20 majors excluded on purpose (they are listed, by name, so nothing is hidden).
- **Under-the-Radar Score (0–100)** — a documented, unit-tested formula combining
  7-day momentum, trading intensity (volume ÷ market cap), and a small-cap bonus.
- **Long Tail Index** — an aggregate strip computed from the radar set: tokens
  tracked, median 7d change, % of tokens green, total long-tail market cap and volume.
- **Token detail view** — click any token for a modal with a 7d/30d price chart
  (drawn on canvas from CoinGecko market-chart data), ATH, supply, and links.
- **Trending strip** — CoinGecko's trending coins, with Solana-ecosystem members
  surfaced first and marked ◎.
- **Solana DEX Pools** — trending on-chain pools from the CoinGecko Onchain API
  (price, 24h change, volume, liquidity, FDV per pool).
- **Second dataset** — switch the radar between *Solana Ecosystem* and
  *Solana Meme Coins* with one select.
- **Watchlist** — star tokens; the list persists in `localStorage`, with a
  “Watchlist only” filter.
- **Full filtering & sorting** — search, gainers/losers (24h & 7d), market-cap
  bands, sortable columns, table/cards views, auto-refresh.
- **Rate-limit friendly** — responses are cached in `localStorage` (5-minute TTL),
  HTTP 429s are retried with exponential backoff, and stale cache is served
  (and labelled) instead of an error when the API is unreachable.

## 🏗 Architecture

No framework, no bundler — plain ES modules served as static files.

```
tailscope/
├── index.html            # page structure: radar, index strip, trending,
│                         # pools, detail modal
├── styles.css            # dark theme, Solana purple/green accents
├── config.example.js     # template → copy to config.js (gitignored)
├── lib.js                # PURE logic: score, Long Tail Index, formatting,
│                         # filtering, sorting — unit-tested, no DOM/network
├── api.js                # CoinGecko client: auth header, localStorage cache,
│                         # 429 exponential backoff, stale-cache fallback
├── app.js                # UI wiring: rendering, sparklines & chart (canvas),
│                         # detail modal, watchlist, auto-refresh
├── tests/
│   └── lib.test.js       # node:test suite for lib.js (mocked fixtures)
├── .github/workflows/
│   └── ci.yml            # node --check on all JS + node --test, on push
├── package.json          # { "type": "module" } + test/check scripts
└── LICENSE               # MIT
```

The split is deliberate: everything that can be wrong in an interesting way
(the score, the index, the filters) lives in `lib.js` as pure functions, so the
exact code the browser runs is the code the tests verify.

## 🦎 How CoinGecko API is used

Every byte of market data in TailScope comes from CoinGecko. Endpoints used:

| Endpoint | Where it shows up | What it powers |
| --- | --- | --- |
| `GET /coins/markets` (`category=solana-ecosystem` or `solana-meme-coins`, `sparkline=true`, `price_change_percentage=24h,7d`, 250/page) | Radar table & cards | Price, 24h/7d change, volume, market cap, 7d sparklines — the raw inputs of the Under-the-Radar Score and the Long Tail Index |
| `GET /global` | Header stats | Total crypto market cap, its 24h change, and total 24h volume for context |
| `GET /search/trending` | Trending strip | Trending coins; ids are matched against the loaded Solana set and ecosystem members are surfaced first (◎) |
| `GET /coins/{id}` (`market_data=true`) | Detail modal | Rank, current price, 24h/7d/30d changes, market cap, volume, ATH & distance from ATH, circulating/total supply, description, homepage |
| `GET /coins/{id}/market_chart` (`days=7` / `days=30`) | Detail modal chart | The price chart drawn on canvas, with low/high range labels |
| `GET /onchain/networks/solana/trending_pools` | Solana DEX Pools section | Trending Solana pools: base-token price, 24h price change, 24h volume, liquidity (reserve), FDV, and the DEX name |

Authentication follows CoinGecko's documented schemes: a **Demo** key is sent
as `x-cg-demo-api-key` to `api.coingecko.com`; an **Analyst/Pro** key is sent
as `x-cg-pro-api-key` to `pro-api.coingecko.com`. With no key, the app falls
back to the keyless public API (rate-limited). Data powered by
[CoinGecko API](https://www.coingecko.com/en/api).

## 🎯 The Under-the-Radar Score

```
Score = round( 100 × ( 0.40·momentum + 0.35·intensity + 0.25·smallCap ) )
```

| Component | Weight | Mapping (fixed ranges, so scores are comparable across refreshes) |
| --- | --- | --- |
| 7d momentum | 40% | 7d price change %, clamped to −50% … +100%, mapped linearly to 0–1 |
| Trading intensity | 35% | 24h volume ÷ market cap, log₁₀-scaled over 0.001 … ~3.16 |
| Small-cap bonus | 25% | log₁₀(market cap) over $100K … $10B, inverted — smaller is bigger |

Missing data counts as neutral/zero rather than being hidden. The formula is
implemented once, in `lib.js` (`computeScore`), and is covered by tests —
including monotonicity, clamping, and missing-data cases.

## 🚀 Setup

**Prerequisite:** any static file server (ES modules do not load from `file://`).

```bash
git clone https://github.com/Shiroganeeygy/tailscope.git
cd tailscope

# Optional but recommended: your own CoinGecko API key
cp config.example.js config.js   # then paste your key + set plan: 'demo' | 'pro'
# config.js is gitignored — NEVER commit a real key.

python3 -m http.server 8000
# open http://localhost:8000
```

Without `config.js` the app still runs against the public API — expect tighter
rate limits; the cache + backoff layer absorbs most of it.

The only "secret" in the project is that one key, documented in `.env.example`
(the app itself is static and reads the key from `config.js`, not from `.env`).

## 🌐 Deployment (GitHub Pages)

1. Push the repo to GitHub.
2. **Settings → Pages → Source: “Deploy from a branch”**, branch `main`, folder `/ (root)`.
3. Done — the site is static; `config.js` is gitignored, so the published demo
   runs keyless (or inject your own at deploy time, outside version control).

## ✅ Tests & CI

```bash
node --test        # 23 unit tests over the score, index, filters, formatting
npm run check      # node --check over every JS file
```

GitHub Actions (`.github/workflows/ci.yml`) runs both on every push and pull
request. Fixtures are mocked CoinGecko-shaped objects — the test suite never
touches the network or a real API key.

## ⚠️ Notes

- CoinGecko's free/public tier is rate-limited; TailScope caches aggressively
  (5-minute TTL) and labels stale data when it has to serve it.
- TailScope is a discovery tool for a hackathon. It is **not financial advice**.

## 📄 License

MIT — see [LICENSE](LICENSE).

_Data powered by [CoinGecko API](https://www.coingecko.com/en/api). Built for
the Superteam “Long Tail” hackathon (Solana × CoinGecko)._
