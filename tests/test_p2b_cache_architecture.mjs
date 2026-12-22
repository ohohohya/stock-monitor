import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerApp, isWorkersDevHost } from '../worker/worker.js';

function mkJsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function createMockEdgeCache() {
  const store = new Map();
  return {
    store,
    async match(req) {
      const key = typeof req === 'string' ? req : req.url;
      const item = store.get(key);
      if (!item) return undefined;
      if (item.exp <= Date.now()) {
        store.delete(key);
        return undefined;
      }
      const elapsedSec = Math.max(0, Math.floor((Date.now() - item.createdAt) / 1000));
      const h = new Headers(item.headers);
      h.set('Age', String(elapsedSec));
      return new Response(item.body, { status: item.status, headers: h });
    },
    async put(req, res) {
      const key = typeof req === 'string' ? req : req.url;
      const cc = res.headers.get('Cache-Control') || '';
      const m = cc.match(/max-age=(\d+)/);
      const ttl = m ? Number(m[1]) : 0;
      const body = await res.text();
      if (ttl > 0) {
        store.set(key, {
          body,
          status: res.status,
          headers: Object.fromEntries(res.headers.entries()),
          createdAt: Date.now(),
          exp: Date.now() + ttl * 1000,
        });
      }
    },
  };
}

function createMockKv() {
  const map = new Map();
  let reads = 0;
  let writes = 0;
  return {
    map,
    stats: () => ({ reads, writes, size: map.size }),
    async get(key, type) {
      reads++;
      const ent = map.get(key);
      if (!ent) return null;
      if (ent.exp <= Date.now()) {
        map.delete(key);
        return null;
      }
      return type === 'json' ? JSON.parse(ent.value) : ent.value;
    },
    async put(key, value, opts = {}) {
      writes++;
      const ttl = Math.max(60, Number(opts.expirationTtl || 60));
      map.set(key, {
        value: String(value),
        exp: Date.now() + ttl * 1000,
      });
    },
  };
}

function makeCtx() {
  const pending = [];
  return {
    waitUntil(p) {
      pending.push(Promise.resolve(p));
    },
    async flush() {
      while (pending.length) {
        const batch = pending.splice(0, pending.length);
        await Promise.allSettled(batch);
      }
    },
  };
}

async function withEnvClock(fetchHandler, fn, fixedMs = Date.parse('2026-12-18T10:00:00+08:00')) {
  const origFetch = globalThis.fetch;
  const origNow = Date.now;
  let curNow = fixedMs;
  globalThis.fetch = fetchHandler;
  Date.now = () => curNow;
  const clock = {
    get: () => curNow,
    advance: ms => { curNow += ms; },
  };
  try {
    return await fn(clock);
  } finally {
    globalThis.fetch = origFetch;
    Date.now = origNow;
  }
}

test('Arch.1 *.workers.dev recognizes Cache API as no-op and uses L1 isolate-mem without zero-cache bug', async () => {
  assert.equal(isWorkersDevHost('https://tw-stock-relay.sgoylo0932.workers.dev/api/finmind'), true);
  assert.equal(isWorkersDevHost('https://api.example.com/api/finmind'), false);

  let upstream = 0;
  const fakeEdge = createMockEdgeCache();
  await withEnvClock(async () => {
    upstream++;
    return mkJsonRes({ status: 200, data: [{ date: '2026-12-18', close: 2135 }] });
  }, async () => {
    const iso = createWorkerApp();
    const ctx = makeCtx();
    const url = 'https://tw-stock-relay.sgoylo0932.workers.dev/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01';

    const r1 = await iso.fetch(new Request(url), { __EDGE_CACHE: fakeEdge }, ctx);
    await ctx.flush();
    assert.equal(r1.headers.get('X-Cache'), 'MISS');
    assert.equal(fakeEdge.store.size, 0, 'Must NOT attempt useless caches.default.put on *.workers.dev');

    const r2 = await iso.fetch(new Request(url), { __EDGE_CACHE: fakeEdge }, ctx);
    assert.equal(r2.headers.get('X-Cache'), 'HIT');
    assert.equal(r2.headers.get('X-Cache-Layer'), 'isolate-mem');
    assert.equal(r2.headers.get('X-Cache-Scope'), 'isolate-local');
    assert.equal(upstream, 1);
  });
});

test('Arch.2 Multi-isolate comparison: isolate-only vs Custom Domain edge-cache vs KV global cache (and KV write budget protection)', async () => {
  let upstream = 0;
  await withEnvClock(async url => {
    upstream++;
    if (url.includes('finmindtrade.com')) {
      return mkJsonRes({ status: 200, data: [{ date: '2026-12-18', close: 100 + upstream }] });
    }
    if (url.includes('mymemory.translated.net')) {
      return mkJsonRes({ responseStatus: 200, responseData: { translatedText: '半導體設備需求成長' } });
    }
    if (url.includes('all_etf.txt')) {
      return mkJsonRes({
        a1: [{ msgArray: [{ a: '0050', f: '90.1', i: '20261218', j: '13:30:00' }] }],
      });
    }
    return mkJsonRes({}, 404);
  }, async clock => {
    // Case A: 2 independent isolates on *.workers.dev without KV -> isoB misses isoA's L1 cache
    const isoA = createWorkerApp();
    const isoB = createWorkerApp();
    const ctx = makeCtx();
    const fmDevUrl = 'https://tw-stock-relay.sgoylo0932.workers.dev/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01';

    await isoA.fetch(new Request(fmDevUrl), {}, ctx);
    const bFirst = await isoB.fetch(new Request(fmDevUrl), {}, ctx);
    assert.equal(bFirst.headers.get('X-Cache'), 'MISS');
    assert.equal(upstream, 2);

    // Case B: Custom Domain with shared PoP edgeCache -> isoB hits edge-cache from isoA
    const popEdge = createMockEdgeCache();
    const isoCustom1 = createWorkerApp();
    const isoCustom2 = createWorkerApp();
    const customUrl = 'https://relay.example.com/api/etf-nav';
    await isoCustom1.fetch(new Request(customUrl), { __EDGE_CACHE: popEdge }, ctx);
    await ctx.flush();
    const customHit = await isoCustom2.fetch(new Request(customUrl), { __EDGE_CACHE: popEdge }, ctx);
    assert.equal(customHit.headers.get('X-Cache'), 'HIT');
    assert.equal(customHit.headers.get('X-Cache-Layer'), 'edge-cache');
    assert.equal(customHit.headers.get('X-Cache-Scope'), 'pop-local');
    assert.equal(upstream, 3);

    // Case C: Shared KV across isolates/PoPs -> FinMind (1800s) & Translate (86400s) hit KV, while short-TTL ETF NAV does ZERO KV writes
    const kv = createMockKv();
    const isoEdge1 = createWorkerApp();
    const isoEdge2 = createWorkerApp();
    const trUrl = 'https://tw-stock-relay.sgoylo0932.workers.dev/api/translate?q=Semiconductor%20demand%20grows';

    // isoEdge1 populates FinMind & Translate into KV
    await isoEdge1.fetch(new Request(fmDevUrl), { CACHE_KV: kv }, ctx);
    await isoEdge1.fetch(new Request(trUrl), { CACHE_KV: kv }, ctx);
    // High-frequency short-TTL endpoint must NOT consume KV writes
    await isoEdge1.fetch(new Request('https://tw-stock-relay.sgoylo0932.workers.dev/api/etf-nav'), { CACHE_KV: kv }, ctx);
    await ctx.flush();
    assert.equal(kv.stats().writes, 2, 'Only FinMind + Translate write to KV; short-TTL etf-nav must skip KV');

    // isoEdge2 (different PoP / restarted isolate) reads from KV with 0 upstream calls
    const kvFmHit = await isoEdge2.fetch(new Request(fmDevUrl), { CACHE_KV: kv }, ctx);
    const kvTrHit = await isoEdge2.fetch(new Request(trUrl), { CACHE_KV: kv }, ctx);
    assert.equal(kvFmHit.headers.get('X-Cache'), 'HIT');
    assert.equal(kvFmHit.headers.get('X-Cache-Layer'), 'kv');
    assert.equal(kvTrHit.headers.get('X-Cache'), 'HIT');
    assert.equal(kvTrHit.headers.get('X-Cache-Layer'), 'kv');
    assert.equal(upstream, 6);

    // Advance 25 minutes: FinMind 30m KV still valid, 24h translate still valid
    clock.advance(25 * 60 * 1000);
    const isoEdge3 = createWorkerApp();
    const fm25m = await isoEdge3.fetch(new Request(fmDevUrl), { CACHE_KV: kv }, ctx);
    assert.equal(fm25m.headers.get('X-Cache'), 'HIT');
    assert.equal(upstream, 6);

    // Advance +10 minutes (total 35m > 1800s): FinMind expires & refetches, while 24h translate STILL hits KV
    clock.advance(10 * 60 * 1000);
    const fmExpired = await isoEdge3.fetch(new Request(fmDevUrl), { CACHE_KV: kv }, ctx);
    const trStillValid = await isoEdge3.fetch(new Request(trUrl), { CACHE_KV: kv }, ctx);
    assert.equal(fmExpired.headers.get('X-Cache'), 'MISS');
    assert.equal(trStillValid.headers.get('X-Cache'), 'HIT');
    assert.equal(upstream, 7);
  });
});

test('Arch.3 Isolate restart loses L1 safely without KV, preserves KV & cooldowns with KV', async () => {
  let fmUpstream = 0;
  await withEnvClock(async () => {
    fmUpstream++;
    return mkJsonRes({ status: 402, msg: 'Quota exceeded' }, 402);
  }, async () => {
    const ctx = makeCtx();
    const q1 = 'https://tw-stock-relay.sgoylo0932.workers.dev/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01';
    const q2 = 'https://tw-stock-relay.sgoylo0932.workers.dev/api/finmind?dataset=TaiwanStockPrice&data_id=2454&start_date=2026-12-01';

    // Without KV: isolate A hits 402 -> cooldown is isolate-local -> new isolate B probes once & re-establishes cooldown (never retries 402)
    const noKvA = createWorkerApp();
    const rA = await (await noKvA.fetch(new Request(q1), {}, ctx)).json();
    assert.equal(rA.httpStatus, 402);
    assert.equal(fmUpstream, 1);

    const noKvB = createWorkerApp(); // simulates isolate restart without KV
    const rB = await (await noKvB.fetch(new Request(q2), {}, ctx)).json();
    assert.equal(rB.httpStatus, 402);
    assert.equal(fmUpstream, 2, 'Restarted isolate without KV hits once then re-arms cooldown without retries');
    await noKvB.fetch(new Request(q1), {}, ctx);
    assert.equal(fmUpstream, 2, 'Cooldown active in restarted isolate B');

    // With KV: isolate C hits 402 -> persists cd:finmind -> restarted isolate D reads KV cooldown (0 upstream!)
    const kv = createMockKv();
    const withKvC = createWorkerApp();
    await withKvC.fetch(new Request(q1), { CACHE_KV: kv }, ctx);
    await ctx.flush();
    assert.equal(fmUpstream, 3);

    const withKvD = createWorkerApp(); // brand new isolate after restart
    const rD = await (await withKvD.fetch(new Request(q2), { CACHE_KV: kv }, ctx)).json();
    assert.equal(rD.httpStatus, 429);
    assert.equal(rD.cooldownScope, 'global-kv');
    assert.equal(fmUpstream, 3, 'KV cooldown protects upstream across isolate restarts and different queries');
  });
});

test('Arch.4 Multi-node concurrent burst limits upstream impact via in-flight collapsing & KV', async () => {
  let upstream = 0;
  await withEnvClock(async () => {
    upstream++;
    await new Promise(r => setTimeout(r, 15));
    return mkJsonRes({ status: 200, data: [{ date: '2026-12-18', close: 2140 }] });
  }, async () => {
    const ctx = makeCtx();
    const url = 'https://tw-stock-relay.sgoylo0932.workers.dev/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01';
    const nodes = [createWorkerApp(), createWorkerApp(), createWorkerApp()];

    // 3 isolates x 5 concurrent requests = 15 total requests -> collapses per isolate to at most 3 upstream calls (not 15!)
    const res15 = await Promise.all(
      nodes.flatMap(n => Array.from({ length: 5 }, () => n.fetch(new Request(url), {}, ctx))),
    );
    assert.equal(res15.length, 15);
    assert.equal(upstream, 3, '15 burst requests across 3 isolates collapsed to 3 upstream calls');
  });
});

test('Arch.5 Cache hit NEVER fakes fresh fetchedAt/marketTimestamp, and cache miss on failure NEVER serves stale as ok', async () => {
  let phase = 'ok';
  await withEnvClock(async () => {
    if (phase === 'fail') {
      return mkJsonRes({ error: 'upstream failed' }, 502);
    }
    return mkJsonRes({
      a1: [{ msgArray: [{ a: '0050', f: '90.5', i: '20261218', j: '13:30:00' }] }],
    });
  }, async clock => {
    const ctx = makeCtx();
    const iso = createWorkerApp();
    const navUrl = 'https://tw-stock-relay.sgoylo0932.workers.dev/api/etf-nav';

    const r1 = await iso.fetch(new Request(navUrl), {}, ctx);
    const j1 = await r1.json();
    assert.equal(j1.ok, true);
    assert.equal(r1.headers.get('X-Cache'), 'MISS');
    const origFetchedAt = j1.fetchedAt;
    const origMarketTs = j1.marketTimestamp;

    // 10s later (within 20s TTL): HIT MUST preserve original fetchedAt & marketTimestamp (never rewrite to current clock)
    clock.advance(10_000);
    const r2 = await iso.fetch(new Request(navUrl), {}, ctx);
    const j2 = await r2.json();
    assert.equal(r2.headers.get('X-Cache'), 'HIT');
    assert.equal(j2.fetchedAt, origFetchedAt, 'Cached response MUST keep original fetchedAt');
    assert.equal(j2.marketTimestamp, origMarketTs, 'Cached response MUST keep original marketTimestamp');

    // +15s (past 20s TTL) & upstream fails: MUST return explicit unavailable error, NEVER fake ok with old cache
    clock.advance(15_000);
    phase = 'fail';
    const r3 = await iso.fetch(new Request(navUrl), {}, ctx);
    assert.ok(r3.status === 200 || r3.status === 502, `Expected 200 unavailable or 502, got ${r3.status}`);
    assert.notEqual(r3.headers.get('X-Cache'), 'HIT', 'Failed upstream must not serve stale cache HIT');
    const j3 = await r3.json();
    assert.ok(j3.error);
    assert.equal(j3.ok, false);
    assert.equal(j3.status, 'unavailable');
  });
});

test('Arch.6 Degraded fallback responses cache with TTL<=60s and canonical cacheKey deduplicates /api/etf-detail & /api/watch-news', async () => {
  // 1) /api/kline5m?code=TX fallback (degraded) MUST hit cache instead of 0% HIT
  let txCalls = 0;
  await withEnvClock(async url => {
    txCalls++;
    if (url.includes('mis.taifex.com.tw')) return mkJsonRes({ error: 'blocked' }, 520);
    if (url.includes('ws.api.cnyes.com')) {
      return mkJsonRes({
        data: {
          t: [Math.floor(Date.parse('2026-12-18T13:40:00+08:00') / 1000)],
          o: [38900], h: [38950], l: [38880], c: [38920], v: [1200],
        },
      });
    }
    return mkJsonRes({}, 404);
  }, async () => {
    const iso = createWorkerApp();
    const ctx = makeCtx();
    const url = 'https://tw-stock-relay.sgoylo0932.workers.dev/api/kline5m?code=TX';

    const r1 = await iso.fetch(new Request(url), {}, ctx);
    const j1 = await r1.json();
    assert.equal(r1.headers.get('X-Cache'), 'MISS');
    assert.equal(j1.ok, true);
    assert.equal(j1.status, 'degraded');
    assert.equal(j1.cacheTtlSec, 15, 'Degraded /api/kline5m?code=TX must cache for min(15, 60)=15s');
    const callsAfterFirst = txCalls;

    const r2 = await iso.fetch(new Request(url), {}, ctx);
    assert.equal(r2.headers.get('X-Cache'), 'HIT');
    assert.equal(txCalls, callsAfterFirst, 'Second /api/kline5m?code=TX request must hit L1 cache');
  });

  // 2) /api/etf-detail: sorted/deduped cacheKey + partial failure marked degraded with TTL capped at 60s
  let etfCalls = 0;
  await withEnvClock(async url => {
    etfCalls++;
    if (url.includes('/0050')) {
      return mkJsonRes({
        info: { issuer: '元大投信' },
        latestMarket: { date: '2026-12-18', aum: 450000000000 },
        holdings: { snapshotDate: '2026-12-18', holdings: [] },
        dividends: [],
      });
    }
    return mkJsonRes({ error: 'down' }, 502);
  }, async () => {
    const iso = createWorkerApp();
    const ctx = makeCtx();
    const r1 = await iso.fetch(new Request('https://tw-stock-relay.sgoylo0932.workers.dev/api/etf-detail?codes=0052,0050,0050'), {}, ctx);
    const j1 = await r1.json();
    assert.equal(r1.headers.get('X-Cache'), 'MISS');
    assert.equal(j1.ok, true);
    assert.equal(j1.status, 'degraded', 'Partial failure in /api/etf-detail must be marked degraded');
    assert.equal(j1.cacheTtlSec, 60, 'Degraded /api/etf-detail TTL must be capped at 60s (not 300s)');
    const callsAfterFirst = etfCalls;

    // Reordered codes must hit canonical cacheKey!
    const r2 = await iso.fetch(new Request('https://tw-stock-relay.sgoylo0932.workers.dev/api/etf-detail?codes=0050,0052'), {}, ctx);
    assert.equal(r2.headers.get('X-Cache'), 'HIT');
    assert.equal(etfCalls, callsAfterFirst);
  });

  // 3) /api/watch-news: sorted/deduped cacheKey + partial failure degraded TTL capped at 60s
  let newsCalls = 0;
  await withEnvClock(async url => {
    newsCalls++;
    if (url.includes('q=2330')) {
      return mkJsonRes({ data: { items: [{ title: 'TSMC news', newsId: 123, publishAt: 1797559200 }] } });
    }
    return mkJsonRes({ error: 'down' }, 502);
  }, async () => {
    const iso = createWorkerApp();
    const ctx = makeCtx();
    const r1 = await iso.fetch(new Request('https://tw-stock-relay.sgoylo0932.workers.dev/api/watch-news?codes=2454,2330,2330'), {}, ctx);
    const j1 = await r1.json();
    assert.equal(r1.headers.get('X-Cache'), 'MISS');
    assert.equal(j1.ok, true);
    assert.equal(j1.status, 'degraded');
    assert.equal(j1.cacheTtlSec, 60, 'Degraded /api/watch-news TTL must be capped at 60s (not 180s)');
    const callsAfterFirst = newsCalls;

    const r2 = await iso.fetch(new Request('https://tw-stock-relay.sgoylo0932.workers.dev/api/watch-news?codes=2330,2454'), {}, ctx);
    assert.equal(r2.headers.get('X-Cache'), 'HIT');
    assert.equal(newsCalls, callsAfterFirst);
  });
});

test('Arch.7 Tightened CORS allowlist echoes allowed origins and omits header for disallowed origins even on cache HIT', async () => {
  await withEnvClock(async () => mkJsonRes({
    a1: [{ msgArray: [{ a: '0050', f: '90.5', e: '90.6', i: '20261218', j: '13:30:00' }] }],
  }), async () => {
    const iso = createWorkerApp();
    const ctx = makeCtx();
    const url = 'https://tw-stock-relay.sgoylo0932.workers.dev/api/etf-nav';

    // Allowed origins: GitHub Pages, localhost, 127.0.0.1, null (file://)
    for (const origin of ['https://ohohohya.github.io', 'http://localhost:8000', 'http://127.0.0.1:5500', 'null']) {
      const r = await iso.fetch(new Request(url, { headers: { Origin: origin } }), {}, ctx);
      assert.equal(r.headers.get('Access-Control-Allow-Origin'), origin);
      assert.equal(r.headers.get('Vary'), 'Origin');
    }

    // Disallowed origin MUST NOT receive Access-Control-Allow-Origin even on cache HIT!
    const evilRes = await iso.fetch(new Request(url, { headers: { Origin: 'https://evil.example' } }), {}, ctx);
    assert.equal(evilRes.headers.get('X-Cache'), 'HIT');
    assert.equal(evilRes.headers.get('Access-Control-Allow-Origin'), null);

    // Preflight OPTIONS check
    const optAllowed = await iso.fetch(new Request(url, { method: 'OPTIONS', headers: { Origin: 'https://ohohohya.github.io' } }), {}, ctx);
    assert.equal(optAllowed.status, 204);
    assert.equal(optAllowed.headers.get('Access-Control-Allow-Origin'), 'https://ohohohya.github.io');

    const optEvil = await iso.fetch(new Request(url, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), {}, ctx);
    assert.equal(optEvil.status, 204);
    assert.equal(optEvil.headers.get('Access-Control-Allow-Origin'), null);
  });
});
