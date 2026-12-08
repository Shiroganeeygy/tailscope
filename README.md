# 📡 TailScope — Solana Long-Tail Token Radar

TailScope is a static, single-page web app that surfaces **under-the-radar Solana
ecosystem tokens**. It loads the Solana ecosystem market list from the
**CoinGecko API**, deliberately removes the top 20 tokens by market cap, and
ranks what remains with a transparent **Under-the-Radar Score (0–100)** that
rewards 7-day momentum, high trading intensity (24h volume relative to market
cap), and small market caps.

Built for the Superteam **“Long Tail”** hackathon (Solana × CoinGecko API).
No build step, no backend — plain HTML, CSS and JavaScript.

## Features

- Long-tail radar table & card views (toggleable), with 7-day sparkline charts
  drawn from CoinGecko sparkline data
- Sortable columns (score, price, 24h %, 7d %, volume, market cap, vol/mcap)
- Search by name/symbol, gainers/losers filters (24h and 7d), market-cap band filter
- Global market stats strip (total market cap, 24h change, 24h volume)
- Auto-refresh every 3 minutes, plus a manual refresh button and a
  “last updated” timestamp
- Graceful rate-limit (HTTP 429) messaging

## The Under-the-Radar Score

```
score = round(100 × (0.40 × momentum + 0.35 × intensity + 0.25 × smallCap))
```

| Component | Weight | Definition |
|---|---|---|
| Momentum | 40% | 7d price change %, clamped to −50%…+100%, mapped linearly to 0–1 |
| Trading intensity | 35% | 24h volume ÷ market cap, log₁₀-scaled over 0.001…~3.16 |
| Small-cap bonus | 25% | log₁₀(market cap) over $100K…$10B, inverted (smaller = higher) |

Fixed input ranges are used instead of per-refresh normalisation, so scores
are comparable across refreshes. The formula is also documented in the app UI
and in `computeScore()` in `app.js`. This is a discovery tool, not financial advice.

## Setup

### Option A — just open it

```bash
git clone <this-repo>
cd tailscope
# any static server works, e.g.:
python3 -m http.server 8000
# then visit http://localhost:8000
```

With no API key the app uses the public CoinGecko API and works out of the
box, subject to public rate limits.

### Option B — add your own CoinGecko API key (recommended)

1. Get a free key at <https://www.coingecko.com/en/api>.
2. Copy the template config:
   ```bash
   cp config.example.js config.js
   ```
3. Edit `config.js` and paste your key:
   ```js
   window.TAILSCOPE_CONFIG = { apiKey: 'CG-...', plan: 'demo' };
   ```
   Use `plan: 'demo'` for a Demo key (public base URL, `x-cg-demo-api-key`
   header) or `plan: 'pro'` for an Analyst/Pro key (pro base URL,
   `x-cg-pro-api-key` header).

> **Secrets note:** `config.js` is listed in `.gitignore` and must never be
> committed with a real key. This project intentionally does **not** use a
> runtime `.env` file (a static browser app cannot read one) — see
> `.env.example`, which documents the `COINGECKO_API_KEY` secret and how it
> maps to the `config.js` approach.

### Deploying to GitHub Pages

Push the repo, then enable **Settings → Pages → Deploy from branch** (root
folder). `config.js` stays out of git, so the published site simply runs on
the keyless public API — or inject your own `config.js` in your deployment
if you accept exposing a (rate-limited, referrer-restricted) demo key.

## How CoinGecko API is used

All data comes from the CoinGecko API (base URL `https://api.coingecko.com/api/v3`,
or `https://pro-api.coingecko.com/api/v3` with a Pro/Analyst key):

| Endpoint | Parameters | What it powers |
|---|---|---|
| `GET /coins/markets` | `vs_currency=usd`, `category=solana-ecosystem`, `order=market_cap_desc`, `per_page=250`, `page=1`, `sparkline=true`, `price_change_percentage=24h,7d` | The entire radar: token list (top 20 by market cap excluded), prices, 24h/7d % changes used by the momentum component, 24h volume & market cap used by the intensity and small-cap components, and the 7-day sparkline series drawn on canvas |
| `GET /global` | — | Header stats strip: total crypto market cap, its 24h % change, and total 24h volume |

CoinGecko is the app's **core and only data source**: token discovery,
ranking inputs, sparklines and market context all derive from these two
endpoints. The Solana angle is the `solana-ecosystem` category filter on
`/coins/markets`.

## Project structure

```
index.html          page structure, methodology section, attribution footer
styles.css          all styling (dark theme, Solana-inspired accents)
app.js              API client, score computation, filtering/sorting, rendering
config.example.js   template for the local API-key config
config.js           your local config (gitignored, not in the repo)
.env.example        documents the COINGECKO_API_KEY secret / config approach
```

## Attribution

Data powered by [CoinGecko API](https://www.coingecko.com/en/api).
This project is not affiliated with or endorsed by CoinGecko or Solana.
