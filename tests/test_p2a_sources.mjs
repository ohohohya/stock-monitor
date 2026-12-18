import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FC = require('../frontend/finance_core.js');

function tpMs(isoWithoutTz) {
  return Date.parse(`${isoWithoutTz}+08:00`);
}

test('P2-A.1 Timestamp and date normalization across sec, ms, UTC Z, +08:00, ROC, and date-only guards', () => {
  const expectedMs = tpMs('2026-12-18T13:30:00');
  const expectedSec = Math.floor(expectedMs / 1000);

  assert.equal(FC.normalizeTimestampMs(expectedSec), expectedMs);
  assert.equal(FC.normalizeTimestampMs(expectedMs), expectedMs);
  assert.equal(FC.normalizeTimestampMs('2026-12-18T05:30:00Z'), expectedMs);
  assert.equal(FC.normalizeTimestampMs('2026-12-18T13:30:00+08:00'), expectedMs);
  assert.equal(FC.normalizeTimestampMs('2026-12-18 13:30:00'), expectedMs);
  // Date-only values must NEVER fabricate an intraday timestamp
  assert.equal(FC.normalizeTimestampMs('2026-12-18'), null);
  assert.equal(FC.normalizeTimestampMs('20261218'), null);
  assert.equal(FC.normalizeTimestampMs('invalid-date'), null);

  assert.equal(FC.normalizeDataDate(expectedSec), '2026-12-18');
  assert.equal(FC.normalizeDataDate('20261218'), '2026-12-18');
  assert.equal(FC.normalizeDataDate('115/12/18'), '2026-12-18');
  assert.equal(FC.normalizeDataDate('2026-12-18T22:00:00Z'), '2026-12-19');
});

test('P2-A.2 shouldAcceptMarketUpdate rejects stale quotes, cross-TZ older quotes, and newer-fetched-older-market updates', () => {
  const t1030 = tpMs('2026-12-18T10:30:00');
  const t1025Utc = '2026-12-18T02:25:00Z'; // 10:25:00+08:00
  const t1035Utc = '2026-12-18T02:35:00Z'; // 10:35:00+08:00

  const existing = {
    price: 2135,
    marketTimestamp: t1030,
    fetchedAt: tpMs('2026-12-18T10:30:05'),
    dataDate: '2026-12-18',
  };

  // Newer fetchedAt (11:00) but OLDER marketTimestamp (10:25 UTC -> 10:25 TW) MUST BE REJECTED
  const newerFetchOlderMarket = {
    price: 2120,
    marketTimestamp: t1025Utc,
    fetchedAt: tpMs('2026-12-18T11:00:00'),
    dataDate: '2026-12-18',
  };
  assert.equal(FC.shouldAcceptMarketUpdate(existing, newerFetchOlderMarket), false);

  // Untimestamped incoming must NOT overwrite timestamped existing
  assert.equal(FC.shouldAcceptMarketUpdate(existing, { price: 2125, dataDate: '2026-12-18' }), false);

  // Newer marketTimestamp in different format (ISO UTC Z) is normalized and accepted
  assert.equal(FC.shouldAcceptMarketUpdate(existing, { price: 2140, marketTimestamp: t1035Utc }), true);

  // Earlier day must be rejected even when timestamps absent
  assert.equal(
    FC.shouldAcceptMarketUpdate({ price: 2135, dataDate: '2026-12-18' }, { price: 2100, dataDate: '2026-12-17' }),
    false,
  );
});

test('P2-A.3 Unified 5-state createSourceRecord handles 402/429/500/timeout, fallback, partial failures, and preserves lastSuccessAt', () => {
  const t0 = tpMs('2026-12-18T09:05:00');
  const okRec = FC.createSourceRecord(null, {
    source: 'TradingView Scanner',
    label: '即時報價',
    status: 'ok',
    marketTimestamp: tpMs('2026-12-18T09:04:55'),
    fetchedAt: t0,
    dataDate: '2026-12-18',
    detail: '18/18 檔正常',
  });
  assert.equal(okRec.status, 'ok');
  assert.equal(okRec.ok, true);
  assert.equal(okRec.dataDate, '2026-12-18');
  assert.ok(okRec.lastSuccessAt);
  assert.match(okRec.at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

  // HTTP 402 with fallback success -> degraded, preserves lastSuccessAt without advancing it
  const t1 = tpMs('2026-12-18T09:10:00');
  const deg402 = FC.createSourceRecord(okRec, {
    source: 'FinMind API',
    status: 'degraded',
    fetchedAt: t1,
    httpStatus: 402,
    fallbackSource: 'TWSE 公開端點',
    detail: 'HTTP 402 限額，已切換替代來源',
  });
  assert.equal(deg402.status, 'degraded');
  assert.equal(deg402.ok, false);
  assert.equal(deg402.httpStatus, 402);
  assert.equal(deg402.fallbackSource, 'TWSE 公開端點');
  assert.equal(deg402.lastSuccessAt, okRec.lastSuccessAt);

  // HTTP 429 rate limit -> error
  const err429 = FC.createSourceRecord(okRec, {
    source: 'MyMemory Translate',
    status: 'error',
    fetchedAt: t1,
    httpStatus: 429,
    error: 'HTTP 429 Too Many Requests',
  });
  assert.equal(err429.status, 'error');
  assert.equal(err429.httpStatus, 429);
  assert.equal(err429.lastSuccessAt, okRec.lastSuccessAt);

  // HTTP 500 -> error, and primary + fallback both fail -> error
  const err500 = FC.createSourceRecord(null, {
    source: 'TWSE MIS',
    status: 'error',
    httpStatus: 500,
    fallbackSource: 'Yahoo Relay（同失敗）',
    error: 'HTTP 500 Upstream failure',
  });
  assert.equal(err500.status, 'error');
  assert.equal(err500.lastSuccessAt, null);

  // Timeout + stale vs unavailable states
  const staleRec = FC.createSourceRecord(okRec, {
    source: 'TWSE MIS',
    status: 'stale',
    marketTimestamp: tpMs('2026-12-18T08:40:00'),
    fetchedAt: t1,
    detail: '行情延遲逾門檻',
  });
  assert.equal(staleRec.status, 'stale');
  assert.equal(staleRec.lastSuccessAt, okRec.lastSuccessAt);

  const timeoutUnavail = FC.createSourceRecord(null, {
    source: 'TAIFEX OpenAPI',
    status: 'unavailable',
    fetchedAt: t1,
    error: 'AbortError: timeout 8000ms',
  });
  assert.equal(timeoutUnavail.status, 'unavailable');
  assert.equal(timeoutUnavail.lastSuccessAt, null);
});
