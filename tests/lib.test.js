/**
 * Unit tests for the pure logic in lib.js — the same code the browser
 * app runs. Run with:  node --test
 *
 * All fixtures are mocked CoinGecko-shaped objects; no network is used.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  applyPreset, buildSnapshot, capBand, clamp01, coinsToCsv,
  computeLongTailIndex, computeScore, enrichCoin, escapeHtml, filterCoins,
  fmtPct, fmtUSD, heatIntensity, heatStyle, heatmapCells, median,
  normalizeSeries, pctClass, rangePosition, safeHttpUrl, scoreTier,
  snapshotDelta, sortCoins, usdValue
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

describe('scoreTier', () => {
  test('tier boundaries', () => {
    assert.equal(scoreTier(100), 'hot');
    assert.equal(scoreTier(70), 'hot');
    assert.equal(scoreTier(69), 'warm');
    assert.equal(scoreTier(50), 'warm');
    assert.equal(scoreTier(49), 'cool');
    assert.equal(scoreTier(30), 'cool');
    assert.equal(scoreTier(29), 'cold');
    assert.equal(scoreTier(0), 'cold');
    assert.equal(scoreTier(null), 'cold');
  });
});

describe('heatIntensity / heatStyle', () => {
  test('intensity clamps to -1..1 and saturates at ±40%', () => {
    assert.equal(heatIntensity(40), 1);
    assert.equal(heatIntensity(400), 1);
    assert.equal(heatIntensity(-40), -1);
    assert.equal(heatIntensity(20), 0.5);
    assert.equal(heatIntensity(0), 0);
    assert.equal(heatIntensity(null), 0);
    assert.equal(heatIntensity(NaN), 0);
  });

  test('style picks green for gains, red for losses, neutral for missing', () => {
    assert.ok(heatStyle(25).background.includes('20,241,149'));
    assert.ok(heatStyle(-25).background.includes('246,70,93'));
    assert.ok(heatStyle(null).background.includes('147,160,189'));
    assert.ok(heatStyle(0).background.includes('147,160,189'));
  });
});

describe('heatmapCells', () => {
  test('sorts by market cap desc, caps the limit, weights by sqrt share', () => {
    const cells = heatmapCells([
      enrichCoin(coin({ id: 'small', market_cap: 25_000_000 })),
      enrichCoin(coin({ id: 'big', market_cap: 100_000_000 })),
      enrichCoin(coin({ id: 'mid', market_cap: 64_000_000 }))
    ]);
    assert.deepEqual(cells.map((c) => c.id), ['big', 'mid', 'small']);
    assert.equal(cells[0].weight, 10); // sqrt(1) * 10
    assert.equal(cells[2].weight, 5);  // sqrt(0.25) * 10
    assert.equal(heatmapCells([
      enrichCoin(coin({ id: 'a', market_cap: 3 })), enrichCoin(coin({ id: 'b', market_cap: 2 })),
      enrichCoin(coin({ id: 'c', market_cap: 1 }))
    ], 2).length, 2);
  });

  test('drops coins without a positive market cap and handles junk', () => {
    assert.deepEqual(heatmapCells([enrichCoin(coin({ market_cap: 0 })), null, {}]), []);
    assert.deepEqual(heatmapCells(null), []);
  });
});

describe('applyPreset', () => {
  const set = [
    enrichCoin(coin({ id: 'gem', market_cap: 5_000_000,
      price_change_percentage_7d_in_currency: 100, total_volume: 3_200_000 })),
    enrichCoin(coin({ id: 'bigscore', market_cap: 5_000_000_000,
      price_change_percentage_7d_in_currency: 100, total_volume: 3_200_000 })),
    enrichCoin(coin({ id: 'rocket', market_cap: 200_000_000,
      price_change_percentage_7d_in_currency: 45, total_volume: 1_000_000 })),
    enrichCoin(coin({ id: 'dumped', market_cap: 80_000_000,
      price_change_percentage_7d_in_currency: -45, total_volume: 40_000_000 })),
    enrichCoin(coin({ id: 'flat', market_cap: 300_000_000,
      price_change_percentage_7d_in_currency: 2, total_volume: 100_000 }))
  ];

  test('gems: high score AND micro/small only', () => {
    const ids = applyPreset(set, 'gems').map((c) => c.id);
    assert.ok(ids.includes('gem'));
    assert.ok(!ids.includes('bigscore')); // same score, but large cap
  });

  test('momentum: 7d change above +30%', () => {
    assert.deepEqual(applyPreset(set, 'momentum').map((c) => c.id).sort(),
      ['bigscore', 'gem', 'rocket']);
  });

  test('turnover: top quartile by vol/mcap, never zero-volume', () => {
    const out = applyPreset(set, 'turnover');
    assert.ok(out.length >= 1);
    assert.ok(out.every((c) => c.volRatio > 0));
    assert.ok(out.map((c) => c.id).includes('dumped')); // 8M/80M = 0.1, the max
  });

  test('oversold: deep red 7d but score still mid-range', () => {
    const out = applyPreset(set, 'oversold').map((c) => c.id);
    assert.ok(out.includes('dumped'));
    assert.ok(!out.includes('flat'));
  });

  test('unknown preset returns a copy of everything', () => {
    const out = applyPreset(set, 'none');
    assert.equal(out.length, set.length);
    assert.notEqual(out, set);
  });
});

describe('coinsToCsv', () => {
  test('header + rows, quoting, and numeric formatting', () => {
    const csv = coinsToCsv([
      enrichCoin(coin({ id: 'x', name: 'Weird, "Token"', symbol: 'wrd' }))
    ]);
    const lines = csv.split('\n');
    assert.equal(lines.length, 2);
    assert.ok(lines[0].startsWith('Rank,Token,Symbol,Radar Score'));
    assert.ok(lines[1].includes('"Weird, ""Token"""'));
    assert.ok(lines[1].includes('WRD'));
  });

  test('empty input yields just the header', () => {
    assert.equal(coinsToCsv([]).split('\n').length, 1);
    assert.equal(coinsToCsv(null).split('\n').length, 1);
  });
});

describe('normalizeSeries', () => {
  test('both series start at 0 and track % change', () => {
    const out = normalizeSeries(
      [[0, 100], [1, 110], [2, 121]],
      [[0, 50], [1, 25], [2, 25]]
    );
    assert.deepEqual(out.a, [0, 10, 21]);
    assert.deepEqual(out.b, [0, -50, -50]);
    assert.deepEqual(out.timestamps, [0, 1, 2]);
  });

  test('down-samples the longer series to the shorter length', () => {
    const long = Array.from({ length: 11 }, (_, i) => [i, 100 + i * 10]);
    const short = [[0, 5], [1, 6], [2, 7]];
    const out = normalizeSeries(long, short);
    assert.equal(out.a.length, 3);
    assert.equal(out.b.length, 3);
    assert.equal(out.a[0], 0);
    assert.equal(out.a[2], 100); // last point of the long series is kept
  });

  test('returns null for unusable input', () => {
    assert.equal(normalizeSeries([], [[0, 1], [1, 2]]), null);
    assert.equal(normalizeSeries([[0, 0], [1, 2]], [[0, 1], [1, 2]]), null);
    assert.equal(normalizeSeries(null, null), null);
    assert.equal(normalizeSeries([[0, 5]], [[0, 5], [1, 6]]), null);
  });
});

describe('rangePosition', () => {
  test('positions and clamps', () => {
    assert.equal(rangePosition(15, 10, 20), 0.5);
    assert.equal(rangePosition(5, 10, 20), 0);
    assert.equal(rangePosition(25, 10, 20), 1);
  });
  test('null for degenerate ranges', () => {
    assert.equal(rangePosition(10, 10, 10), null);
    assert.equal(rangePosition(null, 1, 2), null);
  });
});

describe('snapshot delta', () => {
  test('buildSnapshot captures id → score', () => {
    const snap = buildSnapshot([enrichCoin(coin({ id: 'a' })), enrichCoin(coin({ id: 'b' }))]);
    assert.equal(typeof snap.ts, 'number');
    assert.deepEqual(Object.keys(snap.scores).sort(), ['a', 'b']);
  });

  test('delta, new-token badge, and no-snapshot behaviour', () => {
    const prev = { ts: 1, scores: { a: 50, gone: 10 } };
    const now = [
      enrichCoin(coin({ id: 'a', price_change_percentage_7d_in_currency: 100,
        market_cap: 1_000_000, total_volume: 3_200_000 })), // score ≥ 90
      enrichCoin(coin({ id: 'fresh' }))
    ];
    const d = snapshotDelta(prev, now);
    assert.ok(d.get('a').delta >= 40);
    assert.equal(d.get('a').isNew, false);
    assert.equal(d.get('fresh').isNew, true);
    assert.equal(d.get('fresh').delta, null);
    const d0 = snapshotDelta(null, now);
    assert.equal(d0.get('a').delta, null);
    assert.equal(d0.get('a').isNew, false);
  });
});

/* ------------------------------------------------------------------ *
 * v3.1 hardening regression tests (bug-audit fixes)
 * ------------------------------------------------------------------ */

describe('escapeHtml (v3.1)', () => {
  test('escapes single quotes too, for attribute safety', () => {
    assert.equal(escapeHtml("a'b"), 'a&#39;b');
    assert.equal(escapeHtml("' onmouseover='x"), '&#39; onmouseover=&#39;x');
  });
});

describe('fmtUSD edge cases (v3.1)', () => {
  test('negative amounts use the same digit rules as positives', () => {
    assert.equal(fmtUSD(-5), '$-5.00');
    assert.equal(fmtUSD(-0.5), '$-0.5000');
    assert.equal(fmtUSD(-1234.5), '$-1,234.50');
  });

  test('non-finite values render as a dash, not "$∞"', () => {
    assert.equal(fmtUSD(Infinity), '—');
    assert.equal(fmtUSD(-Infinity), '—');
  });
});

describe('sortCoins missing values (v3.1)', () => {
  test('null changes sort last when ASCENDING too', () => {
    const a = enrichCoin(coin({ id: 'a', price_change_percentage_24h_in_currency: null }));
    const b = enrichCoin(coin({ id: 'b', price_change_percentage_24h_in_currency: -99 }));
    assert.deepEqual(sortCoins([a, b], 'change24', 1).map((c) => c.id), ['b', 'a']);
  });

  test('missing market caps sort last in both directions', () => {
    const a = enrichCoin(coin({ id: 'a', market_cap: null }));
    const b = enrichCoin(coin({ id: 'b', market_cap: 5 }));
    assert.deepEqual(sortCoins([a, b], 'market_cap', -1).map((c) => c.id), ['b', 'a']);
    assert.deepEqual(sortCoins([a, b], 'market_cap', 1).map((c) => c.id), ['b', 'a']);
  });
});

describe('coinsToCsv formula injection (v3.1)', () => {
  test('formula-like token names are neutralised with a leading quote', () => {
    const row1 = coinsToCsv([enrichCoin(coin({ id: 'e1', name: '=2+5', symbol: 'EVL' }))]).split('\n')[1];
    assert.ok(row1.includes("'=2+5"), row1);
    const row2 = coinsToCsv([enrichCoin(coin({ id: 'e2', name: '-cmd', symbol: 'EVL' }))]).split('\n')[1];
    assert.ok(row2.includes("'-cmd"), row2);
    const row3 = coinsToCsv([enrichCoin(coin({ id: 'e3', name: '@SUM(A1:A9)', symbol: 'EVL' }))]).split('\n')[1];
    assert.ok(row3.includes("'@SUM(A1:A9)"), row3);
    const row4 = coinsToCsv([enrichCoin(coin({ id: 'e4', name: '+2+5', symbol: 'EVL' }))]).split('\n')[1];
    assert.ok(row4.includes("'+2+5"), row4);
  });

  test('plain negative numbers are NOT quote-prefixed', () => {
    const row = coinsToCsv([enrichCoin(coin({
      id: 'n', price_change_percentage_24h_in_currency: -12.34
    }))]).split('\n')[1];
    assert.ok(row.includes(',-12.34,'), row);
    assert.ok(!row.includes("'-12.34"), row);
  });
});

describe('snapshot hardening (v3.1)', () => {
  test('non-numeric stored scores are treated as "new", never NaN deltas', () => {
    const now = [enrichCoin(coin({ id: 'a' }))];
    const d1 = snapshotDelta({ ts: 1, scores: { a: 'high' } }, now);
    assert.equal(d1.get('a').isNew, true);
    assert.equal(d1.get('a').delta, null);
    const d2 = snapshotDelta({ ts: 1, scores: { a: NaN } }, now);
    assert.equal(d2.get('a').isNew, true);
    assert.equal(d2.get('a').delta, null);
  });

  test('buildSnapshot only stores numeric scores', () => {
    const snap = buildSnapshot([{ id: 'a', score: 42 }, { id: 'b' }, { id: 'c', score: 'x' }]);
    assert.deepEqual(snap.scores, { a: 42 });
  });
});

describe('safeHttpUrl (v3.1)', () => {
  test('accepts http/https and rejects scriptable or junk URLs', () => {
    assert.equal(safeHttpUrl('https://example.com/x'), 'https://example.com/x');
    assert.ok(safeHttpUrl('http://example.com').startsWith('http://'));
    assert.equal(safeHttpUrl('javascript:alert(1)'), null);
    assert.equal(safeHttpUrl('data:text/html,<script>1</script>'), null);
    assert.equal(safeHttpUrl('//evil.example/x'), null);
    assert.equal(safeHttpUrl('not a url'), null);
    assert.equal(safeHttpUrl(''), null);
    assert.equal(safeHttpUrl('   '), null);
    assert.equal(safeHttpUrl(null), null);
    assert.equal(safeHttpUrl(undefined), null);
    assert.equal(safeHttpUrl(42), null);
  });
});

/* ------------------------------------------------------------------ *
 * v3.2 regression: CoinGecko /coins/{id} market_data map-shaped fields.
 * Probed real payload: ath_change_percentage / atl_change_percentage are
 * currency maps ({usd: -83.2, ...}), NOT numbers. Compare's pct() helper
 * fed the raw value into fmtPct() -> "n.toFixed is not a function" and
 * the whole comparison failed for every pair.
 * ------------------------------------------------------------------ */

/** Real-shaped GET /coins/{id} market_data fixture (values probed live). */
function coinDetailMd(overrides = {}) {
  return {
    current_price: { usd: 0.0569, eur: 0.049 },
    market_cap: { usd: 5_700_000_000 },
    total_volume: { usd: 210_000_000 },
    ath: { usd: 0.34 },
    ath_change_percentage: { usd: -83.2, eur: -83.1 },
    atl: { usd: 0.011 },
    atl_change_percentage: { usd: 417.3, eur: 415.0 },
    price_change_percentage_24h: { usd: 4.0 },
    price_change_percentage_7d: { usd: 95.16 },
    price_change_percentage_30d: { usd: -12.5 },
    price_change_percentage_1y: { usd: 210.4 },
    ...overrides
  };
}

describe('usdValue (v3.2)', () => {
  test('extracts .usd from a currency map', () => {
    assert.equal(usdValue({ usd: -83.2, eur: -83.1 }), -83.2);
    assert.equal(usdValue({ usd: 0 }), 0);
  });

  test('passes a plain finite number through unchanged', () => {
    assert.equal(usdValue(4.25), 4.25);
    assert.equal(usdValue(-50), -50);
    assert.equal(usdValue(0), 0);
  });

  test('returns null for missing or unusable values', () => {
    assert.equal(usdValue(null), null);
    assert.equal(usdValue(undefined), null);
    assert.equal(usdValue({}), null);
    assert.equal(usdValue({ eur: 1.5 }), null);
    assert.equal(usdValue({ usd: 'x' }), null);
    assert.equal(usdValue('12.3'), null);
    assert.equal(usdValue(NaN), null);
    assert.equal(usdValue(Infinity), null);
    assert.equal(usdValue({ usd: Infinity }), null);
  });
});

describe('compare From ATH path with real payload shape (v3.2 regression)', () => {
  test('renders a percentage instead of throwing (the production crash)', () => {
    const md = coinDetailMd();
    // The exact composition the fixed compare pct() helper uses.
    const v = usdValue(md.ath_change_percentage);
    assert.equal(fmtPct(v), '-83.20%');
    assert.equal(pctClass(v), 'down');
  });

  test('From ATL renders through the same extraction', () => {
    const md = coinDetailMd();
    const v = usdValue(md.atl_change_percentage);
    assert.equal(fmtPct(v), '+417.30%');
    assert.equal(pctClass(v), 'up');
  });

  test('compare change rows render for map-shaped AND plain-number fields', () => {
    const md = coinDetailMd();
    assert.equal(fmtPct(usdValue(md.price_change_percentage_24h)), '+4.00%');
    assert.equal(fmtPct(usdValue(md.price_change_percentage_7d)), '+95.16%');
    assert.equal(fmtPct(usdValue(md.price_change_percentage_30d)), '-12.50%');
    // Same helper must stay correct if the API returns plain numbers.
    const mdNum = coinDetailMd({
      price_change_percentage_24h: 4.0,
      ath_change_percentage: -83.2
    });
    assert.equal(fmtPct(usdValue(mdNum.price_change_percentage_24h)), '+4.00%');
    assert.equal(fmtPct(usdValue(mdNum.ath_change_percentage)), '-83.20%');
  });

  test('a coin missing market_data degrades to dashes, never a throw', () => {
    const md = {};
    assert.equal(fmtPct(usdValue(md.ath_change_percentage)), '—');
    assert.equal(pctClass(usdValue(md.ath_change_percentage)), '');
  });
});

describe('detail-modal change strip with map-shaped fields (v3.2 regression)', () => {
  test('24h/7d/30d/1y all render through the extraction', () => {
    const md = coinDetailMd();
    assert.equal(fmtPct(usdValue(md.price_change_percentage_24h)), '+4.00%');
    assert.equal(fmtPct(usdValue(md.price_change_percentage_7d)), '+95.16%');
    assert.equal(fmtPct(usdValue(md.price_change_percentage_30d)), '-12.50%');
    assert.equal(fmtPct(usdValue(md.price_change_percentage_1y)), '+210.40%');
    assert.equal(pctClass(usdValue(md.price_change_percentage_30d)), 'down');
  });
});

describe('fmtPct / pctClass hardening (v3.2)', () => {
  test('fmtPct returns — for non-number input instead of throwing', () => {
    assert.equal(fmtPct({ usd: 5 }), '—');
    assert.equal(fmtPct({}), '—');
    assert.equal(fmtPct('5'), '—');
    assert.equal(fmtPct(true), '—');
    assert.equal(fmtPct([]), '—');
  });

  test('fmtPct returns — for non-finite numbers', () => {
    assert.equal(fmtPct(Infinity), '—');
    assert.equal(fmtPct(-Infinity), '—');
    assert.equal(fmtPct(NaN), '—');
  });

  test('pctClass returns empty class for non-number input', () => {
    assert.equal(pctClass({ usd: -5 }), '');
    assert.equal(pctClass({ usd: 5 }), '');
    assert.equal(pctClass('x'), '');
    assert.equal(pctClass(undefined), '');
  });
});
