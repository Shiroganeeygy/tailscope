/**
 * TailScope — CoinGecko API client.
 *
 * Responsibilities:
 *  - Resolve base URL + auth header from `window.TAILSCOPE_CONFIG`
 *    (set by the gitignored config.js; see config.example.js).
 *  - Cache GET responses in localStorage with a TTL (default 5 minutes)
 *    so manual refreshes and re-renders don't burn API credits.
 *  - Retry HTTP 429 (rate limit) with exponential backoff.
 *  - If the network ultimately fails but a stale cache entry exists,
 *    return the stale data and flag it via {@link lastWasStale} so the UI
 *    can tell the user the data may be out of date.
 *
 * NEVER hardcode a real API key in this file.
 */

const PUBLIC_BASE = 'https://api.coingecko.com/api/v3';
const PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
const CACHE_PREFIX = 'tailscope:v1:';
export const DEFAULT_TTL_MS = 5 * 60 * 1000;
const BACKOFF_MS = [1000, 2500, 6000]; // delays between 429 retries

let staleFlag = false;

/** True when the most recent apiGet() call served stale cache data. */
export function lastWasStale() {
  return staleFlag;
}

/**
 * Resolve the active API configuration.
 * @returns {{base:string, headers:Object<string,string>}}
 */
export function apiConfig() {
  const cfg = (typeof window !== 'undefined' && window.TAILSCOPE_CONFIG) || {};
  const key = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
  if (key && cfg.plan === 'pro') {
    return { base: PRO_BASE, headers: { 'x-cg-pro-api-key': key } };
  }
  if (key) {
    return { base: PUBLIC_BASE, headers: { 'x-cg-demo-api-key': key } };
  }
  return { base: PUBLIC_BASE, headers: {} };
}

/* ---------------- localStorage cache (best-effort) ---------------- */

function cacheKey(path, params) {
  const qs = new URLSearchParams(params || {}).toString();
  return CACHE_PREFIX + path + (qs ? '?' + qs : '');
}

function cacheRead(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || typeof entry.ts !== 'number') return null;
    return entry;
  } catch {
    return null; // storage unavailable (private mode, quota, …)
  }
}

function cacheWrite(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data }));
  } catch {
    /* best-effort only */
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET a CoinGecko endpoint with caching and 429 backoff.
 * @param {string} path e.g. '/coins/markets'
 * @param {Object<string,string>} [params] Query parameters.
 * @param {{ttl?:number, force?:boolean}} [opts] ttl = cache freshness window
 *        in ms; force = bypass a fresh cache entry.
 * @returns {Promise<any>} Parsed JSON.
 */
export async function apiGet(path, params = {}, opts = {}) {
  const ttl = typeof opts.ttl === 'number' ? opts.ttl : DEFAULT_TTL_MS;
  const key = cacheKey(path, params);
  const cached = cacheRead(key);
  staleFlag = false;

  if (!opts.force && cached && Date.now() - cached.ts < ttl) {
    return cached.data;
  }

  const conf = apiConfig();
  const qs = new URLSearchParams(params).toString();
  const url = conf.base + path + (qs ? '?' + qs : '');

  let lastError = null;
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt += 1) {
    try {
      const res = await fetch(url, { headers: conf.headers });
      if (res.status === 429) {
        lastError = new Error('CoinGecko rate limit reached (HTTP 429).');
        if (attempt < BACKOFF_MS.length) {
          await sleep(BACKOFF_MS[attempt]);
          continue;
        }
        break;
      }
      if (!res.ok) {
        throw new Error('CoinGecko API error: HTTP ' + res.status);
      }
      const data = await res.json();
      cacheWrite(key, data);
      return data;
    } catch (err) {
      lastError = err;
      break; // network/parse errors are not retried; stale fallback below
    }
  }

  // Graceful degradation: serve stale cache rather than nothing.
  if (cached) {
    staleFlag = true;
    return cached.data;
  }
  throw lastError || new Error('CoinGecko API request failed.');
}
