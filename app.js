/**
 * TailScope — browser app entry point.
 *
 * Wires the pure logic in `js/lib.js` and the API client in `js/api.js`
 * to the DOM: the radar table/cards, the Long Tail Index strip, the
 * trending strip, the Solana DEX pools section, the token detail modal,
 * and the localStorage-backed watchlist.
 *
 * Data sources (CoinGecko API — see README "How CoinGecko API is used"):
 *   GET /coins/markets            radar set (category = Solana ecosystem / meme)
 *   GET /global                   header market stats
 *   GET /search/trending          trending strip
 *   GET /coins/{id}               detail modal
 *   GET /coins/{id}/market_chart  detail price chart (7d / 30d)
 *   GET /onchain/networks/solana/trending_pools   DEX pools section
 */

import { apiGet, lastWasStale } from './api.js';
import {
  computeLongTailIndex, enrichCoin, escapeHtml, filterCoins,
  fmtPct, fmtUSD, pctClass, sortCoins
} from './lib.js';

const TOP_N_EXCLUDED = 20;      // majors removed from the radar list
const PER_PAGE = 250;           // one page covers the ecosystem list
const AUTO_REFRESH_MS = 180000; // 3 minutes
const WATCHLIST_KEY = 'tailscope:watchlist';

/* ---------------- State ---------------- */

const state = {
  coins: [],            // enriched radar coins (long tail only)
  knownIds: new Set(),  // every id in the raw category response (incl. majors)
  sortKey: 'score',
  sortDir: -1,
  view: 'table',
  dataset: 'solana-ecosystem',
  watchlist: loadWatchlist(),
  loading: true,
  timer: null,
  detail: { id: null, days: 7 }
};

/* ---------------- DOM ---------------- */

const els = {};
[
  'searchInput', 'datasetSelect', 'moverFilter', 'capFilter', 'watchlistChk',
  'refreshBtn', 'autoRefreshChk', 'viewTableBtn', 'viewCardsBtn', 'statusText',
  'lastUpdated', 'excludedNote', 'errorBanner', 'radarBody', 'cardsGrid',
  'tableView', 'cardsView', 'tableEmpty', 'cardsEmpty', 'globalStats',
  'statMcap', 'statMcapChange', 'statVolume', 'indexStrip', 'idxCount',
  'idxMedian7d', 'idxGreen', 'idxMcap', 'idxVolume', 'trendingSection',
  'trendingStrip', 'trendingNote', 'poolsSection', 'poolsGrid',
  'detailModal', 'detailContent', 'detailClose'
].forEach((id) => { els[id] = document.getElementById(id); });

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

/** Draw a small sparkline into a canvas. */
function drawSparkline(canvas, prices, positive) {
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
  ctx.beginPath();
  prices.forEach((p, i) => {
    const x = pad + (i / (prices.length - 1)) * (w - pad * 2);
    const y = pad + (1 - (p - min) / range) * (h - pad * 2);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = positive ? '#2ebd85' : '#f6465d';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.lineTo(w - pad, h);
  ctx.lineTo(pad, h);
  ctx.closePath();
  ctx.fillStyle = positive ? 'rgba(46,189,133,0.12)' : 'rgba(246,70,93,0.12)';
  ctx.fill();
}

/** Draw the larger detail-modal price chart. */
function drawChart(canvas, prices) {
  if (!canvas || !prices || prices.length < 2) return;
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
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

function render() {
  if (state.loading && state.coins.length === 0) {
    els.radarBody.innerHTML = skeletonRows();
    els.cardsGrid.innerHTML = skeletonCards();
    return;
  }
  const filtered = sortCoins(
    filterCoins(state.coins, currentFilters()), state.sortKey, state.sortDir
  );

  els.tableEmpty.hidden = filtered.length > 0;
  els.cardsEmpty.hidden = filtered.length > 0;

  els.radarBody.innerHTML = filtered.map((c) =>
    '<tr data-open="' + escapeHtml(c.id) + '" title="Click for details">' +
      '<td>' + starBtn(c) + '</td>' +
      '<td class="score-cell"><span class="score-value">' + c.score + '</span>' +
        '<div class="score-bar"><div style="width:' + c.score + '%"></div></div></td>' +
      '<td><div class="token-cell">' +
        (c.image ? '<img src="' + escapeHtml(c.image) + '" alt="" loading="lazy">' : '') +
        '<div><div class="token-name">' + escapeHtml(c.name) + '</div>' +
        '<div class="token-symbol">' + escapeHtml(c.symbol) + '</div></div></div></td>' +
      '<td class="num">' + fmtUSD(c.current_price) + '</td>' +
      '<td class="num ' + pctClass(c.change24) + '">' + fmtPct(c.change24) + '</td>' +
      '<td class="num ' + pctClass(c.change7d) + '">' + fmtPct(c.change7d) + '</td>' +
      '<td class="num">' + fmtUSD(c.total_volume, true) + '</td>' +
      '<td class="num">' + fmtUSD(c.market_cap, true) + '</td>' +
      '<td class="num">' + (c.volRatio ? c.volRatio.toFixed(3) : '—') + '</td>' +
      '<td>' + sparkCanvas(c, 110, 30) + '</td>' +
    '</tr>'
  ).join('');

  els.cardsGrid.innerHTML = filtered.map((c) =>
    '<article class="card" data-open="' + escapeHtml(c.id) + '" title="Click for details">' +
      '<div class="card-head">' +
        (c.image ? '<img src="' + escapeHtml(c.image) + '" alt="" loading="lazy">' : '') +
        '<div><div class="token-name">' + escapeHtml(c.name) + '</div>' +
        '<div class="token-symbol">' + escapeHtml(c.symbol) + '</div></div>' +
        '<span class="card-actions">' + starBtn(c) +
        '<span class="score-badge" title="Under-the-Radar Score">' + c.score + '</span></span></div>' +
      '<div class="card-price">' + fmtUSD(c.current_price) + '</div>' +
      sparkCanvas(c, 260, 56) +
      '<div class="card-row"><span>24h</span><b class="' + pctClass(c.change24) + '">' + fmtPct(c.change24) + '</b></div>' +
      '<div class="card-row"><span>7d</span><b class="' + pctClass(c.change7d) + '">' + fmtPct(c.change7d) + '</b></div>' +
      '<div class="card-row"><span>Volume 24h</span><b>' + fmtUSD(c.total_volume, true) + '</b></div>' +
      '<div class="card-row"><span>Market cap</span><b>' + fmtUSD(c.market_cap, true) + '</b></div>' +
      '<div class="card-row"><span>Vol / MCap</span><b>' + (c.volRatio ? c.volRatio.toFixed(3) : '—') + '</b></div>' +
    '</article>'
  ).join('');

  document.querySelectorAll('canvas[data-spark]').forEach((cv) => {
    const coin = state.coins[Number(cv.getAttribute('data-spark'))];
    if (coin && coin.sparkline_in_7d) {
      drawSparkline(cv, coin.sparkline_in_7d.price, (coin.change7d || 0) >= 0);
    }
  });

  els.statusText.textContent =
    'Showing ' + filtered.length + ' of ' + state.coins.length + ' long-tail tokens';
}

function setView(view) {
  state.view = view;
  els.tableView.hidden = view !== 'table';
  els.cardsView.hidden = view !== 'cards';
  els.viewTableBtn.classList.toggle('active', view === 'table');
  els.viewCardsBtn.classList.toggle('active', view === 'cards');
  render();
}

/* ---------------- Rendering: Long Tail Index ---------------- */

function renderIndex() {
  const idx = computeLongTailIndex(state.coins);
  if (!idx.count) { els.indexStrip.hidden = true; return; }
  els.idxCount.textContent = String(idx.count);
  els.idxMedian7d.textContent = fmtPct(idx.medianChange7d);
  els.idxMedian7d.className = 'stat-value ' + pctClass(idx.medianChange7d);
  els.idxGreen.textContent = idx.pctGreen7d == null ? '—' : idx.pctGreen7d.toFixed(0) + '%';
  els.idxMcap.textContent = fmtUSD(idx.totalMarketCap, true);
  els.idxVolume.textContent = fmtUSD(idx.totalVolume, true);
  els.indexStrip.hidden = false;
}

/* ---------------- Rendering: trending ---------------- */

function renderTrending(json) {
  const items = (json && Array.isArray(json.coins)) ? json.coins : [];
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
      '<span class="score-badge pool-badge">' + fmtPct(chg) + '</span></div>' +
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
  document.body.style.overflow = '';
  state.detail.id = null;
}

function stripTags(html) {
  const div = document.createElement('div');
  div.innerHTML = html || '';
  return (div.textContent || '').trim();
}

async function openDetail(id) {
  state.detail.id = id;
  state.detail.days = 7;
  openModal();
  els.detailContent.innerHTML = '<p class="loading">Loading token details…</p>';
  try {
    const coin = await apiGet('/coins/' + encodeURIComponent(id), {
      localization: 'false', tickers: 'false', market_data: 'true',
      community_data: 'false', developer_data: 'false', sparkline: 'false'
    });
    if (state.detail.id !== id) return; // modal moved on / closed
    const md = coin.market_data || {};
    const usd = (obj) => (obj && typeof obj.usd === 'number' ? obj.usd : null);
    const desc = stripTags(coin.description && coin.description.en);
    const homepage = coin.links && Array.isArray(coin.links.homepage)
      ? coin.links.homepage.find((u) => u) : null;
    els.detailContent.innerHTML =
      '<div class="detail-head">' +
        (coin.image && coin.image.large
          ? '<img src="' + escapeHtml(coin.image.large) + '" alt="">' : '') +
        '<div><h2 id="detailName">' + escapeHtml(coin.name) + '</h2>' +
        '<div class="token-symbol">' + escapeHtml(coin.symbol) +
          (coin.market_cap_rank ? ' · Rank #' + coin.market_cap_rank : '') + '</div></div>' +
        '<span class="detail-price">' + fmtUSD(usd(md.current_price)) + '</span>' +
      '</div>' +
      '<div class="detail-changes">' +
        '<span>24h <b class="' + pctClass(md.price_change_percentage_24h) + '">' + fmtPct(md.price_change_percentage_24h) + '</b></span>' +
        '<span>7d <b class="' + pctClass(md.price_change_percentage_7d) + '">' + fmtPct(md.price_change_percentage_7d) + '</b></span>' +
        '<span>30d <b class="' + pctClass(md.price_change_percentage_30d) + '">' + fmtPct(md.price_change_percentage_30d) + '</b></span>' +
      '</div>' +
      '<div class="chart-head"><h3>Price chart</h3>' +
        '<div class="view-toggle" role="group" aria-label="Chart range">' +
          '<button type="button" class="toggle-btn active" data-days="7">7d</button>' +
          '<button type="button" class="toggle-btn" data-days="30">30d</button>' +
        '</div></div>' +
      '<canvas id="detailChart" width="720" height="240"></canvas>' +
      '<p class="chart-range" id="chartRange"></p>' +
      '<div class="detail-grid">' +
        '<div class="card-row"><span>Market cap</span><b>' + fmtUSD(usd(md.market_cap), true) + '</b></div>' +
        '<div class="card-row"><span>Volume 24h</span><b>' + fmtUSD(usd(md.total_volume), true) + '</b></div>' +
        '<div class="card-row"><span>All-time high</span><b>' + fmtUSD(usd(md.ath)) + '</b></div>' +
        '<div class="card-row"><span>From ATH</span><b class="' + pctClass(usd(md.ath_change_percentage)) + '">' + fmtPct(usd(md.ath_change_percentage)) + '</b></div>' +
        '<div class="card-row"><span>Circulating supply</span><b>' + (md.circulating_supply ? md.circulating_supply.toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—') + '</b></div>' +
        '<div class="card-row"><span>Total supply</span><b>' + (md.total_supply ? md.total_supply.toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—') + '</b></div>' +
      '</div>' +
      (desc ? '<p class="detail-desc">' + escapeHtml(desc.slice(0, 500)) + (desc.length > 500 ? '…' : '') + '</p>' : '') +
      (homepage ? '<p><a href="' + escapeHtml(homepage) + '" target="_blank" rel="noopener">Official website ↗</a>' +
        ' · <a href="https://www.coingecko.com/en/coins/' + escapeHtml(coin.id) + '" target="_blank" rel="noopener">View on CoinGecko ↗</a></p>' : '');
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
  try {
    const json = await apiGet('/coins/' + encodeURIComponent(id) + '/market_chart', {
      vs_currency: 'usd', days: String(days)
    });
    if (state.detail.id !== id) return;
    const canvas = document.getElementById('detailChart');
    const range = document.getElementById('chartRange');
    if (!canvas || !json || !Array.isArray(json.prices)) return;
    drawChart(canvas, json.prices);
    const values = json.prices.map((p) => p[1]);
    if (range && values.length) {
      range.textContent = 'Low ' + fmtUSD(Math.min(...values)) +
        ' · High ' + fmtUSD(Math.max(...values)) + ' · ' + days + ' days, hourly/daily points by CoinGecko';
    }
  } catch {
    /* chart is decorative — detail data above still stands */
  }
}

/* ---------------- Data loading ---------------- */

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
    els.statMcap.textContent = fmtUSD(d.total_market_cap && d.total_market_cap.usd, true);
    const chg = d.market_cap_change_percentage_24h_usd;
    els.statMcapChange.textContent = fmtPct(chg);
    els.statMcapChange.className = 'stat-value ' + pctClass(chg);
    els.statVolume.textContent = fmtUSD(d.total_volume && d.total_volume.usd, true);
    els.globalStats.hidden = false;
  } catch { /* decorative — ignore */ }
}

async function loadMarkets(force = false) {
  state.loading = true;
  render();
  try {
    const coins = await apiGet('/coins/markets', {
      vs_currency: 'usd',
      category: state.dataset,
      order: 'market_cap_desc',
      per_page: String(PER_PAGE),
      page: '1',
      sparkline: 'true',
      price_change_percentage: '24h,7d'
    }, { force });
    if (!Array.isArray(coins)) throw new Error('Unexpected response from CoinGecko API.');
    state.knownIds = new Set(coins.map((c) => c.id));
    // Market-cap-descending order: the first TOP_N_EXCLUDED are the majors.
    const majors = coins.slice(0, TOP_N_EXCLUDED);
    state.coins = coins.slice(TOP_N_EXCLUDED).map(enrichCoin);
    if (majors.length) {
      els.excludedNote.textContent =
        'Excluded top ' + majors.length + ' majors: ' +
        majors.map((m) => (m.symbol || '').toUpperCase()).join(', ');
      els.excludedNote.hidden = false;
    }
    els.lastUpdated.textContent = 'Last updated: ' + new Date().toLocaleString() +
      (lastWasStale() ? ' (cached data — rate limited)' : '');
    hideError();
  } catch (err) {
    showError('Could not load token data. ' + err.message +
      ' Tip: add your own CoinGecko API key in config.js (see config.example.js).');
  } finally {
    state.loading = false;
    render();
    renderIndex();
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
  refresh(false);
});
els.refreshBtn.addEventListener('click', () => refresh(true));
els.autoRefreshChk.addEventListener('change', resetAutoRefresh);
els.viewTableBtn.addEventListener('click', () => setView('table'));
els.viewCardsBtn.addEventListener('click', () => setView('cards'));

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
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !els.detailModal.hidden) closeModal();
});

/* ---------------- Go ---------------- */

refresh(false);
resetAutoRefresh();
