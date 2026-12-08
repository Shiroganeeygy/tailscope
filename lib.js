/**
 * TailScope — pure logic library.
 *
 * Everything in this module is side-effect free (no DOM, no network, no
 * storage) so it can be unit-tested under Node with `node --test`.
 * The browser app (`js/app.js`) and the test-suite (`tests/`) both import
 * from here, which guarantees the score the UI shows is the score the
 * tests verify.
 */

/* ------------------------------------------------------------------ *
 * Under-the-Radar Score
 *
 * Score = round(100 * (0.40 * momentum + 0.35 * intensity + 0.25 * smallCap))
 *
 * Each component is mapped to 0..1 with FIXED input ranges so scores are
 * comparable across refreshes:
 *   momentum  : 7d price change %, clamped to [-50, +100], mapped linearly.
 *   intensity : 24h volume / market cap, log10-scaled over [0.001, ~3.16].
 *   smallCap  : log10(market cap) over [$100K, $10B], inverted — smaller
 *               market cap earns a larger bonus.
 * Missing values count as neutral (momentum 0%) or zero (volume, cap).
 * ------------------------------------------------------------------ */

/**
 * Clamp a number into the 0..1 range. NaN becomes 0.
 * @param {number} x
 * @returns {number}
 */
export function clamp01(x) {
  if (typeof x !== 'number' || Number.isNaN(x)) return 0;
  return Math.min(1, Math.max(0, x));
}

/**
 * Compute the Under-the-Radar Score for one CoinGecko markets object.
 * @param {object} coin CoinGecko `/coins/markets` entry.
 * @returns {{score:number, momentum:number, intensity:number, smallCap:number,
 *            volRatio:number, change24:(number|null), change7d:(number|null)}}
 */
export function computeScore(coin) {
  const raw7d = coin ? coin.price_change_percentage_7d_in_currency : null;
  const change7d = typeof raw7d === 'number' ? raw7d : null;
  const momentum = clamp01(((change7d ?? 0) - (-50)) / (100 - (-50)));

  const mcap = coin && typeof coin.market_cap === 'number' ? coin.market_cap : 0;
  const vol = coin && typeof coin.total_volume === 'number' ? coin.total_volume : 0;
  const volRatio = mcap > 0 ? vol / mcap : 0;
  const intensity = clamp01((Math.log10(Math.max(volRatio, 0.0001)) - (-3)) / (0.5 - (-3)));

  let smallCap = 0;
  if (mcap > 0) {
    smallCap = 1 - clamp01((Math.log10(mcap) - 5) / (10 - 5));
  }

  const score = Math.round(100 * (0.40 * momentum + 0.35 * intensity + 0.25 * smallCap));
  const raw24 = coin ? coin.price_change_percentage_24h_in_currency : null;
  return {
    score,
    momentum,
    intensity,
    smallCap,
    volRatio,
    change24: typeof raw24 === 'number' ? raw24 : null,
    change7d
  };
}

/**
 * Return a NEW coin object enriched with score fields (input not mutated).
 * Adds: score, volRatio, change24, change7d.
 * @param {object} coin
 * @returns {object}
 */
export function enrichCoin(coin) {
  const s = computeScore(coin);
  return {
    ...coin,
    score: s.score,
    volRatio: s.volRatio,
    change24: s.change24,
    change7d: s.change7d
  };
}

/* ------------------------------------------------------------------ *
 * Long Tail Index — aggregate stats over the radar set.
 * ------------------------------------------------------------------ */

/**
 * Median of a numeric array (returns null for an empty array).
 * @param {number[]} values
 * @returns {number|null}
 */
export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Aggregate the "Long Tail Index" from a set of markets objects (raw or
 * enriched — the raw CoinGecko fields are what is read).
 * @param {object[]} coins
 * @returns {{count:number, medianChange7d:(number|null), pctGreen7d:(number|null),
 *            totalMarketCap:number, totalVolume:number}}
 */
export function computeLongTailIndex(coins) {
  const list = Array.isArray(coins) ? coins : [];
  const changes = [];
  let green = 0;
  let totalMarketCap = 0;
  let totalVolume = 0;
  for (const c of list) {
    const chg = c ? c.price_change_percentage_7d_in_currency : null;
    if (typeof chg === 'number') {
      changes.push(chg);
      if (chg > 0) green += 1;
    }
    if (c && typeof c.market_cap === 'number') totalMarketCap += c.market_cap;
    if (c && typeof c.total_volume === 'number') totalVolume += c.total_volume;
  }
  return {
    count: list.length,
    medianChange7d: median(changes),
    pctGreen7d: changes.length ? (green / changes.length) * 100 : null,
    totalMarketCap,
    totalVolume
  };
}

/* ------------------------------------------------------------------ *
 * Formatting helpers
 * ------------------------------------------------------------------ */

/**
 * Format a USD amount. Small prices get more decimals; `compact` uses
 * Intl compact notation ($1.23M). Null/NaN renders as an em dash.
 * @param {number|null|undefined} n
 * @param {boolean} [compact]
 * @returns {string}
 */
export function fmtUSD(n, compact) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (compact) {
    return '$' + new Intl.NumberFormat('en-US', {
      notation: 'compact', maximumFractionDigits: 2
    }).format(n);
  }
  const digits = n >= 1 ? 2 : n >= 0.01 ? 4 : 8;
  return '$' + n.toLocaleString('en-US', {
    minimumFractionDigits: digits, maximumFractionDigits: digits
  });
}

/**
 * Format a percentage with an explicit + sign for positives.
 * @param {number|null|undefined} n
 * @returns {string}
 */
export function fmtPct(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2) + '%';
}

/**
 * CSS class for a percentage value: 'up', 'down', or ''.
 * @param {number|null|undefined} n
 * @returns {string}
 */
export function pctClass(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '';
  return n >= 0 ? 'up' : 'down';
}

/**
 * Escape a string for safe interpolation into HTML.
 * @param {*} s
 * @returns {string}
 */
export function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ------------------------------------------------------------------ *
 * Filtering & sorting (operate on enriched coins: score/change24/…)
 * ------------------------------------------------------------------ */

/**
 * Market-cap band for a market cap value.
 * @param {number} mcap
 * @returns {'micro'|'small'|'mid'|'large'}
 */
export function capBand(mcap) {
  const m = typeof mcap === 'number' ? mcap : 0;
  if (m < 1e7) return 'micro';
  if (m < 1e8) return 'small';
  if (m < 1e9) return 'mid';
  return 'large';
}

/**
 * Filter enriched coins.
 * @param {object[]} coins Enriched coins (see {@link enrichCoin}).
 * @param {{query?:string, mover?:string, cap?:string,
 *          watchlistOnly?:boolean, watchlist?:Set<string>}} f
 * @returns {object[]}
 */
export function filterCoins(coins, f) {
  const query = (f.query || '').trim().toLowerCase();
  const mover = f.mover || 'all';
  const cap = f.cap || 'all';
  const watch = f.watchlist || new Set();
  return coins.filter((c) => {
    if (f.watchlistOnly && !watch.has(c.id)) return false;
    if (query) {
      const hay = ((c.name || '') + ' ' + (c.symbol || '')).toLowerCase();
      if (!hay.includes(query)) return false;
    }
    if (mover === 'gainers24' && !(c.change24 > 0)) return false;
    if (mover === 'losers24' && !(c.change24 < 0)) return false;
    if (mover === 'gainers7d' && !(c.change7d > 0)) return false;
    if (mover === 'losers7d' && !(c.change7d < 0)) return false;
    if (cap !== 'all' && capBand(c.market_cap) !== cap) return false;
    return true;
  });
}

/**
 * Sort enriched coins by a key. Returns a new array.
 * @param {object[]} coins
 * @param {string} key One of score|name|current_price|change24|change7d|
 *                     total_volume|market_cap|volRatio.
 * @param {number} dir 1 = ascending, -1 = descending.
 * @returns {object[]}
 */
export function sortCoins(coins, key, dir) {
  const value = (c) => {
    switch (key) {
      case 'score': return c.score;
      case 'name': return (c.name || '').toLowerCase();
      case 'change24': return c.change24 == null ? -Infinity : c.change24;
      case 'change7d': return c.change7d == null ? -Infinity : c.change7d;
      case 'volRatio': return c.volRatio;
      default: return c[key] == null ? -Infinity : c[key];
    }
  };
  return [...coins].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va < vb) return -1 * dir;
    if (va > vb) return 1 * dir;
    return 0;
  });
}
