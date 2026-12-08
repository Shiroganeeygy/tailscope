/**
 * TailScope — browser app entry point.
 *
 * Wires the pure logic in `lib.js` and the API client in `api.js`
 * to the DOM: the radar table/cards, the Long Tail Index strip, the
 * trending strip, the Solana DEX pools section, the token detail modal,
 * and the localStorage-backed watchlist.
 *
 * Data sources (CoinGecko API — see README "How CoinGecko API is used"):
 *   GET /coins/markets            radar set (category = Solana ecosystem / meme)
 *   GET /global                   header market stats
 *   GET /search/trending          trending strip
 *   GET /coins/{id}               detail modal + compare tool
 *   GET /coins/{id}/market_chart  detail chart (24h/7d/30d/90d) + compare overlay
 *   GET /onchain/networks/solana/trending_pools   DEX pools section
 *
 * v3 additions: token logos everywhere, heatmap view, screener presets,
 * CSV export, snapshot deltas (score ▲/▼ + NEW badges vs the last visit,
 * stored in localStorage), a two-token compare tool, and a detail modal
 * with 24h range bar, ATH/ATL, supply stats and category tags.
 */

import { apiGet, apiGetWithMeta } from './api.js';
import {
  applyPreset, buildSnapshot, coinsToCsv, computeLongTailIndex, enrichCoin,
  escapeHtml, filterCoins, fmtPct, fmtUSD, heatStyle, heatmapCells,
  normalizeSeries, pctClass, rangePosition, safeHttpUrl, scoreTier,
  snapshotDelta, sortCoins, usdValue
} from './lib.js';

const TOP_N_EXCLUDED = 20;      // majors removed from the radar list
const PER_PAGE = 250;           // one page covers the ecosystem list
const AUTO_REFRESH_MS = 180000; // 3 minutes
const WATCHLIST_KEY = 'tailscope:watchlist';
const SNAPSHOT_KEY = 'tailscope:snapshot';

/* ---------------- State ---------------- */

const state = {
  coins: [],            // enriched radar coins (long tail only)
  knownIds: new Set(),  // every id in the raw category response (incl. majors)
  sortKey: 'score',
  sortDir: -1,
  view: 'table',
  dataset: 'solana-ecosystem',
  preset: 'none',
  watchlist: loadWatchlist(),
  delta: new Map(),     // id -> {delta, isNew} vs the previous visit's snapshot
  loading: true,
  timer: null,
  detail: { id: null, days: 7 },
  compare: { open: false }
};

/* ---------------- DOM ---------------- */

const els = {};
[
  'searchInput', 'datasetSelect', 'moverFilter', 'capFilter', 'watchlistChk',
  'refreshBtn', 'autoRefreshChk', 'viewTableBtn', 'viewCardsBtn',
  'viewHeatmapBtn', 'statusText',
  'lastUpdated', 'excludedNote', 'errorBanner', 'radarBody', 'cardsGrid',
  'tableView', 'cardsView', 'heatmapView', 'heatmapGrid', 'heatmapEmpty',
  'tableEmpty', 'cardsEmpty', 'globalStats',
  'statMcap', 'statMcapChange', 'statVolume', 'indexStrip', 'idxCount',
  'idxMedian7d', 'idxGreen', 'idxMcap', 'idxVolume', 'trendingSection',
  'trendingStrip', 'trendingNote', 'poolsSection', 'poolsGrid',
  'detailModal', 'detailContent', 'detailClose',
  'exportBtn', 'compareA', 'compareB', 'compareBtn',
  'compareModal', 'compareContent', 'compareClose'
].forEach((id) => { els[id] = document.getElementById(id); });

/* ---------------- Snapshot (score deltas vs last visit) ---------------- */

/** Each dataset keeps its OWN snapshot slot, so baselines never mix. */
function snapshotKey() {
  return SNAPSHOT_KEY + ':' + state.dataset;
}

function loadSnapshot() {
  try {
    const raw = JSON.parse(localStorage.getItem(snapshotKey()) || 'null');
    return raw && raw.scores ? raw : null;
  } catch {
    return null;
  }
}

function saveSnapshot() {
  try {
    localStorage.setItem(snapshotKey(), JSON.stringify(buildSnapshot(state.coins)));
  } catch { /* best-effort */ }
}

/** Small HTML badge for a token's score movement since the last visit. */
function deltaBadge(coin) {
  const d = state.delta.get(coin.id);
  if (!d) return '';
  if (d.isNew) return ' <span class="new-badge" title="New to the radar since your last visit">NEW</span>';
  if (d.delta === null || d.delta === 0) return '';
  const up = d.delta > 0;
  return ' <span class="delta ' + (up ? 'up' : 'down') + '" title="Score change since your last visit">' +
    (up ? '▲' : '▼') + Math.abs(d.delta) + '</span>';
}

/** Score pill (tier-coloured) + delta badge, shared by table/cards/heatmap. */
function scorePill(coin) {
  return '<span class="score-pill tier-' + scoreTier(coin.score) + '">' + coin.score + '</span>' +
    deltaBadge(coin);
}

/* ---------------- Animated numbers ---------------- */

const REDUCED_MOTION = typeof window !== 'undefined' && window.matchMedia &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Animate an element's numeric text from its current value to `to`. */
function animateValue(el, to, format) {
  if (!el || typeof to !== 'number' || Number.isNaN(to)) {
    if (el) el.textContent = format(to);
    return;
  }
  const from = typeof el._num === 'number' ? el._num : 0;
  el._num = to;
  if (REDUCED_MOTION || from === to) { el.textContent = format(to); return; }
  const start = performance.now();
  const dur = 600;
  const step = (t) => {
    const p = Math.min(1, (t - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = format(from + (to - from) * eased);
    if (p < 1 && el._num === to) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/* ---------------- Watchlist (localStorage) ---------------- */

function loadWatchlist() {
  try {
    const raw = JSON.parse(localStorage.getItem(WATCHLIST_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

function saveWatchlist() {
  try {
    localStorage.setItem(WATCHLIST_KEY, JSON.stringify([...state.watchlist]));
  } catch { /* best-effort */ }
}

function toggleWatch(id) {
  if (state.watchlist.has(id)) state.watchlist.delete(id);
  else state.watchlist.add(id);
  saveWatchlist();
  render();
}

function starBtn(coin) {
  const on = state.watchlist.has(coin.id);
  return '<button type="button" class="star-btn' + (on ? ' on' : '') +
    '" data-star="' + escapeHtml(coin.id) + '" title="' +
    (on ? 'Remove from watchlist' : 'Add to watchlist') +
    '" aria-label="Toggle watchlist">★</button>';
}

/* ---------------- Canvas drawing ---------------- */

/** Draw a small sparkline into a canvas. `glow` adds a soft shadow (top scorer). */
function drawSparkline(canvas, prices, positive, glow) {
  if (!canvas || !prices || prices.length < 2) return;
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = max - min || 1;
  const pad = 2;
  ctx.clearRect(0, 0, w, h);
  if (glow && !REDUCED_MOTION) {
    ctx.shadowColor = positive ? 'rgba(20,241,149,0.85)' : 'rgba(246,70,93,0.85)';
    ctx.shadowBlur = 7;
  }
  ctx.beginPath();
  prices.forEach((p, i) => {
    const x = pad + (i / (prices.length - 1)) * (w - pad * 2);
    const y = pad + (1 - (p - min) / range) * (h - pad * 2);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = positive ? '#2ebd85' : '#f6465d';
  ctx.lineWidth = glow ? 2 : 1.5;
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.lineTo(w - pad, h);
  ctx.lineTo(pad, h);
  ctx.closePath();
  ctx.fillStyle = positive ? 'rgba(46,189,133,0.12)' : 'rgba(246,70,93,0.12)';
  ctx.fill();
}

/**
 * Fit a canvas's backing store to its CSS size × devicePixelRatio
 * (capped at 2) and return { ctx, w, h } in CSS pixels with the context
 * pre-scaled. The modal charts are CSS-stretched to the modal width, so
 * drawing at the fixed 720×240 attribute size looked blurry on retina
 * displays and wide screens.
 */
function fitCanvas(canvas) {
  const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  const w = canvas.clientWidth || canvas.width;
  const h = canvas.clientHeight || canvas.height;
  const W = Math.max(2, Math.round(w * dpr));
  const H = Math.max(2, Math.round(h * dpr));
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

/** Draw the larger detail-modal price chart. */
function drawChart(canvas, prices) {
  if (!canvas || !prices || prices.length < 2) return;
  const { ctx, w, h } = fitCanvas(canvas);
  if (!ctx) return;
  const values = prices.map((p) => p[1]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const padX = 6;
  const padY = 10;
  const positive = values[values.length - 1] >= values[0];
  ctx.clearRect(0, 0, w, h);

  // horizontal gridlines at min / mid / max
  ctx.strokeStyle = 'rgba(147,160,189,0.18)';
  ctx.lineWidth = 1;
  [0, 0.5, 1].forEach((t) => {
    const y = padY + t * (h - padY * 2);
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(w - padX, y);
    ctx.stroke();
  });

  ctx.beginPath();
  values.forEach((v, i) => {
    const x = padX + (i / (values.length - 1)) * (w - padX * 2);
    const y = padY + (1 - (v - min) / range) * (h - padY * 2);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = positive ? '#14f195' : '#f6465d';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.lineTo(w - padX, h - padY);
  ctx.lineTo(padX, h - padY);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, positive ? 'rgba(20,241,149,0.25)' : 'rgba(246,70,93,0.25)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fill();
}

/* ---------------- Rendering: radar ---------------- */

function sparkCanvas(coin, w, h) {
  const idx = state.coins.indexOf(coin);
  return '<canvas class="spark" width="' + w + '" height="' + h +
    '" data-spark="' + idx + '"></canvas>';
}

function skeletonRows() {
  return Array.from({ length: 8 }, () =>
    '<tr class="skeleton-row"><td colspan="10"><div class="skeleton"></div></td></tr>'
  ).join('');
}

function skeletonCards() {
  return Array.from({ length: 6 }, () =>
    '<div class="card"><div class="skeleton tall"></div></div>'
  ).join('');
}

function currentFilters() {
  return {
    query: els.searchInput.value,
    mover: els.moverFilter.value,
    cap: els.capFilter.value,
    watchlistOnly: els.watchlistChk.checked,
    watchlist: state.watchlist
  };
}

/** The current filtered + preset-filtered + sorted view of the radar. */
function currentView() {
  const filtered = applyPreset(
    filterCoins(state.coins, currentFilters()), state.preset
  );
  return sortCoins(filtered, state.sortKey, state.sortDir);
}

function render() {
  if (state.loading && state.coins.length === 0) {
    els.radarBody.innerHTML = skeletonRows();
    els.cardsGrid.innerHTML = skeletonCards();
    els.heatmapGrid.innerHTML = '';
    return;
  }
  const filtered = currentView();
  const topScore = state.coins.reduce((m, c) => Math.max(m, c.score), 0);
  // Heatmap cells drop coins without a market cap, so the heatmap's
  // empty state must follow the CELL count — a filtered set whose coins
  // all lack a market cap would otherwise show a blank grid with no note.
  const cells = heatmapCells(filtered);

  els.tableEmpty.hidden = filtered.length > 0;
  els.cardsEmpty.hidden = filtered.length > 0;
  els.heatmapEmpty.hidden = cells.length > 0;

  els.radarBody.innerHTML = filtered.map((c, i) =>
    '<tr data-open="' + escapeHtml(c.id) + '" title="Click for details" style="--i:' + Math.min(i, 24) + '">' +
      '<td>' + starBtn(c) + '</td>' +
      '<td class="score-cell"><div class="score-line">' + scorePill(c) + '</div>' +
        '<div class="score-bar tier-' + scoreTier(c.score) + '"><div style="width:' + c.score + '%"></div></div></td>' +
      '<td><div class="token-cell">' +
        (c.image ? '<img class="token-logo" src="' + escapeHtml(c.image) + '" alt="" loading="lazy">' : '') +
        '<div><div class="token-name">' + escapeHtml(c.name) + '</div>' +
        '<div class="token-symbol">' + escapeHtml(c.symbol) + '</div></div></div></td>' +
      '<td class="num">' + fmtUSD(c.current_price) + '</td>' +
      '<td class="num heat ' + pctClass(c.change24) + '">' + fmtPct(c.change24) + '</td>' +
      '<td class="num heat ' + pctClass(c.change7d) + '">' + fmtPct(c.change7d) + '</td>' +
      '<td class="num">' + fmtUSD(c.total_volume, true) + '</td>' +
      '<td class="num">' + fmtUSD(c.market_cap, true) + '</td>' +
      '<td class="num">' + (c.volRatio ? c.volRatio.toFixed(3) : '—') + '</td>' +
      '<td>' + sparkCanvas(c, 110, 30) + '</td>' +
    '</tr>'
  ).join('');

  els.cardsGrid.innerHTML = filtered.map((c, i) =>
    '<article class="card" data-open="' + escapeHtml(c.id) + '" title="Click for details" style="--i:' + Math.min(i, 24) + '">' +
      '<div class="card-head">' +
        (c.image ? '<img class="token-logo" src="' + escapeHtml(c.image) + '" alt="" loading="lazy">' : '') +
        '<div><div class="token-name">' + escapeHtml(c.name) + '</div>' +
        '<div class="token-symbol">' + escapeHtml(c.symbol) + '</div></div>' +
        '<span class="card-actions">' + starBtn(c) + scorePill(c) + '</span></div>' +
      '<div class="card-price">' + fmtUSD(c.current_price) + '</div>' +
      sparkCanvas(c, 260, 56) +
      '<div class="card-row"><span>24h</span><b class="' + pctClass(c.change24) + '">' + fmtPct(c.change24) + '</b></div>' +
      '<div class="card-row"><span>7d</span><b class="' + pctClass(c.change7d) + '">' + fmtPct(c.change7d) + '</b></div>' +
      '<div class="card-row"><span>Volume 24h</span><b>' + fmtUSD(c.total_volume, true) + '</b></div>' +
      '<div class="card-row"><span>Market cap</span><b>' + fmtUSD(c.market_cap, true) + '</b></div>' +
      '<div class="card-row"><span>Vol / MCap</span><b>' + (c.volRatio ? c.volRatio.toFixed(3) : '—') + '</b></div>' +
    '</article>'
  ).join('');

  // Heatmap: same filtered set, sized by market cap, coloured by 7d change.
  els.heatmapGrid.innerHTML = cells.map((cell, i) => {
    const hs = heatStyle(cell.change7d);
    const coin = state.coins.find((c) => c.id === cell.id);
    return '<button type="button" class="heat-cell" data-open="' + escapeHtml(cell.id) +
      '" style="flex-grow:' + cell.weight + ';background:' + hs.background + ';color:' + hs.color +
      ';--i:' + Math.min(i, 24) + '" title="' + escapeHtml(cell.name) + ' — score ' + cell.score + '">' +
      (cell.image ? '<img class="token-logo sm" src="' + escapeHtml(cell.image) + '" alt="" loading="lazy">' : '') +
      '<span class="heat-symbol">' + escapeHtml(cell.symbol) + '</span>' +
      '<span class="heat-change">' + fmtPct(cell.change7d) + '</span>' +
      (coin ? deltaBadge(coin) : '') +
    '</button>';
  }).join('');

  document.querySelectorAll('canvas[data-spark]').forEach((cv) => {
    const coin = state.coins[Number(cv.getAttribute('data-spark'))];
    if (coin && coin.sparkline_in_7d) {
      drawSparkline(cv, coin.sparkline_in_7d.price, (coin.change7d || 0) >= 0,
        coin.score === topScore && topScore > 0);
    }
  });

  els.statusText.textContent =
    'Showing ' + filtered.length + ' of ' + state.coins.length + ' long-tail tokens' +
    (state.preset !== 'none' ? ' · preset active' : '');
}

function populateCompareSelects() {
  const byScore = [...state.coins].sort((a, b) => b.score - a.score);
  const options = byScore
    .map((c) => '<option value="' + escapeHtml(c.id) + '">' +
      escapeHtml((c.symbol || '').toUpperCase()) + ' — ' + escapeHtml(c.name) +
      ' (score ' + c.score + ')</option>').join('');
  const prevA = els.compareA.value;
  const prevB = els.compareB.value;
  els.compareA.innerHTML = options;
  els.compareB.innerHTML = options;
  if (state.coins.length > 1) {
    // Defaults: the two highest-scored tokens (previously A defaulted to
    // the largest-cap coin while B defaulted by score — inconsistent).
    els.compareA.value = state.coins.some((c) => c.id === prevA) ? prevA : byScore[0].id;
    els.compareB.value = state.coins.some((c) => c.id === prevB) && prevB !== els.compareA.value
      ? prevB : (byScore[1] ? byScore[1].id : els.compareA.value);
  }
}

function setView(view) {
  state.view = view;
  els.tableView.hidden = view !== 'table';
  els.cardsView.hidden = view !== 'cards';
  els.heatmapView.hidden = view !== 'heatmap';
  els.viewTableBtn.classList.toggle('active', view === 'table');
  els.viewCardsBtn.classList.toggle('active', view === 'cards');
  els.viewHeatmapBtn.classList.toggle('active', view === 'heatmap');
  render();
}

/* ---------------- Rendering: Long Tail Index ---------------- */

function renderIndex() {
  const idx = computeLongTailIndex(state.coins);
  if (!idx.count) { els.indexStrip.hidden = true; return; }
  animateValue(els.idxCount, idx.count, (v) => String(Math.round(v)));
  animateValue(els.idxMedian7d, idx.medianChange7d, fmtPct);
  els.idxMedian7d.className = 'stat-value big ' + pctClass(idx.medianChange7d);
  animateValue(els.idxGreen, idx.pctGreen7d, (v) => (v == null || Number.isNaN(v) ? '—' : v.toFixed(0) + '%'));
  animateValue(els.idxMcap, idx.totalMarketCap, (v) => fmtUSD(v, true));
  animateValue(els.idxVolume, idx.totalVolume, (v) => fmtUSD(v, true));
  els.indexStrip.hidden = false;
}

/* ---------------- Rendering: trending ---------------- */

function renderTrending(json) {
  // Drop malformed entries up front: one item without `.item` would
  // otherwise throw inside the sort and kill the whole strip.
  const items = (json && Array.isArray(json.coins))
    ? json.coins.filter((t) => t && t.item && t.item.id) : [];
  if (!items.length) { els.trendingSection.hidden = true; return; }
  // Solana-ecosystem members of the trending list come first.
  const sorted = [...items].sort((a, b) => {
    const am = state.knownIds.has(a.item.id) ? 0 : 1;
    const bm = state.knownIds.has(b.item.id) ? 0 : 1;
    return am - bm;
  });
  const solCount = sorted.filter((t) => state.knownIds.has(t.item.id)).length;
  els.trendingNote.textContent = solCount
    ? solCount + ' of them are in the Solana ecosystem set (marked ◎)'
    : 'none of the trending coins are in the loaded Solana set';
  els.trendingStrip.innerHTML = sorted.map((t) => {
    const it = t.item;
    const chg = it.data && it.data.price_change_percentage_24h
      ? it.data.price_change_percentage_24h.usd : null;
    const inSol = state.knownIds.has(it.id);
    return '<button type="button" class="trend-chip" data-open="' + escapeHtml(it.id) + '">' +
      (it.thumb ? '<img src="' + escapeHtml(it.thumb) + '" alt="" loading="lazy">' : '') +
      '<span class="trend-name">' + escapeHtml(it.symbol) + (inSol ? ' ◎' : '') + '</span>' +
      '<span class="' + pctClass(chg) + '">' + fmtPct(chg) + '</span></button>';
  }).join('');
  els.trendingSection.hidden = false;
}

/* ---------------- Rendering: DEX pools ---------------- */

function renderPools(json) {
  const pools = (json && Array.isArray(json.data)) ? json.data.slice(0, 12) : [];
  if (!pools.length) { els.poolsSection.hidden = true; return; }
  els.poolsGrid.innerHTML = pools.map((p) => {
    const a = p.attributes || {};
    const dex = (p.relationships && p.relationships.dex &&
      p.relationships.dex.data && p.relationships.dex.data.id) || '—';
    const price = a.base_token_price_usd ? Number(a.base_token_price_usd) : null;
    const chg = a.price_change_percentage ? Number(a.price_change_percentage.h24) : null;
    const vol = a.volume_usd ? Number(a.volume_usd.h24) : null;
    const liq = a.reserve_in_usd ? Number(a.reserve_in_usd) : null;
    return '<article class="card pool-card">' +
      '<div class="card-head"><div><div class="token-name">' + escapeHtml(a.name || 'Pool') + '</div>' +
      '<div class="token-symbol">' + escapeHtml(dex) + '</div></div>' +
      '<span class="pool-badge">' + fmtPct(chg) + '</span></div>' +
      '<div class="card-row"><span>Base price</span><b>' + fmtUSD(price) + '</b></div>' +
      '<div class="card-row"><span>Volume 24h</span><b>' + fmtUSD(vol, true) + '</b></div>' +
      '<div class="card-row"><span>Liquidity</span><b>' + fmtUSD(liq, true) + '</b></div>' +
      '<div class="card-row"><span>FDV</span><b>' + fmtUSD(a.fdv_usd ? Number(a.fdv_usd) : null, true) + '</b></div>' +
    '</article>';
  }).join('');
  els.poolsSection.hidden = false;
}

/* ---------------- Detail modal ---------------- */

function openModal() {
  els.detailModal.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  els.detailModal.hidden = true;
  // Only unlock background scrolling when no other modal is still open.
  if (els.compareModal.hidden) document.body.style.overflow = '';
  state.detail.id = null;
}

function stripTags(html) {
  if (!html) return '';
  // DOMParser documents are inert: scripts never run and subresources
  // (e.g. an <img onerror> in a third-party token description) never
  // load — unlike innerHTML on a live-document element.
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return (doc.body && doc.body.textContent || '').trim();
}

let chartSeq = 0; // invalidates in-flight chart loads (range clicks / reopens)

async function openDetail(id) {
  state.detail.id = id;
  state.detail.days = 7;
  chartSeq += 1; // a chart still loading for a previous open must not draw
  openModal();
  els.detailContent.innerHTML = '<p class="loading">Loading token details…</p>';
  try {
    const coin = await apiGet('/coins/' + encodeURIComponent(id), {
      localization: 'false', tickers: 'false', market_data: 'true',
      community_data: 'false', developer_data: 'false', sparkline: 'false'
    });
    if (state.detail.id !== id) return; // modal moved on / closed
    const md = coin.market_data || {};
    // market_data mixes currency maps ({usd: ...}) and plain numbers
    // depending on the field — usdValue (lib.js) normalises both shapes.
    const usd = usdValue;
    const desc = stripTags(coin.description && coin.description.en);
    // Links come from third-party API data: only http(s) URLs may become
    // hrefs, so a `javascript:`/`data:` value can never turn into a
    // clickable script (escapeHtml alone does not stop those schemes).
    const firstUrl = (arr) => safeHttpUrl(
      Array.isArray(arr) ? arr.find((u) => u) : null);
    const homepage = coin.links ? firstUrl(coin.links.homepage) : null;
    const explorer = coin.links ? firstUrl(coin.links.blockchain_site) : null;
    const categories = Array.isArray(coin.categories)
      ? coin.categories.filter(Boolean).slice(0, 8) : [];
    const price = usd(md.current_price);
    const low24 = usd(md.low_24h);
    const high24 = usd(md.high_24h);
    const pos = rangePosition(price, low24, high24);
    const radarCoin = state.coins.find((c) => c.id === id);
    const fmtSupply = (n) => (typeof n === 'number' && n > 0
      ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—');
    els.detailContent.innerHTML =
      '<div class="detail-head">' +
        (coin.image && coin.image.large
          ? '<img src="' + escapeHtml(coin.image.large) + '" alt="">' : '') +
        '<div><h2 id="detailName">' + escapeHtml(coin.name) + '</h2>' +
        '<div class="token-symbol">' + escapeHtml(coin.symbol) +
          (coin.market_cap_rank ? ' · Rank #' + escapeHtml(coin.market_cap_rank) : '') + '</div></div>' +
        (radarCoin ? '<span class="detail-score">' + scorePill(radarCoin) + '</span>' : '') +
        '<span class="detail-price">' + fmtUSD(price) + '</span>' +
      '</div>' +
      (categories.length
        ? '<div class="tag-row">' + categories.map((cat) =>
            '<span class="tag">' + escapeHtml(cat) + '</span>').join('') + '</div>'
        : '') +
      '<div class="detail-changes">' +
        '<span>24h <b class="' + pctClass(usd(md.price_change_percentage_24h)) + '">' + fmtPct(usd(md.price_change_percentage_24h)) + '</b></span>' +
        '<span>7d <b class="' + pctClass(usd(md.price_change_percentage_7d)) + '">' + fmtPct(usd(md.price_change_percentage_7d)) + '</b></span>' +
        '<span>30d <b class="' + pctClass(usd(md.price_change_percentage_30d)) + '">' + fmtPct(usd(md.price_change_percentage_30d)) + '</b></span>' +
        '<span>1y <b class="' + pctClass(usd(md.price_change_percentage_1y)) + '">' + fmtPct(usd(md.price_change_percentage_1y)) + '</b></span>' +
      '</div>' +
      (pos !== null
        ? '<div class="range-wrap"><div class="range-labels"><span>24h low ' + fmtUSD(low24) +
          '</span><span>24h high ' + fmtUSD(high24) + '</span></div>' +
          '<div class="range-bar"><div class="range-marker" style="left:' + (pos * 100).toFixed(1) +
          '%" title="Current price"></div></div></div>'
        : '') +
      '<div class="chart-head"><h3>Price chart</h3>' +
        '<div class="view-toggle" role="group" aria-label="Chart range">' +
          '<button type="button" class="toggle-btn" data-days="1">24h</button>' +
          '<button type="button" class="toggle-btn active" data-days="7">7d</button>' +
          '<button type="button" class="toggle-btn" data-days="30">30d</button>' +
          '<button type="button" class="toggle-btn" data-days="90">90d</button>' +
        '</div></div>' +
      '<canvas id="detailChart" width="720" height="240"></canvas>' +
      '<p class="chart-range" id="chartRange"></p>' +
      '<div class="detail-grid">' +
        '<div class="card-row"><span>Market cap</span><b>' + fmtUSD(usd(md.market_cap), true) + '</b></div>' +
        '<div class="card-row"><span>Fully diluted valuation</span><b>' + fmtUSD(usd(md.fully_diluted_valuation), true) + '</b></div>' +
        '<div class="card-row"><span>Volume 24h</span><b>' + fmtUSD(usd(md.total_volume), true) + '</b></div>' +
        '<div class="card-row"><span>Vol / MCap</span><b>' + (radarCoin ? radarCoin.volRatio.toFixed(3) : '—') + '</b></div>' +
        '<div class="card-row"><span>All-time high</span><b>' + fmtUSD(usd(md.ath)) + '</b></div>' +
        '<div class="card-row"><span>From ATH</span><b class="' + pctClass(usd(md.ath_change_percentage)) + '">' + fmtPct(usd(md.ath_change_percentage)) + '</b></div>' +
        '<div class="card-row"><span>All-time low</span><b>' + fmtUSD(usd(md.atl)) + '</b></div>' +
        '<div class="card-row"><span>From ATL</span><b class="' + pctClass(usd(md.atl_change_percentage)) + '">' + fmtPct(usd(md.atl_change_percentage)) + '</b></div>' +
        '<div class="card-row"><span>Circulating supply</span><b>' + fmtSupply(md.circulating_supply) + '</b></div>' +
        '<div class="card-row"><span>Total supply</span><b>' + fmtSupply(md.total_supply) + '</b></div>' +
        '<div class="card-row"><span>Max supply</span><b>' + fmtSupply(md.max_supply) + '</b></div>' +
      '</div>' +
      (desc ? '<p class="detail-desc">' + escapeHtml(desc.slice(0, 800)) + (desc.length > 800 ? '…' : '') + '</p>' : '') +
      '<p class="detail-links">' +
        (homepage ? '<a href="' + escapeHtml(homepage) + '" target="_blank" rel="noopener">Official website ↗</a>' : '') +
        (explorer ? '<a href="' + escapeHtml(explorer) + '" target="_blank" rel="noopener">Explorer ↗</a>' : '') +
        '<a href="https://www.coingecko.com/en/coins/' + escapeHtml(coin.id) + '" target="_blank" rel="noopener">View on CoinGecko ↗</a></p>';
    els.detailContent.querySelectorAll('[data-days]').forEach((btn) => {
      btn.addEventListener('click', () => {
        els.detailContent.querySelectorAll('[data-days]').forEach((b) =>
          b.classList.toggle('active', b === btn));
        loadChart(id, Number(btn.getAttribute('data-days')));
      });
    });
    loadChart(id, 7);
  } catch (err) {
    if (state.detail.id !== id) return;
    els.detailContent.innerHTML =
      '<p class="loading">Could not load details. ' + escapeHtml(err.message) + '</p>';
  }
}

async function loadChart(id, days) {
  state.detail.days = days;
  const seq = ++chartSeq;
  try {
    const json = await apiGet('/coins/' + encodeURIComponent(id) + '/market_chart', {
      vs_currency: 'usd', days: String(days)
    });
    // A newer range click (or a reopened modal) supersedes this load —
    // without the sequence check, whichever response arrived LAST won,
    // even if it belonged to a range the user had already left.
    if (state.detail.id !== id || seq !== chartSeq) return;
    const canvas = document.getElementById('detailChart');
    const range = document.getElementById('chartRange');
    if (!canvas || !json || !Array.isArray(json.prices)) return;
    drawChart(canvas, json.prices);
    const values = json.prices.map((p) => p[1]);
    if (range && values.length) {
      range.textContent = 'Low ' + fmtUSD(Math.min(...values)) +
        ' · High ' + fmtUSD(Math.max(...values)) + ' · ' +
        (days === 1 ? 'last 24 hours' : days + ' days') + ', points by CoinGecko';
    }
  } catch {
    /* chart is decorative — detail data above still stands */
  }
}

/* ---------------- Compare tool ---------------- */

function openCompareModal() {
  els.compareModal.hidden = false;
  document.body.style.overflow = 'hidden';
  state.compare.open = true;
}

function closeCompareModal() {
  els.compareModal.hidden = true;
  if (els.detailModal.hidden) document.body.style.overflow = '';
  state.compare.open = false;
}

/** Draw two normalised (% change) series overlaid on one canvas. */
function drawCompareChart(canvas, norm) {
  if (!canvas || !norm) return;
  const { ctx, w, h } = fitCanvas(canvas);
  if (!ctx) return;
  const all = [...norm.a, ...norm.b];
  const min = Math.min(0, ...all);
  const max = Math.max(0, ...all);
  const range = max - min || 1;
  const padX = 8;
  const padY = 12;
  const X = (i, n) => padX + (i / (n - 1)) * (w - padX * 2);
  const Y = (v) => padY + (1 - (v - min) / range) * (h - padY * 2);
  ctx.clearRect(0, 0, w, h);
  // gridlines + zero line
  ctx.lineWidth = 1;
  [min, 0, max].forEach((v) => {
    ctx.strokeStyle = v === 0 ? 'rgba(232,236,246,0.4)' : 'rgba(147,160,189,0.16)';
    ctx.beginPath();
    ctx.moveTo(padX, Y(v));
    ctx.lineTo(w - padX, Y(v));
    ctx.stroke();
  });
  const line = (series, color) => {
    ctx.beginPath();
    series.forEach((v, i) => {
      if (i === 0) ctx.moveTo(X(i, series.length), Y(v));
      else ctx.lineTo(X(i, series.length), Y(v));
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  };
  line(norm.a, '#9945ff');
  line(norm.b, '#14f195');
  ctx.fillStyle = '#93a0bd';
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText(fmtPct(max), padX + 2, Y(max) + 11);
  ctx.fillText(fmtPct(min), padX + 2, Y(min) - 3);
}

let compareSeq = 0; // invalidates a compare load superseded by a newer one

async function runCompare() {
  const idA = els.compareA.value;
  const idB = els.compareB.value;
  if (!idA || !idB) return;
  if (idA === idB) {
    showError('Pick two different tokens to compare.');
    return;
  }
  hideError();
  openCompareModal();
  const seq = ++compareSeq;
  els.compareContent.innerHTML = '<p class="loading">Loading comparison…</p>';
  try {
    const [coinA, coinB, chartA, chartB] = await Promise.all([
      apiGet('/coins/' + encodeURIComponent(idA), {
        localization: 'false', tickers: 'false', market_data: 'true',
        community_data: 'false', developer_data: 'false', sparkline: 'false'
      }),
      apiGet('/coins/' + encodeURIComponent(idB), {
        localization: 'false', tickers: 'false', market_data: 'true',
        community_data: 'false', developer_data: 'false', sparkline: 'false'
      }),
      apiGet('/coins/' + encodeURIComponent(idA) + '/market_chart', { vs_currency: 'usd', days: '30' }),
      apiGet('/coins/' + encodeURIComponent(idB) + '/market_chart', { vs_currency: 'usd', days: '30' })
    ]);
    // Closed meanwhile — or closed and REOPENED for a different pair,
    // in which case this older result must not overwrite the newer one.
    if (!state.compare.open || seq !== compareSeq) return;
    const usd = (coin, obj) => usdValue((coin.market_data || {})[obj]);
    const enriched = (id) => state.coins.find((c) => c.id === id);
    const head = (coin, cls) =>
      '<div class="compare-head ' + cls + '">' +
        (coin.image && coin.image.large ? '<img src="' + escapeHtml(coin.image.large) + '" alt="">' : '') +
        '<div><div class="token-name">' + escapeHtml(coin.name) + '</div>' +
        '<div class="token-symbol">' + escapeHtml(coin.symbol) +
          (coin.market_cap_rank ? ' · Rank #' + escapeHtml(coin.market_cap_rank) : '') + '</div></div>' +
        (enriched(coin.id) ? scorePill(enriched(coin.id)) : '') +
      '</div>';
    const row = (label, va, vb) =>
      '<tr><td>' + label + '</td><td class="num">' + va + '</td><td class="num">' + vb + '</td></tr>';
    const pct = (coin, key) => {
      // market_data percentage fields are currency maps ({usd: ...}) in
      // this response — ath_change_percentage included. Feeding the raw
      // map into fmtPct threw "n.toFixed is not a function" and killed
      // every comparison (v3.2 fix): extract the USD number first.
      const v = usdValue((coin.market_data || {})[key]);
      return '<span class="' + pctClass(v) + '">' + fmtPct(v) + '</span>';
    };
    els.compareContent.innerHTML =
      '<h2 class="compare-title">⚖ Head to head</h2>' +
      '<div class="compare-heads">' + head(coinA, 'side-a') + '<span class="vs big">vs</span>' + head(coinB, 'side-b') + '</div>' +
      '<canvas id="compareChart" width="720" height="240"></canvas>' +
      '<p class="chart-range">Normalised price change over 30 days (% from start = 0). ' +
        '<span class="legend-a">■ ' + escapeHtml((coinA.symbol || '').toUpperCase()) + '</span> ' +
        '<span class="legend-b">■ ' + escapeHtml((coinB.symbol || '').toUpperCase()) + '</span></p>' +
      '<table class="compare-table"><tbody>' +
        row('Price', fmtUSD(usd(coinA, 'current_price')), fmtUSD(usd(coinB, 'current_price'))) +
        row('Change 24h', pct(coinA, 'price_change_percentage_24h'), pct(coinB, 'price_change_percentage_24h')) +
        row('Change 7d', pct(coinA, 'price_change_percentage_7d'), pct(coinB, 'price_change_percentage_7d')) +
        row('Change 30d', pct(coinA, 'price_change_percentage_30d'), pct(coinB, 'price_change_percentage_30d')) +
        row('Market cap', fmtUSD(usd(coinA, 'market_cap'), true), fmtUSD(usd(coinB, 'market_cap'), true)) +
        row('Volume 24h', fmtUSD(usd(coinA, 'total_volume'), true), fmtUSD(usd(coinB, 'total_volume'), true)) +
        row('From ATH', pct(coinA, 'ath_change_percentage'), pct(coinB, 'ath_change_percentage')) +
      '</tbody></table>';
    const norm = normalizeSeries(
      chartA && chartA.prices, chartB && chartB.prices
    );
    drawCompareChart(document.getElementById('compareChart'), norm);
  } catch (err) {
    if (!state.compare.open || seq !== compareSeq) return;
    els.compareContent.innerHTML =
      '<p class="loading">Could not load the comparison. ' + escapeHtml(err.message) + '</p>';
  }
}

/* ---------------- CSV export ---------------- */

function exportCsv() {
  const view = currentView();
  if (!view.length) return;
  const blob = new Blob([coinsToCsv(view)], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'tailscope-' + state.dataset + '-' +
    new Date().toISOString().slice(0, 10) + '.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------------- Data loading ---------------- */

let prevVisitSnapshot;      // undefined until first read; then object|null
let snapshotAdvanced = false;

function showError(msg) {
  els.errorBanner.textContent = msg;
  els.errorBanner.hidden = false;
}

function hideError() { els.errorBanner.hidden = true; }

async function loadGlobal() {
  try {
    const json = await apiGet('/global');
    const d = json && json.data;
    if (!d) return;
    animateValue(els.statMcap, d.total_market_cap && d.total_market_cap.usd, (v) => fmtUSD(v, true));
    const chg = d.market_cap_change_percentage_24h_usd;
    animateValue(els.statMcapChange, chg, fmtPct);
    els.statMcapChange.className = 'stat-value ' + pctClass(chg);
    animateValue(els.statVolume, d.total_volume && d.total_volume.usd, (v) => fmtUSD(v, true));
    els.globalStats.hidden = false;
  } catch { /* decorative — ignore */ }
}

let marketsSeq = 0; // invalidates superseded markets loads (see loadMarkets)

async function loadMarkets(force = false) {
  // Overlapping loads are real: the 3-minute auto-refresh can fire while
  // a manual refresh or a dataset switch is still in flight. Without a
  // sequence check, whichever response arrived LAST won — so a slow
  // response for the OLD dataset could overwrite the new one.
  const seq = ++marketsSeq;
  state.loading = true;
  render();
  try {
    // ttl matches the auto-refresh cadence: with the API client's
    // default 5-minute TTL, a 3-minute auto-refresh would almost always
    // serve the cache and re-stamp "Last updated" with old data.
    // apiGetWithMeta reports staleness for THIS call — the shared
    // lastWasStale() flag is unreliable while /global and the pools
    // request run concurrently.
    const { data: coins, stale } = await apiGetWithMeta('/coins/markets', {
      vs_currency: 'usd',
      category: state.dataset,
      order: 'market_cap_desc',
      per_page: String(PER_PAGE),
      page: '1',
      sparkline: 'true',
      price_change_percentage: '24h,7d'
    }, { force, ttl: AUTO_REFRESH_MS });
    if (seq !== marketsSeq) return; // superseded by a newer load
    if (!Array.isArray(coins)) throw new Error('Unexpected response from CoinGecko API.');
    state.knownIds = new Set(coins.map((c) => c.id));
    // Market-cap-descending order: the first TOP_N_EXCLUDED are the majors.
    const majors = coins.slice(0, TOP_N_EXCLUDED);
    state.coins = coins.slice(TOP_N_EXCLUDED).map(enrichCoin);
    // Deltas are anchored to the snapshot left by the PREVIOUS visit for the
    // whole session; the stored snapshot advances once, on this visit's
    // first successful load, so the next visit compares against today.
    if (prevVisitSnapshot === undefined) prevVisitSnapshot = loadSnapshot();
    state.delta = snapshotDelta(prevVisitSnapshot, state.coins);
    if (!snapshotAdvanced) {
      saveSnapshot();
      snapshotAdvanced = true;
    }
    populateCompareSelects();
    if (majors.length) {
      els.excludedNote.textContent =
        'Excluded top ' + majors.length + ' majors: ' +
        majors.map((m) => (m.symbol || '').toUpperCase()).join(', ');
      els.excludedNote.hidden = false;
    } else {
      els.excludedNote.hidden = true;
    }
    els.lastUpdated.textContent = 'Last updated: ' + new Date().toLocaleString() +
      (stale ? ' (cached data — rate limited)' : '');
    hideError();
  } catch (err) {
    if (seq !== marketsSeq) return; // a newer load owns the UI now
    showError('Could not load token data. ' + err.message +
      ' Tip: add your own CoinGecko API key in config.js (see config.example.js).');
  } finally {
    if (seq === marketsSeq) {
      state.loading = false;
      render();
      renderIndex();
    }
  }
}

async function loadTrending() {
  try {
    renderTrending(await apiGet('/search/trending'));
  } catch { els.trendingSection.hidden = true; }
}

async function loadPools() {
  try {
    renderPools(await apiGet('/onchain/networks/solana/trending_pools', { page: '1' }));
  } catch { els.poolsSection.hidden = true; }
}

function refresh(force = false) {
  loadGlobal();
  loadMarkets(force).then(loadTrending); // trending matching needs knownIds first
  loadPools();
}

function resetAutoRefresh() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  if (els.autoRefreshChk.checked) {
    state.timer = setInterval(() => refresh(false), AUTO_REFRESH_MS);
  }
}

/* ---------------- Events ---------------- */

['searchInput', 'moverFilter', 'capFilter'].forEach((id) => {
  els[id].addEventListener('input', render);
  els[id].addEventListener('change', render);
});
els.watchlistChk.addEventListener('change', render);
els.datasetSelect.addEventListener('change', () => {
  state.dataset = els.datasetSelect.value;
  state.coins = [];
  prevVisitSnapshot = undefined;   // each dataset keeps its own delta baseline
  snapshotAdvanced = false;
  refresh(false);
});
els.refreshBtn.addEventListener('click', () => refresh(true));
els.autoRefreshChk.addEventListener('change', resetAutoRefresh);
els.viewTableBtn.addEventListener('click', () => setView('table'));
els.viewCardsBtn.addEventListener('click', () => setView('cards'));
els.viewHeatmapBtn.addEventListener('click', () => setView('heatmap'));
els.exportBtn.addEventListener('click', exportCsv);
els.compareBtn.addEventListener('click', runCompare);

document.querySelectorAll('.preset-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    state.preset = chip.getAttribute('data-preset') || 'none';
    document.querySelectorAll('.preset-chip').forEach((c) =>
      c.classList.toggle('active', c === chip));
    render();
  });
});

// Star toggles + detail opens (event delegation for both views + trending).
document.addEventListener('click', (ev) => {
  const star = ev.target.closest('[data-star]');
  if (star) {
    ev.stopPropagation();
    toggleWatch(star.getAttribute('data-star'));
    return;
  }
  const opener = ev.target.closest('[data-open]');
  if (opener) openDetail(opener.getAttribute('data-open'));
});

document.querySelectorAll('#radarTable th.sortable').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.getAttribute('data-sort');
    if (state.sortKey === key) state.sortDir = -state.sortDir;
    else {
      state.sortKey = key;
      state.sortDir = key === 'name' ? 1 : -1;
    }
    document.querySelectorAll('#radarTable th.sortable').forEach((h) =>
      h.classList.remove('sorted-asc', 'sorted-desc'));
    th.classList.add(state.sortDir === -1 ? 'sorted-desc' : 'sorted-asc');
    render();
  });
});

els.detailClose.addEventListener('click', closeModal);
els.detailModal.addEventListener('click', (ev) => {
  if (ev.target === els.detailModal) closeModal();
});
els.compareClose.addEventListener('click', closeCompareModal);
els.compareModal.addEventListener('click', (ev) => {
  if (ev.target === els.compareModal) closeCompareModal();
});
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  if (!els.detailModal.hidden) closeModal();
  if (!els.compareModal.hidden) closeCompareModal();
});

/* ---------------- Go ---------------- */

refresh(false);
resetAutoRefresh();
