// TailScope local configuration — TEMPLATE.
//
// 1. Copy this file to `config.js` in the same folder.
// 2. Paste your own CoinGecko API key below.
// 3. `config.js` is listed in .gitignore — never commit a real key.
//
// Without config.js the app still runs against the public CoinGecko API,
// just with stricter rate limits and no key header.
window.TAILSCOPE_CONFIG = {
  // Your CoinGecko API key (leave empty to use the keyless public API).
  apiKey: '',

  // 'demo' → Demo key, sent as x-cg-demo-api-key to api.coingecko.com
  // 'pro'  → Analyst/Pro key, sent as x-cg-pro-api-key to pro-api.coingecko.com
  plan: 'demo'
};
