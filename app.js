/*
 * TailScope — Solana long-tail token radar
 * ----------------------------------------
 * Data source: CoinGecko API (see README.md, "How CoinGecko API is used").
 *
 * API key handling:
 *   - If a local config.js exists (gitignored) it may set
 *       window.TAILSCOPE_CONFIG = { apiKey: '...', plan: 'demo' | 'pro' }
 *   - 'demo' keys are sent as the `x-cg-demo-api-key` header to the public
 *     base URL; 'pro' (Analyst/Pro) keys use the pro base URL and the
 *     `x-cg-pro-api-key` header.
 *   - With no key at all, the app falls back to the public base URL with no
 *     header, so it still runs (rate-limited).
 *   NEVER hardcode a real API key in this file.
 */
(function () {
  'use strict';

  var PUBLIC_BASE = 'https://api.coingecko.com/api/v3';
  var PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
  var TOP_N_EXCLUDED = 20;        // majors removed from the radar list
  var PER_PAGE = 250;             // one page is enough for the ecosystem list
  var AUTO_REFRESH_MS = 180000;   // 3 minutes

  /* ---------------- API configuration ---------------- */

  function apiConfig() {
    var cfg = (typeof window !== 'undefined' && window.TAILSCOPE_CONFIG) || {};
    var key = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
    if (key && cfg.plan === 'pro') {
      return { base: PRO_BASE, headers: { 'x-cg-pro-api-key': key } };
    }
    if (key) {
      return { base: PUBLIC_BASE, headers: { 'x-cg-demo-api-key': key } };
    }
    return { base: PUBLIC_BASE, headers: {} };
  }

  function apiGet(path, params) {
    var conf = apiConfig();
    var qs = new URLSearchParams(params || {}).toString();
    var url = conf.base + path + (qs ? '?' + qs : '');
    return fetch(url, { headers: conf.headers }).then(function (res) {
      if (res.status === 429) {
        throw new Error('CoinGecko rate limit reached (HTTP 429). Wait a minute and refresh, or add your own API key in config.js.');
      }
      if (!res.ok) {
        throw new Error('CoinGecko API error: HTTP ' + res.status);
      }
      return res.json();
    });
  }

  /* ---------------- Under-the-Radar Score ----------------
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
   */

  function clamp01(x) {
    if (isNaN(x)) return 0;
    return Math.min(1, Math.max(0, x));
  }

  function computeScore(coin) {
    var change7d = coin.price_change_percentage_7d_in_currency;
    if (typeof change7d !== 'number') change7d = 0;
    var momentum = clamp01((change7d - (-50)) / (100 - (-50)));

    var mcap = coin.market_cap || 0;
    var vol = coin.total_volume || 0;
    var ratio = mcap > 0 ? vol / mcap : 0;
    var intensity = clamp01((Math.log10(Math.max(ratio, 0.0001)) - (-3)) / (0.5 - (-3)));

    var smallCap = 0;
    if (mcap > 0) {
      smallCap = 1 - clamp01((Math.log10(mcap) - 5) / (10 - 5));
    }

    var score = Math.round(100 * (0.40 * momentum + 0.35 * intensity + 0.25 * smallCap));
    return {
      score: score,
      momentum: momentum,
      intensity: intensity,
      smallCap: smallCap,
      volRatio: ratio,
      change24: coin.price_change_percentage_24h_in_currency,
      change7d: change7d
    };
  }

  /* ---------------- Formatting helpers ---------------- */

  function fmtUSD(n, compact) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    if (compact) {
      return '$' + new Intl.NumberFormat('en-US', {
        notation: 'compact', maximumFractionDigits: 2
      }).format(n);
    }
    var digits = n >= 1 ? 2 : n >= 0.01 ? 4 : 8;
    return '$' + n.toLocaleString('en-US', {
      minimumFractionDigits: digits, maximumFractionDigits: digits
    });
  }

  function fmtPct(n) {
    if (n === null || n === undefined || isNaN(n)) return '—';
    var sign = n > 0 ? '+' : '';
    return sign + n.toFixed(2) + '%';
  }

  function pctClass(n) {
    if (n === null || n === undefined || isNaN(n)) return '';
    return n >= 0 ? 'up' : 'down';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ---------------- Sparkline drawing ---------------- */

  function drawSparkline(canvas, prices, positive) {
    if (!canvas || !prices || prices.length < 2) return;
    var w = canvas.width;
    var h = canvas.height;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var min = Math.min.apply(null, prices);
    var max = Math.max.apply(null, prices);
    var range = max - min || 1;
    var pad = 2;
    ctx.clearRect(0, 0, w, h);
    ctx.beginPath();
    prices.forEach(function (p, i) {
      var x = pad + (i / (prices.length - 1)) * (w - pad * 2);
      var y = pad + (1 - (p - min) / range) * (h - pad * 2);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = positive ? '#2ebd85' : '#f6465d';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // soft fill under the line
    ctx.lineTo(w - pad, h);
    ctx.lineTo(pad, h);
    ctx.closePath();
    ctx.fillStyle = positive ? 'rgba(46,189,133,0.12)' : 'rgba(246,70,93,0.12)';
    ctx.fill();
  }

  /* ---------------- State & DOM ---------------- */

  var state = {
    coins: [],        // enriched coin objects (long tail only)
    sortKey: 'score',
    sortDir: -1,      // -1 = descending
    view: 'table',
    timer: null
  };

  var els = {};
  ['searchInput', 'moverFilter', 'capFilter', 'refreshBtn', 'autoRefreshChk',
   'viewTableBtn', 'viewCardsBtn', 'statusText', 'lastUpdated', 'excludedNote',
   'errorBanner', 'loadingIndicator', 'radarBody', 'cardsGrid', 'tableView',
   'cardsView', 'tableEmpty', 'cardsEmpty', 'globalStats', 'statMcap',
   'statMcapChange', 'statVolume'].forEach(function (id) {
    els[id] = document.getElementById(id);
  });

  function enrich(coin) {
    var s = computeScore(coin);
    coin._score = s.score;
    coin._volRatio = s.volRatio;
    coin._change24 = s.change24;
    coin._change7d = s.change7d;
    return coin;
  }

  function sortValue(coin, key) {
    switch (key) {
      case 'score': return coin._score;
      case 'name': return (coin.name || '').toLowerCase();
      case 'change24': return coin._change24 == null ? -Infinity : coin._change24;
      case 'change7d': return coin._change7d == null ? -Infinity : coin._change7d;
      case 'volRatio': return coin._volRatio;
      default: return coin[key] == null ? -Infinity : coin[key];
    }
  }

  function currentFilters() {
    return {
      query: els.searchInput.value.trim().toLowerCase(),
      mover: els.moverFilter.value,
      cap: els.capFilter.value
    };
  }

  function applyFilters(coins, f) {
    return coins.filter(function (c) {
      if (f.query) {
        var hay = (c.name + ' ' + c.symbol).toLowerCase();
        if (hay.indexOf(f.query) === -1) return false;
      }
      if (f.mover === 'gainers24' && !(c._change24 > 0)) return false;
      if (f.mover === 'losers24' && !(c._change24 < 0)) return false;
      if (f.mover === 'gainers7d' && !(c._change7d > 0)) return false;
      if (f.mover === 'losers7d' && !(c._change7d < 0)) return false;
      if (f.cap !== 'all') {
        var m = c.market_cap || 0;
        if (f.cap === 'micro' && !(m < 1e7)) return false;
        if (f.cap === 'small' && !(m >= 1e7 && m < 1e8)) return false;
        if (f.cap === 'mid' && !(m >= 1e8 && m < 1e9)) return false;
        if (f.cap === 'large' && !(m >= 1e9)) return false;
      }
      return true;
    });
  }

  function sortedCoins(coins) {
    var key = state.sortKey;
    var dir = state.sortDir;
    return coins.slice().sort(function (a, b) {
      var va = sortValue(a, key);
      var vb = sortValue(b, key);
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
      return 0;
    });
  }

  /* ---------------- Rendering ---------------- */

  function sparkCanvas(coin, w, h, cls) {
    var idx = state.coins.indexOf(coin);
    return '<canvas class="spark ' + cls + '" width="' + w + '" height="' + h +
      '" data-spark="' + idx + '"></canvas>';
  }

  function render() {
    var filtered = sortedCoins(applyFilters(state.coins, currentFilters()));

    els.tableEmpty.hidden = filtered.length > 0;
    els.cardsEmpty.hidden = filtered.length > 0;

    // Table rows
    els.radarBody.innerHTML = filtered.map(function (c) {
      return '<tr>' +
        '<td class="score-cell"><span class="score-value">' + c._score + '</span>' +
          '<div class="score-bar"><div style="width:' + c._score + '%"></div></div></td>' +
        '<td><div class="token-cell">' +
          (c.image ? '<img src="' + escapeHtml(c.image) + '" alt="" loading="lazy">' : '') +
          '<div><div class="token-name">' + escapeHtml(c.name) + '</div>' +
          '<div class="token-symbol">' + escapeHtml(c.symbol) + '</div></div></div></td>' +
        '<td class="num">' + fmtUSD(c.current_price) + '</td>' +
        '<td class="num ' + pctClass(c._change24) + '">' + fmtPct(c._change24) + '</td>' +
        '<td class="num ' + pctClass(c._change7d) + '">' + fmtPct(c._change7d) + '</td>' +
        '<td class="num">' + fmtUSD(c.total_volume, true) + '</td>' +
        '<td class="num">' + fmtUSD(c.market_cap, true) + '</td>' +
        '<td class="num">' + (c._volRatio ? c._volRatio.toFixed(3) : '—') + '</td>' +
        '<td>' + sparkCanvas(c, 110, 30, '') + '</td>' +
      '</tr>';
    }).join('');

    // Cards
    els.cardsGrid.innerHTML = filtered.map(function (c) {
      return '<article class="card">' +
        '<div class="card-head">' +
          (c.image ? '<img src="' + escapeHtml(c.image) + '" alt="" loading="lazy">' : '') +
          '<div><div class="token-name">' + escapeHtml(c.name) + '</div>' +
          '<div class="token-symbol">' + escapeHtml(c.symbol) + '</div></div>' +
          '<span class="score-badge" title="Under-the-Radar Score">' + c._score + '</span></div>' +
        '<div class="card-price">' + fmtUSD(c.current_price) + '</div>' +
        sparkCanvas(c, 260, 56, '') +
        '<div class="card-row"><span>24h</span><b class="' + pctClass(c._change24) + '">' + fmtPct(c._change24) + '</b></div>' +
        '<div class="card-row"><span>7d</span><b class="' + pctClass(c._change7d) + '">' + fmtPct(c._change7d) + '</b></div>' +
        '<div class="card-row"><span>Volume 24h</span><b>' + fmtUSD(c.total_volume, true) + '</b></div>' +
        '<div class="card-row"><span>Market cap</span><b>' + fmtUSD(c.market_cap, true) + '</b></div>' +
        '<div class="card-row"><span>Vol / MCap</span><b>' + (c._volRatio ? c._volRatio.toFixed(3) : '—') + '</b></div>' +
      '</article>';
    }).join('');

    // Draw all sparklines now that the canvases exist in the DOM.
    var canvases = document.querySelectorAll('canvas[data-spark]');
    Array.prototype.forEach.call(canvases, function (cv) {
      var coin = state.coins[Number(cv.getAttribute('data-spark'))];
      if (coin && coin.sparkline_in_7d) {
        drawSparkline(cv, coin.sparkline_in_7d.price, (coin._change7d || 0) >= 0);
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
    render(); // re-render so canvases in the newly visible view get drawn
  }

  /* ---------------- Data loading ---------------- */

  function showError(msg) {
    els.errorBanner.textContent = msg;
    els.errorBanner.hidden = false;
  }

  function hideError() {
    els.errorBanner.hidden = true;
  }

  function loadGlobal() {
    return apiGet('/global').then(function (json) {
      var d = json && json.data;
      if (!d) return;
      els.statMcap.textContent = fmtUSD(d.total_market_cap && d.total_market_cap.usd, true);
      var chg = d.market_cap_change_percentage_24h_usd;
      els.statMcapChange.textContent = fmtPct(chg);
      els.statMcapChange.className = 'stat-value ' + pctClass(chg);
      els.statVolume.textContent = fmtUSD(d.total_volume && d.total_volume.usd, true);
      els.globalStats.hidden = false;
    }).catch(function () {
      // Global stats are decorative; ignore failures silently.
    });
  }

  function loadMarkets() {
    els.loadingIndicator.hidden = false;
    return apiGet('/coins/markets', {
      vs_currency: 'usd',
      category: 'solana-ecosystem',
      order: 'market_cap_desc',
      per_page: String(PER_PAGE),
      page: '1',
      sparkline: 'true',
      price_change_percentage: '24h,7d'
    }).then(function (coins) {
      if (!Array.isArray(coins)) throw new Error('Unexpected response from CoinGecko API.');
      // The API returns market-cap-descending order: the first TOP_N_EXCLUDED
      // entries are the majors the radar deliberately leaves out.
      var majors = coins.slice(0, TOP_N_EXCLUDED);
      var tail = coins.slice(TOP_N_EXCLUDED);
      state.coins = tail.map(enrich);
      if (majors.length) {
        els.excludedNote.textContent =
          'Excluded top ' + majors.length + ' majors: ' +
          majors.map(function (m) { return (m.symbol || '').toUpperCase(); }).join(', ');
        els.excludedNote.hidden = false;
      }
      els.lastUpdated.textContent =
        'Last updated: ' + new Date().toLocaleString();
      hideError();
      render();
    }).catch(function (err) {
      showError('Could not load token data. ' + err.message);
    }).then(function () {
      els.loadingIndicator.hidden = true;
    });
  }

  function refresh() {
    loadGlobal();
    loadMarkets();
  }

  function resetAutoRefresh() {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    if (els.autoRefreshChk.checked) {
      state.timer = setInterval(refresh, AUTO_REFRESH_MS);
    }
  }

  /* ---------------- Events ---------------- */

  ['searchInput', 'moverFilter', 'capFilter'].forEach(function (id) {
    els[id].addEventListener('input', render);
    els[id].addEventListener('change', render);
  });

  els.refreshBtn.addEventListener('click', refresh);
  els.autoRefreshChk.addEventListener('change', resetAutoRefresh);
  els.viewTableBtn.addEventListener('click', function () { setView('table'); });
  els.viewCardsBtn.addEventListener('click', function () { setView('cards'); });

  document.querySelectorAll('#radarTable th.sortable').forEach(function (th) {
    th.addEventListener('click', function () {
      var key = th.getAttribute('data-sort');
      if (state.sortKey === key) {
        state.sortDir = -state.sortDir;
      } else {
        state.sortKey = key;
        state.sortDir = key === 'name' ? 1 : -1;
      }
      document.querySelectorAll('#radarTable th.sortable').forEach(function (h) {
        h.classList.remove('sorted-asc', 'sorted-desc');
      });
      th.classList.add(state.sortDir === -1 ? 'sorted-desc' : 'sorted-asc');
      render();
    });
  });

  /* ---------------- Go ---------------- */

  refresh();
  resetAutoRefresh();
})();
