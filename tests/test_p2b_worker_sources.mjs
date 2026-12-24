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

function callWorker(pathAndQuery, method = 'GET', env = {}, headers = {}, body = undefined) {
  const init = { method, headers };
  if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
  const req = new Request(`https://worker.test${pathAndQuery}`, init);
  return worker.fetch(req, env, { waitUntil() {} });
}

function encodeBig5TestStr(str) {
  const tokens = {
    '臺股期貨': [187, 79, 170, 209, 180, 193, 179, 102],
    '外資': [165, 126, 184, 234],
    '一般': [164, 64, 175, 235],
  };
  const bytes = [];
  for (let i = 0; i < str.length; ) {
    let matched = false;
    for (const [k, arr] of Object.entries(tokens)) {
      if (str.startsWith(k, i)) {
        bytes.push(...arr);
        i += k.length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      bytes.push(str.charCodeAt(i) & 0xff);
      i += 1;
    }
  }
  return new Uint8Array(bytes);
}

function mkBig5Res(str, status = 200) {
  return new Response(encodeBig5TestStr(str), {
    status,
    headers: { 'Content-Type': 'text/csv; charset=big5' },
  });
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
  await withMockEnv(async url => {
    if (url.includes('mymemory')) upstream429++;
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
  // Primary (TAIFEX MIS) fails, fallback 1 (TAIFEX futDataDown CSV) succeeds -> degraded
  await withMockEnv(async url => {
    if (url.includes('mis.taifex.com.tw')) return mkTextRes('Server Error', 520);
    if (url.includes('www.taifex.com.tw/cht/3/futDataDown')) {
      const csv = [
        'Date,Contract,Month,Open,High,Low,Close,Change,Pct,Volume,Settle,OI,Bid,Ask,HMax,HMin,Halt,Session,SpreadVol',
        '2026/12/18,TX,202701  ,38800,39050,38750,38980,+180,0.46%,92000,38980,85000,38979,38981,40000,25000,,一般,,',
      ].join('\n');
      return mkBig5Res(csv);
    }
    return mkTextRes('not mocked', 404);
  }, async () => {
    // Invalid contract format -> 400
    const bad = await callWorker('/api/tx-day?contract=bad$sym');
    assert.equal(bad.status, 400);

    const res = await callWorker('/api/tx-day?contract=TXFA7');
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.found, true);
    assert.equal(j.status, 'degraded');
    assert.equal(j.sourceTier, 'fallback');
    assert.equal(j.fallbackSource, '期交所 futDataDown');
    assert.equal(j.close, 38980);
    assert.equal(j.date, '2026-12-18');
  }, Date.parse('2026-12-18T14:00:00+08:00'));

  // Primary (MIS) + fallback 1 (futDataDown) fail -> fallback 2 (Cnyes data.quote) succeeds
  await withMockEnv(async url => {
    if (url.includes('mis.taifex.com.tw')) return mkTextRes('Blocked', 520);
    if (url.includes('futDataDown')) return mkTextRes('<html>error</html>', 200);
    if (url.includes('ws.api.cnyes.com')) {
      return mkJsonRes({
        data: {
          t: [Math.floor(Date.parse('2026-12-18T13:45:00+08:00') / 1000)],
          o: [38810],
          quote: { '6': 38990, '11': 190, '12': 39060, '13': 38740, '21': 38800, '56': 0.49, '800001': 93000 },
        },
      });
    }
    return mkTextRes('not mocked', 404);
  }, async () => {
    const j = await (await callWorker('/api/tx-day?contract=TXFA7')).json();
    assert.equal(j.ok, true);
    assert.equal(j.found, true);
    assert.equal(j.status, 'degraded');
    assert.equal(j.fallbackSource, '鉅亨網 TWF:TXF:FUTURES');
    assert.equal(j.close, 38990);
    assert.equal(j.ref_price, 38800);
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
    assert.equal(j0.map['0050'].marketPrice, 91);
    assert.equal(j0.map['0050'].tradePrice, 91);
    assert.equal(j0.map['0050'].navTime, '13:30:00');
    assert.equal(j0.map['0050'].time, '13:30:00');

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

test('P0.1 DOMException AbortError readonly .code does not crash fetchWithTimeout and restores retry/backoff', async () => {
  let fmCalls = 0;
  await withMockEnv(async () => {
    fmCalls++;
    throw new DOMException('The operation was aborted.', 'AbortError');
  }, async () => {
    const res = await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-01');
    const j = await res.json();
    assert.equal(res.status, 200);
    assert.equal(j.ok, false);
    assert.equal(j.httpStatus, 504);
    assert.equal(j.status, 'error');
    assert.equal(fmCalls, 2, 'DOMException AbortError must cleanly convert to 504 and retry once');
  });

  let trCalls = 0;
  await withMockEnv(async url => {
    if (url.includes('mymemory')) trCalls++;
    throw new DOMException('The operation was aborted.', 'AbortError');
  }, async () => {
    const j1 = await (await callWorker('/api/translate?q=Rate%20cut%20ahead')).json();
    assert.equal(j1.httpStatus, 504);
    assert.ok(j1.cooldownUntil, 'DOMException timeout must activate translate backoff cooldown');
    assert.equal(trCalls, 1);

    const j2 = await (await callWorker('/api/translate?q=Another%20headline')).json();
    assert.equal(j2.httpStatus, 429);
    assert.equal(trCalls, 1, 'Subsequent call during timeout backoff must short-circuit');
  });
});

test('P0.4 /api/foreign-oi uses 30-day window, skips Lunar New Year via isTwTradingDay, and returns full history', async () => {
  let capturedBody = '';
  await withMockEnv(async (url, opts) => {
    if (url.includes('futContractsDateDown')) {
      capturedBody = String(opts?.body || '');
      const csv = [
        'Date,Contract,Trader,LVol,LAmt,SVol,SAmt,NVol,NAmt,LOI,LOIAmt,SOI,SOIAmt,NetOI,NetOIAmt',
        '2026/02/09,臺股期貨,外資,1,1,1,1,0,0,10,10,20,20,-31000,0',
        '2026/02/10,臺股期貨,外資,1,1,1,1,0,0,10,10,20,20,-32500,0',
        '2026/02/11,臺股期貨,外資,1,1,1,1,0,0,10,10,20,20,-34200,0',
      ].join('\n');
      return mkBig5Res(csv);
    }
    return mkJsonRes([]);
  }, async () => {
    const j = await (await callWorker('/api/foreign-oi')).json();
    assert.equal(j.ok, true);
    assert.equal(j.date, '2026-02-11');
    assert.equal(j.net, -34200);
    assert.ok(Array.isArray(j.history));
    assert.equal(j.history.length, 3);
    assert.deepEqual(j.history[0], { date: '2026-02-09', net: -31000 });
    assert.deepEqual(j.history[2], { date: '2026-02-11', net: -34200 });
    const sp = new URLSearchParams(capturedBody);
    assert.equal(sp.get('queryEndDate'), '2026/02/11', 'Must jump over 2026-02-12..02-20 Lunar New Year holidays');
    assert.equal(sp.get('queryStartDate'), '2026/01/12', 'Must query 30-day window');
  }, Date.parse('2026-02-21T10:00:00+08:00'));
});

test('P0.5 /api/tpex-sector falls back to r.jina.ai when direct TPEX is blocked/timed out', async () => {
  let directWebCalled = false;
  await withMockEnv(async url => {
    if (url.startsWith('https://www.tpex.org.tw/www/')) {
      directWebCalled = true;
      return mkTextRes('should skip', 504);
    }
    if (url.startsWith('https://www.tpex.org.tw/openapi/')) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    if (url.includes('r.jina.ai/https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading')) {
      const payload = JSON.stringify([{
        Date: '1151218',
        SecuritiesCompanyCode: '5274',
        'ForeignInvestorsInclude MainlandAreaInvestors-Difference': '5000',
        'SecuritiesInvestmentTrustCompanies-Difference': '2000',
        'Dealers-Difference': '-1000',
      }]);
      return mkTextRes(`Title: TPEX\nMarkdown Content:\n${payload}`);
    }
    if (url.includes('r.jina.ai/https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes')) {
      const payload = JSON.stringify([{
        Date: '1151218',
        SecuritiesCompanyCode: '5274',
        Open: '4100',
        High: '4200',
        Low: '4050',
        Close: '4180',
        TradingShares: '321000',
      }]);
      return mkTextRes(payload);
    }
    return mkTextRes('not mocked', 404);
  }, async () => {
    const j = await (await callWorker('/api/tpex-sector?date=2026-12-18')).json();
    assert.equal(j.ok, true);
    assert.equal(j.status, 'degraded');
    assert.equal(j.sourceTier, 'fallback');
    assert.equal(j.close['5274'], 4180);
    assert.deepEqual(j.shares['5274'], [5000, 2000, -1000]);
    assert.deepEqual(j.lots['5274'], [5, 2, -1]);
    assert.equal(directWebCalled, false, 'Must skip direct tpex-www when direct OpenAPI timed out');
  });
});

test('P0.6 /api/translate triggers backoff on HTTP 403, falls back to Google gtx, and appends optional MYMEMORY_EMAIL', async () => {
  let calls403 = 0;
  await withMockEnv(async url => {
    if (url.includes('mymemory')) calls403++;
    return mkTextRes('Forbidden', 403);
  }, async () => {
    const j1 = await (await callWorker('/api/translate?q=US%20CPI%20cools')).json();
    assert.equal(j1.ok, false);
    assert.equal(j1.httpStatus, 403);
    assert.ok(j1.cooldownUntil, 'HTTP 403 must trigger backoff cooldown');
    assert.equal(calls403, 1);

    const j2 = await (await callWorker('/api/translate?q=Second%20news%20item')).json();
    assert.equal(j2.ok, false);
    assert.equal(j2.httpStatus, 429);
    assert.equal(calls403, 1, '403 cooldown must prevent spamming MyMemory');
  });

  // MyMemory 403 -> Google Translate gtx fallback succeeds and caches degraded response
  let mmHits = 0, gtxHits = 0;
  await withMockEnv(async url => {
    if (url.includes('mymemory')) { mmHits++; return mkTextRes('Forbidden', 403); }
    if (url.includes('translate.googleapis.com')) {
      gtxHits++;
      return mkJsonRes([[['美國通膨降溫', 'US CPI cools', null, null, 10]], null, 'en']);
    }
    return mkTextRes('Not Found', 404);
  }, async () => {
    const j = await (await callWorker('/api/translate?q=US%20CPI%20cools')).json();
    assert.equal(j.ok, true);
    assert.equal(j.status, 'degraded');
    assert.equal(j.sourceTier, 'fallback');
    assert.equal(j.translatedText, '美國通膨降溫');
    assert.equal(mmHits, 1);
    assert.equal(gtxHits, 1);
  });

  let seenUrl = '';
  await withMockEnv(async url => {
    seenUrl = url;
    return mkJsonRes({ responseStatus: 200, responseData: { translatedText: '美國通膨降溫' } });
  }, async () => {
    const j = await (await callWorker('/api/translate?q=US%20CPI%20cools', 'GET', { MYMEMORY_EMAIL: 'ops@example.com' })).json();
    assert.equal(j.ok, true);
    assert.ok(seenUrl.includes('de=ops%40example.com'), 'Must forward MYMEMORY_EMAIL as &de=');
  });
});

test('P1.1 /api/kline5m .TW -> .TWO fallback, /api/finmind token & empty data no-cache, /api/etf-detail aumYi 2 decimals', async () => {
  // /api/kline5m .TW fails -> auto fallback .TWO
  await withMockEnv(async url => {
    if (url.includes('5274.TW?')) return mkJsonRes({ chart: { result: null } }, 404);
    if (url.includes('5274.TWO?')) {
      return mkJsonRes({
        chart: {
          result: [{
            meta: { exchangeTimezoneName: 'Asia/Taipei' },
            timestamp: [Math.floor(Date.parse('2026-12-18T09:05:00+08:00') / 1000)],
            indicators: { quote: [{ open: [4100], high: [4150], low: [4090], close: [4140], volume: [100] }] },
          }],
        },
      });
    }
    return mkTextRes('not mocked', 404);
  }, async () => {
    const j = await (await callWorker('/api/kline5m?code=5274')).json();
    assert.equal(j.ok, true);
    assert.equal(j.status, 'degraded');
    assert.equal(j.fallbackSource, '5274.TWO');
    assert.equal(j.bars.length, 1);
    assert.equal(j.bars[0][4], 4140);
  });

  // /api/finmind optional FINMIND_TOKEN + empty data:[] must NOT be cached for 30m
  let fmUrls = [];
  await withMockEnv(async url => {
    fmUrls.push(url);
    return mkJsonRes({ status: 200, data: [] });
  }, async () => {
    const r1 = await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-18', 'GET', { FINMIND_TOKEN: 'secret_tok_999' });
    const j1 = await r1.json();
    assert.equal(j1.ok, true);
    assert.equal(j1.data.length, 0);
    assert.equal(j1.cacheTtlSec, 0, 'Empty FinMind data:[] must not be cached for 30m');
    assert.equal(j1.cachePersistent, false);
    assert.ok(fmUrls[0].includes('token=secret_tok_999'), 'Must attach env.FINMIND_TOKEN to upstream request');
    assert.ok(!JSON.stringify(j1).includes('secret_tok_999'), 'Must never leak FINMIND_TOKEN in response');

    await callWorker('/api/finmind?dataset=TaiwanStockPrice&data_id=2330&start_date=2026-12-18', 'GET', { FINMIND_TOKEN: 'secret_tok_999' });
    assert.equal(fmUrls.length, 2, 'Empty data:[] must not be served from cache');
  });

  // /api/etf-detail aumYi rounded to 2 decimal places
  await withMockEnv(async () => mkJsonRes({
    info: { issuer: '元大投信' },
    latestMarket: { date: '2026-12-18', aum: 123456789000, beneficiaries: 500000 },
    holdings: { snapshotDate: '2026-12-18', holdings: [] },
    dividends: [],
  }), async () => {
    const j = await (await callWorker('/api/etf-detail?codes=0050')).json();
    assert.equal(j.ok, true);
    assert.equal(j.map['0050'].aumYi, 1234.57);
  });
});

test('P1.2 POST /api/sentiment uses Workers AI, caches per headline, handles quota fallback, and keeps 405 elsewhere', async () => {
  let aiCalls = 0;
  const mockAi = {
    async run(_model, _input) {
      aiCalls++;
      return {
        response: JSON.stringify([
          { i: 0, s: 'bearish', r: '降息延後' },
          { i: 1, s: 'bullish', r: 'AI 擴產' },
        ]),
      };
    },
  };
  await withMockEnv(async () => mkTextRes('unused', 404), async () => {
    const items = [
      { key: 'k1', text: '聯準會放棄降息' },
      { key: 'k2', text: '輝達宣布擴大 AI 晶片產能' },
    ];
    const r1 = await callWorker('/api/sentiment', 'POST', { AI: mockAi }, { 'Content-Type': 'application/json' }, { items });
    const j1 = await r1.json();
    assert.equal(r1.status, 200);
    assert.equal(j1.ok, true);
    assert.equal(j1.results.k1.sentiment, 'bearish');
    assert.equal(j1.results.k2.sentiment, 'bullish');
    assert.equal(aiCalls, 1);

    // Second request with same keys must hit per-headline cache (0 AI calls)
    const r2 = await callWorker('/api/sentiment', 'POST', { AI: mockAi }, { 'Content-Type': 'application/json' }, { items });
    const j2 = await r2.json();
    assert.equal(j2.ok, true);
    assert.equal(j2.source, 'Workers AI (cache)');
    assert.equal(aiCalls, 1);

    // POST on other routes must still return 405
    const r405 = await callWorker('/api/flash', 'POST', { AI: mockAi });
    assert.equal(r405.status, 405);
  });

  // Quota error triggers cooldown cleanly without throwing
  let failCalls = 0;
  const failingAi = {
    async run() {
      failCalls++;
      throw new Error('Daily free neuron limit exceeded');
    },
  };
  await withMockEnv(async () => mkTextRes('unused', 404), async () => {
    const r1 = await callWorker('/api/sentiment', 'POST', { AI: failingAi }, { 'Content-Type': 'application/json' }, { items: [{ key: 'k3', text: 'Oil surges' }] });
    const j1 = await r1.json();
    assert.equal(j1.ok, false);
    assert.ok(j1.cooldownUntil, 'AI failure must activate cooldown');
    const callsAfter1 = failCalls;
    const r2 = await callWorker('/api/sentiment', 'POST', { AI: failingAi }, { 'Content-Type': 'application/json' }, { items: [{ key: 'k4', text: 'Gold rises' }] });
    const j2 = await r2.json();
    assert.equal(j2.ok, false);
    assert.equal(j2.httpStatus, 429);
    assert.equal(failCalls, callsAfter1, 'Cooldown must prevent hammering Workers AI');
  });
});

test('P2-B.11 /api/tw-quotes parses TWSE MIS live quotes, ignores closing-auction "-", and /api/tx-day supports night session', async () => {
  const seenUrls = [];
  const seenBodies = [];
  await withMockEnv(async (url, init) => {
    seenUrls.push(String(url));
    if (String(url).includes('mis.twse.com.tw/stock/api/getStockInfo.jsp')) {
      return mkJsonRes({
        rtcode: '0000',
        msgArray: [
          { c: 't00', z: '38031.67', y: '37271.13', o: '37460.48', h: '38215.63', l: '37460.48', v: '-', d: '20261224', t: '13:24:10', tlong: '1798089850000' },
          { c: '2330', z: '2120.0000', y: '2065.0000', o: '2100.0000', h: '2140.0000', l: '2095.0000', v: '11739', d: '20261224', t: '13:24:05', tlong: '1798089845000' },
          { c: '0050', z: '-', y: '87.0500', o: '88.7000', h: '89.7000', l: '88.2000', v: '69914', d: '20261224', t: '13:26:00', tlong: '1798089960000' },
          { c: 'o00', z: '290.09', y: '289.94', o: '290.96', h: '293.91', l: '286.76', v: '-', d: '20261224', t: '13:24:10', tlong: '1798089850000' },
        ],
      });
    }
    if (String(url).includes('mis.taifex.com.tw/futures/api/getQuoteList')) {
      seenBodies.push(JSON.parse(init?.body || '{}'));
      return mkJsonRes({
        RtData: {
          QuoteList: [
            {
              SymbolID: 'TXFA7-F', CLastPrice: '38200', CRefPrice: '38000',
              COpenPrice: '38050', CHighPrice: '38250', CLowPrice: '37980',
              CTotalVolume: '42000', CDate: '20261224', CTime: '152010',
            },
          ],
        },
      });
    }
    return mkTextRes('not found', 404);
  }, async () => {
    const rTw = await callWorker('/api/tw-quotes?codes=TAIEX,OTC,2330,0050');
    const jTw = await rTw.json();
    assert.equal(jTw.ok, true);
    assert.equal(jTw.count, 3, 'Closing-auction z="-" (0050) must be safely skipped');
    assert.equal(jTw.quotes.TAIEX.close, 38031.67);
    assert.equal(jTw.quotes.TAIEX.volume, null);
    assert.equal(jTw.quotes['2330'].close, 2120);
    assert.equal(jTw.quotes['2330'].volume, 11739000);
    assert.equal(jTw.quotes['2330'].source, '證交所 MIS');
    assert.equal(jTw.quotes.OTC.close, 290.09);
    assert.equal(jTw.quotes['0050'], undefined);

    const rNight = await callWorker('/api/tx-day?contract=TXFA7&session=night');
    const jNight = await rNight.json();
    assert.equal(jNight.ok, true);
    assert.equal(jNight.found, true);
    assert.equal(jNight.close, 38200);
    assert.equal(jNight.source, '期交所夜盤（MIS）');
    assert.equal(seenBodies[0]?.MarketType, '1', 'Night session must query TAIFEX MarketType=1');
  });
});
