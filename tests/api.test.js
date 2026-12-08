/**
 * Tests for the CoinGecko API client (api.js) — v3.1 hardening.
 *
 * localStorage and fetch are stubbed in-memory before the module is
 * imported, so no network and no browser are involved. Run with:
 *   node --test
 */

import assert from 'node:assert/strict';
import { describe, test, beforeEach } from 'node:test';

/* ---------------- stubs (installed before importing api.js) ---------------- */

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); }
  };
}
const storage = makeStorage();
globalThis.localStorage = storage;

let fetchImpl = async () => { throw new Error('fetch stub not set'); };
let fetchCalls = [];
globalThis.fetch = (url, opts) => {
  fetchCalls.push(String(url));
  return fetchImpl(String(url), opts);
};

const { apiGet, apiGetWithMeta, DEFAULT_TTL_MS } = await import('../api.js');

const okJson = (data) => ({ ok: true, status: 200, json: async () => data });
const CACHE_PREFIX = 'tailscope:v1:';

beforeEach(() => {
  storage.clear();
  fetchCalls = [];
  fetchImpl = async () => { throw new Error('fetch stub not set'); };
});

describe('api cache robustness (v3.1)', () => {
  test('a cache entry without a data field is ignored, not returned as undefined', async () => {
    storage.setItem(CACHE_PREFIX + '/ping', JSON.stringify({ ts: Date.now() }));
    fetchImpl = async () => okJson({ gecko_says: 'ok' });
    const data = await apiGet('/ping');
    assert.deepEqual(data, { gecko_says: 'ok' });
    assert.equal(fetchCalls.length, 1);
  });

  test('a corrupt (non-JSON) cache entry is ignored', async () => {
    storage.setItem(CACHE_PREFIX + '/ping', '{not json');
    fetchImpl = async () => okJson([1, 2, 3]);
    assert.deepEqual(await apiGet('/ping'), [1, 2, 3]);
  });

  test('opts.ttl overrides the freshness window', async () => {
    const fourMinAgo = Date.now() - 4 * 60 * 1000;
    storage.setItem(CACHE_PREFIX + '/ttl', JSON.stringify({ ts: fourMinAgo, data: ['old'] }));
    fetchImpl = async () => okJson(['new']);
    // Default TTL (5 min): the 4-minute-old entry is still fresh → no fetch.
    assert.deepEqual(await apiGet('/ttl'), ['old']);
    assert.equal(fetchCalls.length, 0);
    // A 3-minute TTL (the auto-refresh cadence): the entry is stale → refetch.
    assert.deepEqual(await apiGet('/ttl', {}, { ttl: 3 * 60 * 1000 }), ['new']);
    assert.equal(fetchCalls.length, 1);
    assert.ok(DEFAULT_TTL_MS === 5 * 60 * 1000);
  });
});

describe('apiGetWithMeta stale reporting (v3.1)', () => {
  test('stale is reported per-call even when other requests interleave', async () => {
    const staleData = [{ id: 'cached-coin' }];
    storage.setItem(CACHE_PREFIX + '/slow', JSON.stringify({ ts: Date.now() - 60 * 60 * 1000, data: staleData }));
    fetchImpl = async (url) => {
      if (url.includes('/slow')) throw new Error('network down');
      return okJson({ data: {} });
    };
    const slowPromise = apiGetWithMeta('/slow');       // will fail → stale fallback
    const fast = await apiGet('/fast');                // interleaved success
    assert.deepEqual(fast, { data: {} });
    const slow = await slowPromise;
    assert.equal(slow.stale, true);
    assert.deepEqual(slow.data, staleData);
  });

  test('a fresh network response reports stale=false', async () => {
    fetchImpl = async () => okJson({ hello: 'world' });
    const res = await apiGetWithMeta('/fresh');
    assert.equal(res.stale, false);
    assert.deepEqual(res.data, { hello: 'world' });
  });

  test('persistent HTTP 429 falls back to stale cache and says so', async () => {
    const staleData = [{ id: 'old-coin' }];
    storage.setItem(CACHE_PREFIX + '/limited', JSON.stringify({ ts: Date.now() - 60 * 60 * 1000, data: staleData }));
    fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
    const res = await apiGetWithMeta('/limited');
    assert.equal(res.stale, true);
    assert.deepEqual(res.data, staleData);
  });
});
