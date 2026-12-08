/**
 * Unit tests for the pure logic in lib.js — the same code the browser
 * app runs. Run with:  node --test
 *
 * All fixtures are mocked CoinGecko-shaped objects; no network is used.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  capBand, clamp01, computeLongTailIndex, computeScore, enrichCoin,
  escapeHtml, filterCoins, fmtPct, fmtUSD, median, pctClass, sortCoins
} from '../lib.js';

/** Build a markets-shaped coin fixture. */
function coin(overrides = {}) {
  return {
    id: 'some-token',
    symbol: 'some',
    name: 'Some Token',
    current_price: 1.23,
    market_cap: 50_000_000,
    total_volume: 5_000_000,
    price_change_percentage_24h_in_currency: 2.5,
    price_change_percentage_7d_in_currency: 25,
    ...overrides
  };
}

describe('clamp01', () => {
  test('clamps into 0..1 and maps NaN to 0', () => {
    assert.equal(clamp01(-3), 0);
    assert.equal(clamp01(0.4), 0.4);
    assert.equal(clamp01(7), 1);
    assert.equal(clamp01(NaN), 0);
  });
});

describe('computeScore', () => {
  test('a strong small-cap climber scores high', () => {
    const s = computeScore(coin({
      price_change_percentage_7d_in_currency: 100,
      market_cap: 1_000_000,
      total_volume: 3_200_000 // vol/mcap = 3.2 ≥ 10^0.5 → max intensity
    }));
    assert.equal(s.momentum, 1);
    assert.equal(s.intensity, 1);
    assert.ok(s.score >= 90, `expected >= 90, got ${s.score}`);
    assert.ok(s.score <= 100);
  });

  test('a falling mega-cap with thin volume scores low', () => {
    const s = computeScore(coin({
      price_change_percentage_7d_in_currency: -50,
      market_cap: 10_000_000_000,
      total_volume: 1_000_000 // vol/mcap = 0.0001 → min intensity
    }));
    assert.equal(s.momentum, 0);
    assert.equal(s.intensity, 0);
    assert.equal(s.smallCap, 0);
    assert.equal(s.score, 0);
  });

  test('momentum uses fixed ranges: 0% 7d change → 1/3 of the range', () => {
    const s = computeScore(coin({ price_change_percentage_7d_in_currency: 0 }));
    assert.ok(Math.abs(s.momentum - (50 / 150)) < 1e-9);
  });

  test('missing data never crashes and stays in range', () => {
    for (const fixture of [{}, coin({ market_cap: null, total_volume: null,
      price_change_percentage_7d_in_currency: null,
      price_change_percentage_24h_in_currency: null }), null, undefined]) {
      const s = computeScore(fixture);
      assert.ok(Number.isFinite(s.score));
      assert.ok(s.score >= 0 && s.score <= 100);
      assert.equal(s.volRatio, 0);
    }
  });

  test('volRatio is volume / market cap, 0 when cap is 0', () => {
    assert.equal(computeScore(coin({ market_cap: 200, total_volume: 50 })).volRatio, 0.25);
    assert.equal(computeScore(coin({ market_cap: 0, total_volume: 50 })).volRatio, 0);
  });

  test('score is monotonic in 7d momentum', () => {
    const lo = computeScore(coin({ price_change_percentage_7d_in_currency: -20 })).score;
    const hi = computeScore(coin({ price_change_percentage_7d_in_currency: 40 })).score;
    assert.ok(hi > lo);
  });
});

describe('enrichCoin', () => {
  test('returns a new object and does not mutate the input', () => {
    const raw = coin();
    const enriched = enrichCoin(raw);
    assert.notEqual(enriched, raw);
    assert.equal(raw.score, undefined);
    assert.equal(typeof enriched.score, 'number');
    assert.equal(enriched.change7d, 25);
    assert.equal(enriched.change24, 2.5);
  });
});

describe('median', () => {
  test('odd, even and empty inputs', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 2, 3]), 2.5);
    assert.equal(median([]), null);
    assert.equal(median([7]), 7);
  });
});

describe('computeLongTailIndex', () => {
  test('aggregates count, median, % green and totals', () => {
    const idx = computeLongTailIndex([
      coin({ price_change_percentage_7d_in_currency: 10, market_cap: 100, total_volume: 5 }),
      coin({ price_change_percentage_7d_in_currency: -10, market_cap: 200, total_volume: 6 }),
      coin({ price_change_percentage_7d_in_currency: 30, market_cap: 300, total_volume: 7 })
    ]);
    assert.equal(idx.count, 3);
    assert.equal(idx.medianChange7d, 10);
    assert.ok(Math.abs(idx.pctGreen7d - (200 / 3)) < 1e-9);
    assert.equal(idx.totalMarketCap, 600);
    assert.equal(idx.totalVolume, 18);
  });

  test('empty and null-ish inputs are safe', () => {
    const idx = computeLongTailIndex([]);
    assert.equal(idx.count, 0);
    assert.equal(idx.medianChange7d, null);
    assert.equal(idx.pctGreen7d, null);
    assert.equal(computeLongTailIndex(null).count, 0);
  });

  test('coins without a 7d change are excluded from median/% green only', () => {
    const idx = computeLongTailIndex([
      coin({ price_change_percentage_7d_in_currency: null, market_cap: 50 }),
      coin({ price_change_percentage_7d_in_currency: 5, market_cap: 50 })
    ]);
    assert.equal(idx.medianChange7d, 5);
    assert.equal(idx.pctGreen7d, 100);
    assert.equal(idx.totalMarketCap, 100);
  });
});

describe('formatting helpers', () => {
  test('fmtUSD handles null, regular, small and compact values', () => {
    assert.equal(fmtUSD(null), '—');
    assert.equal(fmtUSD(undefined), '—');
    assert.equal(fmtUSD(NaN), '—');
    assert.equal(fmtUSD(1234.5), '$1,234.50');
    assert.equal(fmtUSD(0.5), '$0.5000');
    assert.equal(fmtUSD(0.00001234), '$0.00001234');
    assert.equal(fmtUSD(1_500_000, true), '$1.5M');
  });

  test('fmtPct adds + only for positives and handles null', () => {
    assert.equal(fmtPct(2.5), '+2.50%');
    assert.equal(fmtPct(-2.5), '-2.50%');
    assert.equal(fmtPct(0), '0.00%');
    assert.equal(fmtPct(null), '—');
  });

  test('pctClass', () => {
    assert.equal(pctClass(1), 'up');
    assert.equal(pctClass(0), 'up');
    assert.equal(pctClass(-1), 'down');
    assert.equal(pctClass(null), '');
  });

  test('escapeHtml escapes markup characters', () => {
    assert.equal(escapeHtml('<a href="x">&'), '&lt;a href=&quot;x&quot;&gt;&amp;');
    assert.equal(escapeHtml(null), '');
  });
});

describe('capBand', () => {
  test('band boundaries', () => {
    assert.equal(capBand(9_999_999), 'micro');
    assert.equal(capBand(10_000_000), 'small');
    assert.equal(capBand(99_999_999), 'small');
    assert.equal(capBand(100_000_000), 'mid');
    assert.equal(capBand(1_000_000_000), 'large');
    assert.equal(capBand(0), 'micro');
  });
});

describe('filterCoins', () => {
  const set = [
    enrichCoin(coin({ id: 'a', name: 'Alpha', symbol: 'alp', market_cap: 5_000_000,
      price_change_percentage_24h_in_currency: 5, price_change_percentage_7d_in_currency: -5 })),
    enrichCoin(coin({ id: 'b', name: 'Beta', symbol: 'bet', market_cap: 500_000_000,
      price_change_percentage_24h_in_currency: -5, price_change_percentage_7d_in_currency: 5 }))
  ];

  test('query matches name and symbol, case-insensitive', () => {
    assert.deepEqual(filterCoins(set, { query: 'ALP' }).map((c) => c.id), ['a']);
    assert.deepEqual(filterCoins(set, { query: 'bet' }).map((c) => c.id), ['b']);
    assert.equal(filterCoins(set, { query: 'zzz' }).length, 0);
  });

  test('mover filters', () => {
    assert.deepEqual(filterCoins(set, { mover: 'gainers24' }).map((c) => c.id), ['a']);
    assert.deepEqual(filterCoins(set, { mover: 'losers7d' }).map((c) => c.id), ['a']);
    assert.deepEqual(filterCoins(set, { mover: 'gainers7d' }).map((c) => c.id), ['b']);
  });

  test('cap band filter', () => {
    assert.deepEqual(filterCoins(set, { cap: 'micro' }).map((c) => c.id), ['a']);
    assert.deepEqual(filterCoins(set, { cap: 'mid' }).map((c) => c.id), ['b']);
  });

  test('watchlist-only filter', () => {
    const out = filterCoins(set, { watchlistOnly: true, watchlist: new Set(['b']) });
    assert.deepEqual(out.map((c) => c.id), ['b']);
  });
});

describe('sortCoins', () => {
  test('sorts by score desc and by name asc without mutating input', () => {
    const a = enrichCoin(coin({ id: 'a', name: 'Zulu', price_change_percentage_7d_in_currency: -40 }));
    const b = enrichCoin(coin({ id: 'b', name: 'Alpha', price_change_percentage_7d_in_currency: 90 }));
    const input = [a, b];
    assert.deepEqual(sortCoins(input, 'score', -1).map((c) => c.id), ['b', 'a']);
    assert.deepEqual(sortCoins(input, 'name', 1).map((c) => c.id), ['b', 'a']);
    assert.deepEqual(input.map((c) => c.id), ['a', 'b']); // untouched
  });

  test('null changes sort last when descending', () => {
    const a = enrichCoin(coin({ id: 'a', price_change_percentage_24h_in_currency: null }));
    const b = enrichCoin(coin({ id: 'b', price_change_percentage_24h_in_currency: -99 }));
    assert.deepEqual(sortCoins([a, b], 'change24', -1).map((c) => c.id), ['b', 'a']);
  });
});
