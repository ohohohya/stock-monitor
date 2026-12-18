import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import worker, { resetWorkerState } from '../worker/worker.js';

const require = createRequire(import.meta.url);
const FC = require('../frontend/finance_core.js');

function mkJsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function mkTextRes(text, status = 200) {
  return new Response(String(text), {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

async function withMockEnv(fetchHandler, fn, fixedNowMs = null) {
  const origFetch = globalThis.fetch;
  const origNow = Date.now;
  let curNow = fixedNowMs ?? Date.parse('2026-12-18T10:00:00+08:00');
  const nowCtl = {
    get: () => curNow,
    advance: ms => { curNow += ms; },
    set: ms => { curNow = ms; },
  };
  globalThis.fetch = fetchHandler;
  Date.now = () => curNow;
  resetWorkerState();
  try {
    return await fn(nowCtl);
  } finally {
    resetWorkerState();
    globalThis.fetch = origFetch;
    Date.now = origNow;
  }
}

function callWorker(pathAndQuery, method = 'GET') {
  const req = new Request(`https://worker.test${pathAndQuery}`, { method });
  return worker.fetch(req, {}, { waitUntil() {} });
}

test('P2-B.1 createSourceRecord separates primary lastSuccessAt vs fallbackSuccessAt and respects marketTimeZone', () => {
  const nyTradeUtc = '2026-12-18T22:00:00Z'; // 17:00 EST (Dec 18), 06:00+08 (Dec 19)
  assert.equal(FC.normalizeDataDate(nyTradeUtc, 'America/New_York'), '2026-12-18');
  assert.equal(FC.normalizeDataDate(nyTradeUtc, 'Asia/Taipei'), '2026-12-19');

  const t1 = Date.parse('2026-12-18T09:05:00+08:00');
  const okPrimary = FC.createSourceRecord(null, {
    source: 'FinMind API v4',
    label: 'FinMind 公開額度',
    status: 'ok',
    marketTimeZone: 'Asia/Taipei',
    fetchedAt: t1,
    dataDate: '2026-12-18',
  });
  assert.equal(okPrimary.status, 'ok');
  assert.equal(okPrimary.lastSuccessAt, new Date(t1).toISOString());
  assert.equal(okPrimary.fallbackSuccessAt, null);
  assert.equal(okPrimary.lastEffectiveSuccessAt, new Date(t1).toISOString());
  assert.equal(okPrimary.effectiveSource, 'FinMind API v4');

  // Primary fails (402), fallback (TWSE) succeeds -> degraded:
  // primary lastSuccessAt MUST stay t1, while fallbackSuccessAt & lastEffectiveSuccessAt advance to t2!
  const t2 = Date.parse('2026-12-18T10:15:00+08:00');
  const degradedWithFb = FC.createSourceRecord(okPrimary, {
    source: 'FinMind API v4',
    status: 'degraded',
    fetchedAt: t2,
    httpStatus: 402,
    fallbackSource: '證交所公開端點',
    effectiveData: true,
    error: 'HTTP 402',
  });
  assert.equal(degradedWithFb.status, 'degraded');
  assert.equal(degradedWithFb.lastSuccessAt, okPrimary.lastSuccessAt);
  assert.equal(degradedWithFb.fallbackSuccessAt, new Date(t2).toISOString());
  assert.equal(degradedWithFb.lastEffectiveSuccessAt, new Date(t2).toISOString());
  assert.equal(degradedWithFb.effectiveSource, '證交所公開端點');

  // US market record keeps America/New_York date
  const usRec = FC.createSourceRecord(null, {
    source: 'Yahoo Finance',
    status: 'ok',
    marketTimeZone: 'America/New_York',
    marketTimestamp: nyTradeUtc,
    dataDate: nyTradeUtc,
    fetchedAt: t2,
  });
  assert.equal(usRec.marketTimeZone, 'America/New_York');
  assert.equal(usRec.dataDate, '2026-12-18');
});

test('P2-B.2 /api/finmind handles 200, 402 cooldown, 429 cooldown, 500 bounded retry, timeout, and rejects disallowed dataset', async () => {
  // 200 OK
  let calls = 0;
  await withMockEnv(async url => {
    calls++;
    assert.ok(!url.includes('token='), 'Must never forward or expose token');
    return mkJsonRes({ status: 200, data: [{ date: '2026-12-18', close: 2135 }] });
  }, async () => {
    const res = await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01');
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.status, 'ok');
    assert.equal(j.dataDate, '2026-12-18');
    assert.equal(j.marketTimeZone, 'Asia/Taipei');
    assert.equal(j.data.length, 1);
    assert.equal(calls, 1);

    // Non-whitelisted dataset -> 400
    const bad = await callWorker('/api/finmind?dataset=ArbitrarySecretTable&start_date=2026-12-01');
    assert.equal(bad.status, 400);
  });

  // HTTP 402 -> sets 10m cooldown so subsequent different query short-circuits WITHOUT upstream fetch
  let calls402 = 0;
  await withMockEnv(async () => {
    calls402++;
    return mkJsonRes({ status: 402, msg: 'Requests reach the upper limit' }, 402);
  }, async nowCtl => {
    const r1 = await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01');
    const j1 = await r1.json();
    assert.equal(j1.ok, false);
    assert.equal(j1.status, 'error');
    assert.equal(j1.httpStatus, 402);
    assert.ok(j1.cooldownUntil);
    assert.equal(calls402, 1, '402 must NEVER retry');

    const r2 = await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2454&start_date=2026-12-01');
    const j2 = await r2.json();
    assert.equal(j2.ok, false);
    assert.equal(calls402, 1, 'Cooldown must prevent further upstream calls');

    // After 10m cooldown expires, caller can probe again
    nowCtl.advance(601_000);
    await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2454&start_date=2026-12-01');
    assert.equal(calls402, 2);
  });

  // HTTP 429 -> triggers cooldown, never retried
  let calls429 = 0;
  await withMockEnv(async () => {
    calls429++;
    return mkJsonRes({ status: 429, msg: 'Too Many Requests' }, 429);
  }, async () => {
    const r = await callWorker('/api/finmind?dataset=USStockPrice&data_id=NVDA&start_date=2026-12-01');
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.equal(j.httpStatus, 429);
    assert.equal(j.marketTimeZone, 'America/New_York');
    assert.equal(calls429, 1);
  });

  // HTTP 500 -> bounded 1 retry (total 2 calls), error not cached
  let calls500 = 0;
  await withMockEnv(async () => {
    calls500++;
    return mkJsonRes({ error: 'internal error' }, 500);
  }, async () => {
    const r1 = await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01');
    const j1 = await r1.json();
    assert.equal(j1.ok, false);
    assert.equal(j1.httpStatus, 500);
    assert.equal(calls500, 2);

    // Not cached, so next call tries again
    await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01');
    assert.equal(calls500, 4);
  });

  // Timeout (AbortError) -> 504 error
  await withMockEnv(async () => {
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    throw err;
  }, async () => {
    const r = await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01');
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.equal(j.httpStatus, 504);
    assert.equal(j.status, 'error');
  });
});

test('P2-B.3 /api/finmind deduplicates reordered params, concurrent requests, and refreshes on cache expiry', async () => {
  let upstream = 0;
  await withMockEnv(async () => {
    upstream++;
    await new Promise(r => setTimeout(r, 15));
    return mkJsonRes({ status: 200, data: [{ date: '2026-12-18', close: 2130 + upstream }] });
  }, async nowCtl => {
    // 5 concurrent requests with reordered params & ignored token -> single upstream call!
    const responses = await Promise.all([
      callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01'),
      callWorker('/api/finmind?start_date=2026-12-01&data_id=2330&dataset=TaiwanStockPrice'),
      callWorker('/api/finmind?dataset=TaiwanStockPrice&start_date=2026-12-01&data_id=2330&token=ignore_me'),
      callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01'),
      callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01'),
    ]);
    assert.equal(upstream, 1, 'Concurrent identical requests must collapse to 1 upstream call');
    for (const r of responses) {
      const j = await r.json();
      assert.equal(j.ok, true);
      assert.equal(j.data[0].close, 2131);
    }

    // Within 1800s TTL -> hits cache
    nowCtl.advance(900_000);
    const cachedRes = await (await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01')).json();
    assert.equal(upstream, 1);
    assert.equal(cachedRes.data[0].close, 2131);

    // Past 1800s TTL -> re-fetches upstream
    nowCtl.advance(905_000);
    const freshRes = await (await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01')).json();
    assert.equal(upstream, 2);
    assert.equal(freshRes.data[0].close, 2132);
  });
});

test('P2-B.4 /api/translate deduplicates identical/whitespace-variant text, caches 24h, and backs off on 429/timeout', async () => {
  let upstream = 0;
  await withMockEnv(async () => {
    upstream++;
    await new Promise(r => setTimeout(r, 10));
    return mkJsonRes({
      responseStatus: 200,
      responseData: { translatedText: '聯準會維持利率不變' },
    });
  }, async () => {
    const [r1, r2, r3] = await Promise.all([
      callWorker('/api/translate?q=Fed%20holds%20rates%20steady'),
      callWorker('/api/translate?q=Fed%20%20holds%20%20rates%20steady%20'),
      callWorker('/api/translate?q=Fed%20holds%20rates%20steady'),
    ]);
    assert.equal(upstream, 1, 'Identical / whitespace-normalized concurrent translations must share 1 fetch');
    assert.equal((await r1.json()).translatedText, '聯準會維持利率不變');
    assert.equal((await r2.json()).translatedText, '聯準會維持利率不變');
    assert.equal((await r3.json()).translatedText, '聯準會維持利率不變');
  });

  // 429 triggers exponential backoff cooldown and does not cache error
  let upstream429 = 0;
  await withMockEnv(async () => {
    upstream429++;
    return mkJsonRes({ responseStatus: 429, responseData: { translatedText: 'MYMEMORY WARNING: QUOTA EXCEEDED' } }, 200);
  }, async nowCtl => {
    const r1 = await (await callWorker('/api/translate?q=Chip%20export%20rules')).json();
    assert.equal(r1.ok, false);
    assert.equal(r1.httpStatus, 429);
    assert.equal(r1.translatedText, null);
    assert.equal(upstream429, 1);

    // Different phrase during 60s backoff -> skipped cleanly without calling MyMemory
    const r2 = await (await callWorker('/api/translate?q=Oil%20prices%20surge')).json();
    assert.equal(r2.ok, false);
    assert.equal(r2.httpStatus, 429);
    assert.equal(upstream429, 1);

    // After 60s backoff, retries once; if still 429, backoff doubles to 120s
    nowCtl.advance(61_000);
    await callWorker('/api/translate?q=Oil%20prices%20surge');
    assert.equal(upstream429, 2);

    nowCtl.advance(70_000); // 70s < 120s -> still backed off!
    await callWorker('/api/translate?q=Gold%20hits%20high');
    assert.equal(upstream429, 2);
  });
});

test('P2-B.5 & P2-B.6 Primary fail + fallback success vs both primary and fallback fail', async () => {
  // Primary (TAIFEX MIS) fails, fallback (TAIFEX OpenAPI) succeeds -> degraded
  await withMockEnv(async url => {
    if (url.includes('mis.taifex.com.tw')) return mkTextRes('Server Error', 502);
    if (url.includes('openapi.taifex.com.tw/v1/DailyMarketReportFut')) {
      return mkJsonRes([{
        Date: '20261218',
        Contract: 'TX',
        'ContractMonth(Week)': '202701',
        TradingSession: '一般',
        Open: '38800',
        High: '39050',
        Low: '38750',
        Last: '38980',
        Change: '+180',
        '%': '0.46%',
        Volume: '92000',
      }]);
    }
    return mkTextRes('not mocked', 404);
  }, async () => {
    const res = await callWorker('/api/tx-day?contract=TXFA7');
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.found, true);
    assert.equal(j.status, 'degraded');
    assert.equal(j.sourceTier, 'fallback');
    assert.equal(j.fallbackSource, '期交所 OpenAPI');
    assert.equal(j.close, 38980);
  }, Date.parse('2026-12-18T14:00:00+08:00'));

  // Primary (Cnyes TPEX OHLC) fails, fallback (TWSE MIS close-only) succeeds -> degraded + close-only
  await withMockEnv(async url => {
    if (url.includes('ws.api.cnyes.com')) return mkTextRes('blocked', 503);
    if (url.includes('mis.twse.com.tw/stock/api/getChartOhlcStatis.jsp')) {
      const tMs = Date.parse('2026-12-18T09:05:00+08:00');
      return mkJsonRes({ ohlcArray: [{ t: tMs, c: '299.45', s: '1200' }] });
    }
    return mkTextRes('not mocked', 404);
  }, async () => {
    const j = await (await callWorker('/api/kline5m?code=TPEX')).json();
    assert.equal(j.ok, true);
    assert.equal(j.status, 'degraded');
    assert.equal(j.sourceTier, 'fallback');
    assert.equal(j.ohlcMode, 'close-only');
    assert.equal(j.bars[0][1], null);
    assert.equal(j.bars[0][4], 299.45);
  });

  // Primary AND fallback BOTH fail on /api/tx-day -> unavailable and NOT cached
  let txBothCalls = 0;
  await withMockEnv(async () => {
    txBothCalls++;
    return mkTextRes('upstream down', 502);
  }, async () => {
    const j1 = await (await callWorker('/api/tx-day')).json();
    assert.equal(j1.ok, false);
    assert.equal(j1.found, false);
    assert.equal(j1.status, 'unavailable');
    assert.equal(j1.sourceTier, 'unavailable');
    assert.equal(j1.cacheTtlSec, 0);

    await callWorker('/api/tx-day');
    assert.ok(txBothCalls >= 4, 'Failed responses must NOT be cached');
  });

  // Primary AND fallback BOTH fail on /api/flash -> error (not cached)
  await withMockEnv(async () => mkTextRes('down', 502), async () => {
    const j = await (await callWorker('/api/flash')).json();
    assert.equal(j.ok, false);
    assert.equal(j.status, 'error');
    assert.equal(j.sourceTier, 'unavailable');
  });
});

test('P2-B.7 & P2-B.8 Concurrent dedup & cache expiration on /api/etf-nav', async () => {
  let upstream = 0;
  await withMockEnv(async () => {
    upstream++;
    await new Promise(r => setTimeout(r, 15));
    return mkJsonRes({
      a1: [{
        msgArray: [{ a: '0050', f: String(90 + upstream), g: '0.1', e: '91', h: '89.5', c: '1000', d: '0', i: '20261218', j: '13:30:00' }],
      }],
    });
  }, async nowCtl => {
    const resList = await Promise.all([
      callWorker('/api/etf-nav'),
      callWorker('/api/etf-nav'),
      callWorker('/api/etf-nav'),
      callWorker('/api/etf-nav'),
      callWorker('/api/etf-nav'),
    ]);
    assert.equal(upstream, 1, '5 concurrent /api/etf-nav calls must hit upstream once');
    const j0 = await resList[0].json();
    assert.equal(j0.map['0050'].nav, 91);

    // Within 20s TTL -> cached
    nowCtl.advance(10_000);
    const jCached = await (await callWorker('/api/etf-nav')).json();
    assert.equal(upstream, 1);
    assert.equal(jCached.map['0050'].nav, 91);

    // After 20s TTL -> expired and re-fetched
    nowCtl.advance(15_000);
    const jFresh = await (await callWorker('/api/etf-nav')).json();
    assert.equal(upstream, 2);
    assert.equal(jFresh.map['0050'].nav, 92);
  });
});

test('P2-B.9 & P2-B.10 Worker strict route whitelist, error statuses, and US vs TW marketTimeZone on /api/daily-bars', async () => {
  await withMockEnv(async url => {
    if (url.includes('NVDA')) {
      return mkJsonRes({
        chart: {
          result: [{
            meta: { exchangeTimezoneName: 'America/New_York' },
            // 2026-12-18T21:00:00Z = 16:00 EST (Dec 18) vs 05:00 Taipei (Dec 19)!
            timestamp: [Math.floor(Date.parse('2026-12-18T21:00:00Z') / 1000)],
            indicators: { quote: [{ open: [130], high: [135], low: [129], close: [134], volume: [50000000] }] },
          }],
        },
      });
    }
    return mkTextRes('not mocked', 404);
  }, async () => {
    // Disallowed route / proxy attempts
    const r404 = await callWorker('/api/proxy?url=https://evil.example');
    assert.equal(r404.status, 404);

    const r405 = await callWorker('/api/etf-nav', 'POST');
    assert.equal(r405.status, 405);

    const rBadDaily = await callWorker('/api/daily-bars?code=bad$sym');
    assert.equal(rBadDaily.status, 400);

    // NVDA bar date MUST be 2026-12-18 (America/New_York), NOT 2026-12-19 (Asia/Taipei)!
    const nvda = await (await callWorker('/api/daily-bars?code=NVDA')).json();
    assert.equal(nvda.ok, true);
    assert.equal(nvda.marketTimeZone, 'America/New_York');
    assert.equal(nvda.dataDate, '2026-12-18');
    assert.equal(nvda.bars[0][0], '2026-12-18');
  });
});
