/**
 * TailScope — pure logic library.
 *
 * Everything in this module is side-effect free (no DOM, no network, no
 * storage) so it can be unit-tested under Node with `node --test`.
 * The browser app (`app.js`) and the test-suite (`tests/`) both import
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
 * Extract a USD number from a CoinGecko value of either shape the API
 * uses: a plain number, or a currency map (`{usd: number, eur: ...}`).
 * In GET /coins/{id}, market_data mixes both — current_price / ath /
 * ath_change_percentage are currency maps, while other fields may be
 * plain numbers — so every market_data value must pass through here
 * before it reaches a numeric formatter. Returns null when no finite
 * USD number is available.
 * @param {*} v
 * @returns {number|null}
 */
export function usdValue(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v && typeof v === 'object' && typeof v.usd === 'number') {
    return Number.isFinite(v.usd) ? v.usd : null;
  }
  return null;
}

/**
 * Fraction digits for a sub-cent amount (|n| in (0, 0.01)): enough to
 * show ~4 significant digits. A fixed 8 decimals rounded REAL long-tail
 * prices to zero — the captured markets fixtures contain live coins at
 * 3.1e-12 USD (copper), 2.1e-10 (baby-doge-coin), 4.7e-9 (guacamole)…
 * which all rendered as "$0.00000000" (v3.3 fix).
 * @param {number} abs Absolute value in (0, 0.01).
 * @returns {number} Fraction digit count, 8..20.
 */
function subCentDigits(abs) {
  return Math.min(20, Math.max(8, Math.ceil(-Math.log10(abs)) + 3));
}

/**
 * Format a USD amount. Small prices get more decimals; `compact` uses
 * Intl compact notation ($1.23M). Null/NaN renders as an em dash.
 * @param {number|null|undefined} n
 * @param {boolean} [compact]
 * @returns {string}
 */
export function fmtUSD(n, compact) {
  if (n === null || n === undefined || typeof n !== 'number' || !Number.isFinite(n)) return '—';
  if (compact) {
    return '$' + new Intl.NumberFormat('en-US', {
      notation: 'compact', maximumFractionDigits: 2
    }).format(n);
  }
  const abs = Math.abs(n);
  let digits;
  if (abs >= 1) digits = 2;
  else if (abs >= 0.01) digits = 4;
  else if (abs > 0) digits = subCentDigits(abs);
  else digits = 8;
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
  // Hardened: anything that is not a finite number (including a raw
  // CoinGecko currency map passed by mistake) renders as a dash instead
  // of throwing on n.toFixed — the v3.2 compare crash.
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2) + '%';
}

/**
 * CSS class for a percentage value: 'up', 'down', or ''.
 * @param {number|null|undefined} n
 * @returns {string}
 */
export function pctClass(n) {
  // Hardened like fmtPct: a non-number (e.g. a raw currency map) gets no
  // class instead of silently comparing as 'down'.
  if (typeof n !== 'number' || Number.isNaN(n)) return '';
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
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validate a URL for use in an href: only absolute http(s) URLs pass.
 * Third-party data (e.g. a token's homepage from the API) must never be
 * able to smuggle a `javascript:` or `data:` URL into a clickable link.
 * @param {*} u
 * @returns {string|null} The normalised URL, or null when unusable.
 */
export function safeHttpUrl(u) {
  if (typeof u !== 'string' || !u.trim()) return null;
  try {
    const url = new URL(u.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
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

/* ------------------------------------------------------------------ *
 * v3: score tiers, heatmap, presets, CSV, compare, snapshot delta
 * ------------------------------------------------------------------ */

/**
 * Colour tier for a score: used for the score pill + mini bar.
 * @param {number} score 0..100
 * @returns {'hot'|'warm'|'cool'|'cold'}
 */
export function scoreTier(score) {
  const s = typeof score === 'number' ? score : 0;
  if (s >= 70) return 'hot';
  if (s >= 50) return 'warm';
  if (s >= 30) return 'cool';
  return 'cold';
}

/**
 * Map a % change to a heat intensity in -1..1 (log-ish compression via a
 * fixed scale: ±40% saturates). Null/NaN → 0.
 * @param {number|null|undefined} changePct
 * @returns {number} -1..1
 */
export function heatIntensity(changePct) {
  if (typeof changePct !== 'number' || Number.isNaN(changePct)) return 0;
  return Math.max(-1, Math.min(1, changePct / 40));
}

/**
 * Inline style colours for a heatmap cell given a % change.
 * Green shades for gains, red for losses, neutral for ~0 / missing.
 * @param {number|null|undefined} changePct
 * @returns {{background:string, color:string}}
 */
export function heatStyle(changePct) {
  const t = heatIntensity(changePct);
  if (t === 0) return { background: 'rgba(147,160,189,0.14)', color: '#e8ecf6' };
  const a = 0.18 + Math.abs(t) * 0.62; // alpha 0.18..0.80
  if (t > 0) return { background: 'rgba(20,241,149,' + a.toFixed(3) + ')', color: t > 0.55 ? '#04150d' : '#e8ecf6' };
  return { background: 'rgba(246,70,93,' + a.toFixed(3) + ')', color: t < -0.55 ? '#ffffff' : '#e8ecf6' };
}

/**
 * Prepare heatmap cells from enriched coins: sorted by market cap desc,
 * each with a flex `weight` (sqrt of its share of the largest cap, so area
 * perception stays sane) and its heat intensity.
 * @param {object[]} coins Enriched coins.
 * @param {number} [limit] Max cells (default 60).
 * @returns {Array<{id:string,name:string,symbol:string,image:(string|null),
 *           market_cap:number, change7d:(number|null), score:number, weight:number}>}
 */
export function heatmapCells(coins, limit = 60) {
  const list = (Array.isArray(coins) ? coins : [])
    .filter((c) => c && typeof c.market_cap === 'number' && c.market_cap > 0)
    .sort((a, b) => b.market_cap - a.market_cap)
    .slice(0, limit);
  if (!list.length) return [];
  const max = list[0].market_cap;
  return list.map((c) => ({
    id: c.id,
    name: c.name || '',
    symbol: c.symbol || '',
    image: c.image || null,
    market_cap: c.market_cap,
    change7d: typeof c.change7d === 'number' ? c.change7d : null,
    score: typeof c.score === 'number' ? c.score : 0,
    weight: Math.max(1, Math.round(Math.sqrt(c.market_cap / max) * 10))
  }));
}

/**
 * Screener presets. Each returns a filtered copy of the enriched set.
 *  gems     — score ≥ 70 and micro/small cap band
 *  momentum — 7d change > +30%
 *  turnover — vol/mcap in the top quartile of the set
 *  oversold — 7d change < −30% but score still mid-range (35..75)
 * @param {object[]} coins Enriched coins.
 * @param {string} preset 'gems'|'momentum'|'turnover'|'oversold'|'none'
 * @returns {object[]}
 */
export function applyPreset(coins, preset) {
  const list = Array.isArray(coins) ? coins : [];
  switch (preset) {
    case 'gems':
      return list.filter((c) => c.score >= 70 &&
        (capBand(c.market_cap) === 'micro' || capBand(c.market_cap) === 'small'));
    case 'momentum':
      return list.filter((c) => typeof c.change7d === 'number' && c.change7d > 30);
    case 'turnover': {
      const ratios = list.map((c) => c.volRatio || 0).sort((a, b) => a - b);
      if (!ratios.length) return [];
      const threshold = ratios[Math.floor(ratios.length * 0.75)];
      return list.filter((c) => (c.volRatio || 0) >= threshold && (c.volRatio || 0) > 0);
    }
    case 'oversold':
      return list.filter((c) => typeof c.change7d === 'number' && c.change7d < -30 &&
        c.score >= 35 && c.score <= 75);
    default:
      return [...list];
  }
}

/**
 * Escape one CSV field (quote when it contains , " or a newline).
 * Fields that look like spreadsheet formulas (=, +, -, @ …) are prefixed
 * with a single quote so a hostile token name cannot execute as a formula
 * when the export is opened in Excel/Sheets (CSV injection). Plain numbers
 * — including negative changes — are exempt: Number() parses them, and a
 * bare number is not a formula.
 */
function csvField(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+@\t\r-]/.test(s) && Number.isNaN(Number(s))) s = "'" + s;
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/**
 * Build a CSV export of enriched coins (the current radar view).
 * @param {object[]} coins Enriched coins.
 * @returns {string} CSV text with a header row.
 */
export function coinsToCsv(coins) {
  const header = ['Rank', 'Token', 'Symbol', 'Radar Score', 'Price (USD)',
    'Change 24h %', 'Change 7d %', 'Volume 24h (USD)', 'Market Cap (USD)', 'Vol/MCap'];
  const num = (n, d) => (typeof n === 'number' ? n.toFixed(d) : '');
  // Sub-cent prices need the same significant-digit treatment as fmtUSD:
  // toFixed(8) exported real micro prices (down to 3.1e-12) as 0.00000000.
  const price = (n) => {
    if (typeof n !== 'number') return '';
    const abs = Math.abs(n);
    return abs > 0 && abs < 0.01 ? n.toFixed(subCentDigits(abs)) : n.toFixed(8);
  };
  const rows = (Array.isArray(coins) ? coins : []).map((c, i) => [
    i + 1, c.name || '', (c.symbol || '').toUpperCase(), c.score,
    price(c.current_price), num(c.change24, 2), num(c.change7d, 2),
    num(c.total_volume, 2), num(c.market_cap, 2), num(c.volRatio, 4)
  ].map(csvField).join(','));
  return [header.join(','), ...rows].join('\n');
}

/**
 * Normalise two market_chart price series onto a shared "% change from
 * start" scale so they can be overlaid on one chart. The longer series is
 * evenly down-sampled to the shorter one's length.
 * @param {Array<[number, number]>} pricesA [ts, price] pairs.
 * @param {Array<[number, number]>} pricesB
 * @returns {{a:number[], b:number[], timestamps:number[]} | null}
 *          Percent-change values (0 = start). Null when either series is unusable.
 */
export function normalizeSeries(pricesA, pricesB) {
  const clean = (arr) => (Array.isArray(arr) ? arr : [])
    .filter((p) => Array.isArray(p) && typeof p[1] === 'number' && p[1] > 0);
  const a = clean(pricesA);
  const b = clean(pricesB);
  if (a.length < 2 || b.length < 2) return null;
  const n = Math.min(a.length, b.length);
  const sample = (arr) => {
    const out = [];
    for (let i = 0; i < n; i += 1) {
      out.push(arr[Math.round((i / (n - 1)) * (arr.length - 1))]);
    }
    return out;
  };
  const sa = sample(a);
  const sb = sample(b);
  const pct = (series) => {
    const base = series[0][1];
    return series.map((p) => ((p[1] - base) / base) * 100);
  };
  return {
    a: pct(sa),
    b: pct(sb),
    timestamps: sa.map((p) => p[0])
  };
}

/**
 * Position of a price inside a [low, high] range, 0..1 (for the 24h
 * range bar). Returns null when inputs are unusable.
 * @param {number} price @param {number} low @param {number} high
 * @returns {number|null}
 */
export function rangePosition(price, low, high) {
  if (typeof price !== 'number' || typeof low !== 'number' ||
      typeof high !== 'number' || high <= low) return null;
  return Math.min(1, Math.max(0, (price - low) / (high - low)));
}

/**
 * Build a storable snapshot of the current radar scores.
 * @param {object[]} coins Enriched coins.
 * @returns {{ts:number, scores:Object<string, number>}}
 */
export function buildSnapshot(coins) {
  const scores = {};
  for (const c of Array.isArray(coins) ? coins : []) {
    if (c && c.id && typeof c.score === 'number' && Number.isFinite(c.score)) {
      scores[c.id] = c.score;
    }
  }
  return { ts: Date.now(), scores };
}

/**
 * Compare current coins against a previous snapshot.
 * @param {{scores:Object<string, number>}|null} prev Snapshot from buildSnapshot.
 * @param {object[]} coins Enriched coins (current).
 * @returns {Map<string, {delta:(number|null), isNew:boolean}>}
 *          delta is null when there is no previous snapshot at all.
 */
export function snapshotDelta(prev, coins) {
  const out = new Map();
  const prevScores = prev && prev.scores ? prev.scores : null;
  for (const c of Array.isArray(coins) ? coins : []) {
    if (!c || !c.id) continue;
    const prevVal = prevScores
      ? prevScores[c.id] : undefined;
    if (!prevScores) {
      out.set(c.id, { delta: null, isNew: false });
    } else if (typeof prevVal === 'number' && Number.isFinite(prevVal) &&
               typeof c.score === 'number' && Number.isFinite(c.score)) {
      out.set(c.id, { delta: c.score - prevVal, isNew: false });
    } else {
      // Absent — or present but corrupt (non-numeric, e.g. a hand-edited
      // localStorage entry): treat as newly seen rather than computing a
      // NaN delta that would render as "▼NaN" in the UI.
      out.set(c.id, { delta: null, isNew: true });
    }
  }
  return out;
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
      case 'name': return (c.name || '').toLowerCase();
      default: return c[key];
    }
  };
  // Missing values (null / undefined / NaN — e.g. a coin with no 24h
  // change reported) always sort LAST, in both directions. Mapping them
  // to -Infinity put them last descending but first ascending.
  const missing = (v) => v === null || v === undefined ||
    (typeof v === 'number' && Number.isNaN(v));
  return [...coins].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    const ma = missing(va);
    const mb = missing(vb);
    if (ma && mb) return 0;
    if (ma) return 1;
    if (mb) return -1;
    if (va < vb) return -1 * dir;
    if (va > vb) return 1 * dir;
    return 0;
  });
}
