/**
 * Real-payload regression suite (v3.3).
 *
 * Every fixture in tests/fixtures/ is a verbatim response captured from
 * the public CoinGecko API (keyless) on 2026-12-08 — NOT a hand-written
 * mock. The v3.2 compare crash escaped two audits because fixtures used
 * idealised shapes while the real /coins/{id} payload carries currency
 * maps and nulls; this suite exists so the pure layer is exercised
 * against the shapes the API actually returns:
 *
 *   markets-solana-ecosystem.json  /coins/markets (250 coins, sparkline)
 *   markets-solana-meme-coins.json /coins/markets (250 coins, sparkline)
 *   global.json                    /global
 *   trending.json                  /search/trending
 *   pools.json                     /onchain/networks/solana/trending_pools
 *   coin-<id>.json                 /coins/{id} × 10 diverse coins
 *   chart-bonk-<n>d.json           /coins/bonk/market_chart days=1/7/30/90
 *
 * Run with:  node --test
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import {
  applyPreset, buildSnapshot, capBand, coinsToCsv, computeLongTailIndex,
  computeScore, enrichCoin, filterCoins, fmtPct, fmtUSD, heatIntensity,
  heatStyle, heatmapCells, normalizeSeries, pctClass, rangePosition,
  safeHttpUrl, scoreTier, snapshotDelta, sortCoins, usdValue
} from '../lib.js';

const load = (name) => JSON.parse(readFileSync(
  new URL('./fixtures/' + name, import.meta.url), 'utf8'));

const eco = load('markets-solana-ecosystem.json');
const meme = load('markets-solana-meme-coins.json');
const ALL = [...eco, ...meme];
const DETAIL_IDS = ['solana', 'bonk', 'ginnan-the-cat', 'drift-staked-sol',
  'nyc-token', 'dogwifcoin', 'official-trump', 'cortex-2', 'timmy', 'raydium'];
const DETAILS = DETAIL_IDS.map((id) => load('coin-' + id + '.json'));
const BAD_OUT = /(^|[^a-zA-Z])NaN([^a-zA-Z]|$)|Infinity|\[object Object\]|undefined/;

describe('real markets payloads — score & format layer', () => {
  test('all 500 real coins score finitely and in range', () => {
    assert.equal(ALL.length, 500);
    for (const c of ALL) {
      const s = computeScore(c);
      assert.ok(Number.isFinite(s.score) && s.score >= 0 && s.score <= 100,
        c.id + ' score ' + s.score);
      for (const k of ['momentum', 'intensity', 'smallCap', 'volRatio']) {
        assert.ok(typeof s[k] === 'number' && !Number.isNaN(s[k]),
          c.id + ' ' + k + ' = ' + s[k]);
      }
    }
  });

  test('no real coin renders a bad token in any formatted field', () => {
    for (const raw of ALL) {
      const c = enrichCoin(raw);
      for (const out of [
        fmtUSD(c.current_price), fmtUSD(c.market_cap, true),
        fmtUSD(c.total_volume, true), fmtPct(c.change24), fmtPct(c.change7d)
      ]) {
        assert.ok(!BAD_OUT.test(out), c.id + ' -> ' + out);
      }
      scoreTier(c.score); capBand(c.market_cap);
      heatStyle(c.change7d); heatIntensity(c.change7d);
      pctClass(c.change24); pctClass(c.change7d);
    }
  });

  test('a non-zero real price never renders as $0.00000000 (v3.3)', () => {
    // Real coins captured live with prices below 5e-9 USD — the old
    // fixed 8-decimal fmtUSD rounded every one of them to zero.
    const tiny = ALL.filter((c) => typeof c.current_price === 'number' &&
      c.current_price > 0 && c.current_price < 5e-9);
    assert.ok(tiny.length >= 5, 'fixture should contain sub-5e-9 prices, got ' + tiny.length);
    for (const c of tiny) {
      assert.notEqual(fmtUSD(c.current_price), '$0.00000000',
        c.id + ' price ' + c.current_price + ' rendered as zero');
    }
    // The smallest captured price overall (copper, 3.124e-12):
    assert.equal(fmtUSD(3.124e-12), '$0.000000000003124');
    // A micro price keeps its significant digits:
    assert.equal(fmtUSD(2.5245e-8), '$0.00000002525');
    // Existing behaviour above the sub-cent range is unchanged:
    assert.equal(fmtUSD(0.00001234), '$0.00001234');
    assert.equal(fmtUSD(0.5), '$0.5000');
    assert.equal(fmtUSD(0), '$0.00000000');
  });

  test('CSV export keeps sub-5e-9 real prices instead of 0.00000000 (v3.3)', () => {
    const tiny = ALL.filter((c) => typeof c.current_price === 'number' &&
      c.current_price > 0 && c.current_price < 5e-9).map(enrichCoin);
    const rows = coinsToCsv(tiny).split('\n').slice(1);
    assert.equal(rows.length, tiny.length);
    rows.forEach((row, i) => {
      // Price is the 5th column; no name/symbol in this set contains a comma.
      const priceCell = row.split(',')[4];
      assert.notEqual(priceCell, '0.00000000',
        tiny[i].id + ' price ' + tiny[i].current_price + ' exported as zero');
      assert.ok(Number(priceCell) > 0, tiny[i].id + ' price cell ' + priceCell);
    });
  });
});

describe('real markets payloads — set-level invariants', () => {
  for (const [name, set] of [['ecosystem', eco], ['meme', meme]]) {
    test(name + ': index, snapshot, heatmap, filters, sorts stay sane', () => {
      const idx = computeLongTailIndex(set);
      assert.equal(idx.count, 250);
      assert.ok(Number.isFinite(idx.totalMarketCap) && idx.totalMarketCap > 0);
      assert.ok(Number.isFinite(idx.totalVolume) && idx.totalVolume >= 0);
      assert.ok(idx.medianChange7d === null || Number.isFinite(idx.medianChange7d));

      const enr = set.map(enrichCoin);
      const snap = buildSnapshot(enr);
      assert.equal(Object.keys(snap.scores).length, 250);
      for (const [, d] of snapshotDelta(snap, enr)) {
        assert.ok(d.delta === null || Number.isFinite(d.delta));
      }
      // Fabricated previous visit: halved scores, some dropped, some corrupt.
      const prev = { ts: 1, scores: {} };
      enr.forEach((c, i) => {
        if (i % 10 !== 0) prev.scores[c.id] = i % 7 === 0 ? 'corrupt' : Math.round(c.score / 2);
      });
      for (const [, d] of snapshotDelta(prev, enr)) {
        assert.ok(d.delta === null || Number.isFinite(d.delta));
      }

      const cells = heatmapCells(enr);
      assert.ok(cells.length > 0 && cells.length <= 60);
      for (const cell of cells) assert.ok(Number.isFinite(cell.weight) && cell.weight >= 1);

      for (const mover of ['all', 'gainers24', 'losers24', 'gainers7d', 'losers7d']) {
        for (const cap of ['all', 'micro', 'small', 'mid', 'large']) {
          assert.ok(Array.isArray(filterCoins(enr, { mover, cap })));
        }
      }
      for (const preset of ['none', 'gems', 'momentum', 'turnover', 'oversold']) {
        assert.ok(Array.isArray(applyPreset(enr, preset)), preset);
      }
      for (const key of ['score', 'name', 'current_price', 'change24', 'change7d',
        'total_volume', 'market_cap', 'volRatio']) {
        for (const dir of [1, -1]) {
          const sorted = sortCoins(enr, key, dir);
          assert.equal(sorted.length, enr.length);
          if (key !== 'name') {
            // Missing values (null changes) always sort last, both ways.
            let seenMissing = false;
            for (const c of sorted) {
              const v = c[key];
              const miss = v === null || v === undefined ||
                (typeof v === 'number' && Number.isNaN(v));
              if (miss) seenMissing = true;
              else assert.ok(!seenMissing, key + ' dir ' + dir + ': value after missing');
            }
          }
        }
      }
    });

    test(name + ': CSV has one row per coin and no formula starters', () => {
      const enr = set.map(enrichCoin);
      const lines = coinsToCsv(enr).split('\n');
      assert.equal(lines.length, enr.length + 1);
      for (const line of lines.slice(1)) {
        // Only the trailing numeric cells are formatter output — token
        // NAMES may legitimately contain words like "Infinity" (there is
        // a real "Sanctum Infinity" in this fixture), so scan the last 7
        // cells (score..volRatio), never the name/symbol columns.
        for (const cell of line.split(',').slice(-7)) {
          assert.ok(!/NaN|Infinity|undefined|\[object/.test(cell),
            'bad numeric cell ' + cell + ' in ' + line.slice(0, 100));
        }
      }
    });
  }
});

describe('real /coins/{id} payloads', () => {
  test('every market_data field survives usdValue + formatters', () => {
    for (const coin of DETAILS) {
      const md = coin.market_data || {};
      for (const [k, v] of Object.entries(md)) {
        const u = usdValue(v);
        assert.ok(!BAD_OUT.test(fmtUSD(u)), coin.id + ' ' + k);
        assert.ok(!BAD_OUT.test(fmtUSD(u, true)), coin.id + ' ' + k);
        assert.ok(!BAD_OUT.test(fmtPct(u)), coin.id + ' ' + k);
        pctClass(u);
        // The raw value (currency maps included) must never throw either.
        assert.ok(!BAD_OUT.test(fmtPct(v)), coin.id + ' raw ' + k);
        assert.ok(!BAD_OUT.test(fmtUSD(v)), coin.id + ' raw ' + k);
      }
      const pos = rangePosition(
        usdValue(md.current_price), usdValue(md.low_24h), usdValue(md.high_24h));
      assert.ok(pos === null || (pos >= 0 && pos <= 1), coin.id + ' range ' + pos);
    }
  });

  test('the v3.2 crash shape: ATH change is a currency map, renders as %', () => {
    for (const coin of DETAILS) {
      const raw = coin.market_data.ath_change_percentage;
      assert.ok(raw && typeof raw === 'object', coin.id + ' ath_change shape');
      const out = fmtPct(usdValue(raw));
      assert.ok(/^[+-]?\d+\.\d\d%$/.test(out) || out === '—',
        coin.id + ' From ATH -> ' + out);
    }
  });

  test('coins with null change fields and empty descriptions are present', () => {
    // drift-staked-sol & nyc-token: null 24h/7d/30d changes, empty desc.
    for (const id of ['drift-staked-sol', 'nyc-token']) {
      const coin = DETAILS[DETAIL_IDS.indexOf(id)];
      assert.equal(coin.market_data.price_change_percentage_24h, null);
      assert.equal(coin.description.en, '');
      assert.equal(fmtPct(usdValue(coin.market_data.price_change_percentage_24h)), '—');
    }
  });

  test('real homepage / explorer links all pass safeHttpUrl', () => {
    for (const coin of DETAILS) {
      const links = coin.links || {};
      for (const arr of [links.homepage, links.blockchain_site]) {
        if (!Array.isArray(arr)) continue;
        for (const u of arr) {
          if (u) assert.ok(safeHttpUrl(u), coin.id + ' rejected ' + u);
        }
      }
    }
  });
});

describe('real trending / pools / charts payloads', () => {
  test('trending items: usd change extracts and formats', () => {
    const t = load('trending.json');
    assert.ok(t.coins.length >= 10);
    for (const e of t.coins) {
      assert.ok(e.item && e.item.id, 'trending entry has item.id');
      const chg = e.item.data && e.item.data.price_change_percentage_24h
        ? e.item.data.price_change_percentage_24h.usd : null;
      assert.ok(!BAD_OUT.test(fmtPct(chg)), e.item.id);
    }
  });

  test('pools: string numerics convert to finite-or-dash', () => {
    const p = load('pools.json');
    assert.ok(p.data.length >= 12);
    for (const pool of p.data) {
      const a = pool.attributes || {};
      for (const v of [
        a.base_token_price_usd ? Number(a.base_token_price_usd) : null,
        a.price_change_percentage ? Number(a.price_change_percentage.h24) : null,
        a.volume_usd ? Number(a.volume_usd.h24) : null,
        a.reserve_in_usd ? Number(a.reserve_in_usd) : null,
        a.fdv_usd ? Number(a.fdv_usd) : null
      ]) {
        assert.ok(!BAD_OUT.test(fmtUSD(v, true)), pool.id);
        assert.ok(!BAD_OUT.test(fmtPct(v)), pool.id);
      }
    }
  });

  test('real market_chart series normalise finitely', () => {
    const charts = [1, 7, 30, 90].map((d) => load('chart-bonk-' + d + 'd.json').prices);
    for (const a of charts) for (const b of charts) {
      const n = normalizeSeries(a, b);
      assert.ok(n, 'pair should normalise');
      for (const v of [...n.a, ...n.b]) assert.ok(Number.isFinite(v));
    }
  });

  test('global payload headline numbers format cleanly', () => {
    const g = load('global.json').data;
    assert.ok(!BAD_OUT.test(fmtUSD(g.total_market_cap.usd, true)));
    assert.ok(!BAD_OUT.test(fmtPct(g.market_cap_change_percentage_24h_usd)));
  });
});
