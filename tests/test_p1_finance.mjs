import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FC = require('../frontend/finance_core.js');
const REAL_CAL = JSON.parse(fs.readFileSync(new URL('../data/tw_calendar.json', import.meta.url), 'utf8'));

function tpMs(isoWithoutTz) {
  return Date.parse(`${isoWithoutTz}+08:00`);
}

function approx(actual, expected, tol = 1e-6, msg = '') {
  assert.ok(actual != null && Number.isFinite(actual), `${msg} expected finite number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tol, `${msg} expected ${expected} ± ${tol}, got ${actual}`);
}

/* ---------- P1-A: ETF NAV & Premium Calculation + Timestamp Consistency ---------- */
test('P1-A. computeEtfPremium verifies formula sign, live/delayed/snapshot/stale status, and time mismatch guards', () => {
  const sesOpen = FC.sessionInfo(tpMs('2026-12-18T10:30:00'), REAL_CAL);
  const sesClosed = FC.sessionInfo(tpMs('2026-12-18T22:20:00'), REAL_CAL);

  // 1. Intraday LIVE positive premium: (91.35 - 90.00) / 90.00 * 100 = +1.5%
  const livePos = FC.computeEtfPremium({
    price: 91.35,
    priceTimestamp: tpMs('2026-12-18T10:29:30'),
    priceDate: '2026-12-18',
    etfNav: { nav: 90.0, date: '20261218', time: '10:29:00' },
    fetchedAt: tpMs('2026-12-18T10:30:00'),
    session: sesOpen,
    lastTradingDate: '2026-12-18',
    fromRelay: true,
  });
  assert.equal(livePos.navStatus, 'LIVE');
  assert.equal(livePos.timeSyncStatus, 'SYNCED');
  assert.equal(livePos.canShowLivePremium, true);
  assert.equal(livePos.isDisplayable, true);
  approx(livePos.premiumPct, 1.5);

  // 2. Intraday DELAYED negative discount: (89.10 - 90.00) / 90.00 * 100 = -1.0% (age = 600s)
  const delayedNeg = FC.computeEtfPremium({
    price: 89.1,
    priceTimestamp: tpMs('2026-12-18T10:29:00'),
    priceDate: '2026-12-18',
    etfNav: { nav: 90.0, date: '2026-12-18', time: '10:20:00' },
    fetchedAt: tpMs('2026-12-18T10:30:00'),
    session: sesOpen,
    lastTradingDate: '2026-12-18',
    fromRelay: true,
  });
  assert.equal(delayedNeg.navStatus, 'DELAYED');
  assert.equal(delayedNeg.canShowLivePremium, false);
  assert.equal(delayedNeg.isDisplayable, true);
  approx(delayedNeg.premiumPct, -1.0);

  // 3. Intraday STALE (> 15 min) must suppress displayable premium
  const staleIntraday = FC.computeEtfPremium({
    price: 91.35,
    priceTimestamp: tpMs('2026-12-18T10:29:00'),
    priceDate: '2026-12-18',
    etfNav: { nav: 90.0, date: '2026-12-18', time: '10:00:00' },
    fetchedAt: tpMs('2026-12-18T10:30:00'),
    session: sesOpen,
    lastTradingDate: '2026-12-18',
    fromRelay: true,
  });
  assert.equal(staleIntraday.navStatus, 'STALE');
  assert.equal(staleIntraday.isDisplayable, false);
  assert.equal(staleIntraday.premiumPct, null);

  // 4. After-hours SNAPSHOT (e.g. 0052 issuer 17:05:00 NAV vs 13:30 close on same trading date)
  const snapAfter = FC.computeEtfPremium({
    price: 52.5,
    priceTimestamp: tpMs('2026-12-18T13:30:00'),
    priceDate: '2026-12-18',
    etfNav: { nav: 52.72, date: '20261218', time: '17:05:00' },
    fetchedAt: tpMs('2026-12-18T22:20:00'),
    session: sesClosed,
    lastTradingDate: '2026-12-18',
    fromRelay: true,
  });
  assert.equal(snapAfter.navStatus, 'SNAPSHOT');
  assert.equal(snapAfter.timeSyncStatus, 'SYNCED');
  assert.equal(snapAfter.canShowLivePremium, false);
  assert.equal(snapAfter.isDisplayable, true);
  approx(snapAfter.premiumPct, ((52.5 - 52.72) / 52.72) * 100);

  // 5. Date mismatch must block fake live/closing premium
  const dateMismatch = FC.computeEtfPremium({
    price: 91.35,
    priceTimestamp: tpMs('2026-12-18T13:30:00'),
    priceDate: '2026-12-18',
    etfNav: { nav: 90.0, date: '2026-12-17', time: '13:30:00' },
    fetchedAt: tpMs('2026-12-18T22:20:00'),
    session: sesClosed,
    lastTradingDate: '2026-12-18',
    fromRelay: false,
  });
  assert.equal(dateMismatch.timeSyncStatus, 'DATE_MISMATCH');
  assert.equal(dateMismatch.isDisplayable, false);
  assert.equal(dateMismatch.premiumPct, null);

  // 6. Intraday time skew (> 15 min between price and NAV timestamps) must block displayable premium
  const timeSkew = FC.computeEtfPremium({
    price: 91.35,
    priceTimestamp: tpMs('2026-12-18T09:40:00'),
    priceDate: '2026-12-18',
    etfNav: { nav: 90.0, date: '2026-12-18', time: '10:05:00' },
    fetchedAt: tpMs('2026-12-18T10:10:00'),
    session: sesOpen,
    lastTradingDate: '2026-12-18',
    fromRelay: true,
  });
  assert.equal(timeSkew.timeSyncStatus, 'TIME_SKEW');
  assert.equal(timeSkew.isDisplayable, false);
  assert.equal(timeSkew.premiumPct, null);

  // 7. Zero / invalid / missing NAV or price -> UNAVAILABLE
  for (const bad of [
    { price: 91.35, etfNav: { nav: 0, date: '2026-12-18', time: '13:30:00' } },
    { price: 91.35, etfNav: { nav: -10, date: '2026-12-18', time: '13:30:00' } },
    { price: 91.35, etfNav: null },
    { price: 0, etfNav: { nav: 90.0, date: '2026-12-18', time: '13:30:00' } },
  ]) {
    const res = FC.computeEtfPremium({ ...bad, session: sesClosed });
    assert.equal(res.navStatus, 'UNAVAILABLE');
    assert.equal(res.isDisplayable, false);
    assert.equal(res.premiumPct, null);
  }
});

/* ---------- P1-B: Portfolio Assets & ETF Look-Through Exposure ---------- */
test('P1-B. computePortfolioExposure excludes hedge from look-through denominator, merges overlaps, and tracks coverage', () => {
  const nameMap = { '0050': '元大台灣50', '0052': '富邦科技', '00632R': '元大台灣50反1', '00981A': '主動統一台股增長', '00935': '野村臺灣新科技50', '2330': '台積電', '2317': '鴻海', '2454': '聯發科' };
  const kindMap = { '0050': 'etf', '0052': 'etf', '00632R': 'etf', '00981A': 'etf', '00935': 'etf', '2330': 'stock' };
  const etfDetails = {
    '0050': { holdingsDate: '2026-12-18', holdings: [{ code: '2330', name: '台積電', weightPct: 60 }, { code: '2317', name: '鴻海', weightPct: 40 }] },
    '0052': { holdingsDate: '2026-12-18', holdings: [{ code: '2330', name: '台積電', weightPct: 70 }, { code: '2454', name: '聯發科', weightPct: 30 }] },
    '00981A': { holdingsDate: '2026-12-18', holdings: [{ code: '2330', name: '台積電', weightPct: 50 }, { code: '2454', name: '聯發科', weightPct: 25 }] },
  };
  const priceMap = { '0050': 100, '0052': 100, '00632R': 10, '00981A': 20, '00935': 40, '2330': 1000 };

  // Case 1: All-long (0050 100k + 2330 direct 100k + cash 50k)
  const c1 = FC.computePortfolioExposure({
    holdings: [
      { code: '0050', shares: 1000, cost: 90, hedge: false },
      { code: '2330', shares: 100, cost: 900, hedge: false },
    ],
    cash: 50000, priceMap, nameMap, etfDetails, kindMap,
  });
  approx(c1.longMarketValue, 200000);
  approx(c1.hedgeMarketValue, 0);
  approx(c1.totalAsset, 250000);
  approx(c1.longExposurePctOfAsset, 80.0);
  approx(c1.penetrationCoveragePct, 100.0);
  approx(c1.unclassifiedExposureValue, 0);
  approx(c1.exposures.find(x => x.code === '2330').value, 160000);
  approx(c1.exposures.find(x => x.code === '2330').pctOfLong, 80.0);
  approx(c1.exposures.find(x => x.code === '2317').pctOfLong, 20.0);

  // Case 2: Mixed long + hedge (00632R 100k hedge MUST NOT dilute long look-through ratio 80%)
  const c2 = FC.computePortfolioExposure({
    holdings: [
      { code: '0050', shares: 1000, cost: 90, hedge: false },
      { code: '2330', shares: 100, cost: 900, hedge: false },
      { code: '00632R', shares: 10000, cost: 11, hedge: true },
    ],
    cash: 50000, priceMap, nameMap, etfDetails, kindMap,
  });
  approx(c2.longMarketValue, 200000);
  approx(c2.hedgeMarketValue, 100000);
  approx(c2.totalMarketValue, 300000);
  approx(c2.totalAsset, 350000);
  approx(c2.exposures.find(x => x.code === '2330').value, 160000);
  approx(c2.exposures.find(x => x.code === '2330').pctOfLong, 80.0);
  approx(c2.exposures.find(x => x.code === '2317').pctOfLong, 20.0);
  assert.equal(c2.hedgeRows.length, 1);

  // Case 3: Multiple ETFs holding same stock (0050 60% + 0052 70% -> 130k / 200k = 65%)
  const c3 = FC.computePortfolioExposure({
    holdings: [
      { code: '0050', shares: 1000, hedge: false },
      { code: '0052', shares: 1000, hedge: false },
      { code: '00632R', shares: 5000, hedge: true },
    ],
    cash: 0, priceMap, nameMap, etfDetails, kindMap,
  });
  approx(c3.longMarketValue, 200000);
  approx(c3.exposures.find(x => x.code === '2330').value, 130000);
  approx(c3.exposures.find(x => x.code === '2330').pctOfLong, 65.0);
  approx(c3.exposures.find(x => x.code === '2317').pctOfLong, 20.0);
  approx(c3.exposures.find(x => x.code === '2454').pctOfLong, 15.0);

  // Case 4: Partial ETF component weights (75% covered, 25% unclassified)
  const c4 = FC.computePortfolioExposure({
    holdings: [{ code: '00981A', shares: 10000, hedge: false }],
    cash: 0, priceMap, nameMap, etfDetails, kindMap,
  });
  approx(c4.longMarketValue, 200000);
  approx(c4.coveredLongValue, 150000);
  approx(c4.unclassifiedExposureValue, 50000);
  approx(c4.penetrationCoveragePct, 75.0);
  approx(c4.unclassifiedExposurePct, 25.0);
  assert.equal(c4.etfCoverages[0].partial, true);
  approx(c4.exposures.find(x => x.code === '2330').pctOfLong, 50.0);
  approx(c4.exposures.find(x => x.code === '2454').pctOfLong, 25.0);

  // Case 5: ETF with missing holdings (00935 missing 200k + 2330 direct 200k -> 50% covered, 50% unclassified)
  const c5 = FC.computePortfolioExposure({
    holdings: [
      { code: '00935', shares: 5000, hedge: false },
      { code: '2330', shares: 200, hedge: false },
    ],
    cash: 0, priceMap, nameMap, etfDetails, kindMap,
  });
  approx(c5.longMarketValue, 400000);
  approx(c5.penetrationCoveragePct, 50.0);
  approx(c5.unclassifiedExposurePct, 50.0);
  assert.equal(c5.etfCoverages[0].missing, true);
});

/* ---------- P1-C: Independent Hand-Calculated Technical Indicator Tests ---------- */
test('P1-C. Exact independent validation of SMA5/10/20/60, EMA, MACD, KD(9,3,3), Bollinger, %B & edge cases', () => {
  // 1. Arithmetic progression c[i] = 100 + 2*i for i = 0..59 (60 bars)
  const bars60 = Array.from({ length: 60 }, (_, i) => {
    const c = 100 + 2 * i;
    return [`2026-10-${String((i % 28) + 1).padStart(2, '0')}`, c - 1, c + 2, c - 2, c, 1000];
  });
  const ind60 = FC.indicators(bars60);
  approx(ind60.ma5[4], 104);
  approx(ind60.ma5[59], 214);
  approx(ind60.ma10[9], 109);
  approx(ind60.ma10[59], 209);
  approx(ind60.ma20[19], 119);
  approx(ind60.ma20[59], 199);
  assert.equal(ind60.ma60[58], null);
  approx(ind60.ma60[59], 159);

  // Bollinger Bands (20, 2) on step=2 linear sequence: variance = 4 * (400 - 1) / 12 = 133
  const sdExpected = Math.sqrt(133);
  const bb59 = ind60.bollinger[59];
  approx(bb59.middle, 199);
  approx(bb59.sd, sdExpected, 1e-9);
  approx(bb59.upper, 199 + 2 * sdExpected, 1e-9);
  approx(bb59.lower, 199 - 2 * sdExpected, 1e-9);
  approx(bb59.pctB, (218 - (199 - 2 * sdExpected)) / (4 * sdExpected), 1e-9);

  // 2. Hand-computed EMA(3) on [10, 12, 14, 16, 18] (k = 0.5)
  const ema3 = FC.ema([10, 12, 14, 16, 18], 3);
  approx(ema3[0], 10);
  approx(ema3[1], 11);
  approx(ema3[2], 12.5);
  approx(ema3[3], 14.25);
  approx(ema3[4], 16.125);

  // 3. Exact rational-fraction MACD on step input [100, ..., 100, 113] (27 bars)
  const macdBars = Array.from({ length: 27 }, (_, i) => {
    const c = i === 26 ? 113 : 100;
    return [`2026-11-${String(i + 1).padStart(2, '0')}`, c, c + 1, c - 1, c, 100];
  });
  const macdInd = FC.indicators(macdBars);
  approx(macdInd.dif[25], 0);
  approx(macdInd.dea[25], 0);
  approx(macdInd.hist[25], 0);
  // At bar 26: e12 = 100 + 13*(2/13) = 102, e26 = 100 + 13*(2/27), DIF = 28/27, DEA = 28/135, Hist = 112/135
  approx(macdInd.dif[26], 28 / 27, 1e-9);
  approx(macdInd.dea[26], 28 / 135, 1e-9);
  approx(macdInd.hist[26], 112 / 135, 1e-9);

  // 4. Exact rational-fraction KD(9,3,3)
  const kdBars = Array.from({ length: 9 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, '0')}`, 100, 110, 90, 105, 100]);
  kdBars.push(['2026-12-10', 110, 120, 90, 120, 100]);
  const kdInd = FC.indicators(kdBars);
  assert.equal(kdInd.k[7], null);
  approx(kdInd.k[8], 175 / 3, 1e-9);
  approx(kdInd.d[8], 475 / 9, 1e-9);
  approx(kdInd.k[9], 650 / 9, 1e-9);
  approx(kdInd.d[9], 1600 / 27, 1e-9);

  // 5. Edge cases: zero denominator (flat prices -> sd=0 -> pctB=null, hh===ll -> RSV=50), insufficient bars, close-only, corrupted OHLC
  const flat20 = Array.from({ length: 20 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, '0')}`, 100, 100, 100, 100, 50]);
  const flatInd = FC.indicators(flat20);
  approx(flatInd.ma20[19], 100);
  approx(flatInd.bollinger[19].sd, 0);
  assert.equal(flatInd.bollinger[19].pctB, null);
  approx(flatInd.k[8], 50);
  approx(flatInd.d[19], 50);

  const coInd = FC.indicators(kdBars, { closeOnly: true });
  assert.ok(coInd.k.every(v => v === null));
  assert.ok(coInd.d.every(v => v === null));

  const badOhlc = kdBars.map((b, i) => (i === 8 ? ['2026-12-09', 100, 80, 95, 100, 100] : b));
  const badInd = FC.indicators(badOhlc);
  assert.equal(badInd.k[8], null);
  assert.equal(badInd.k[9], null);
});

test('P1-D. Same-source MIS ETF premium, 120s mixed-source skew guard, leveraged Delta & CDF->2330 normalization', () => {
  const sesOpen = FC.sessionInfo(tpMs('2026-12-18T10:30:00'), REAL_CAL);

  // 1. Same-source MIS marketPrice overrides delayed TV price & stays SYNCED
  const misSame = FC.computeEtfPremium({
    price: 95.0, // stale/delayed TV price
    priceTimestamp: tpMs('2026-12-18T10:10:00'),
    priceDate: '2026-12-18',
    priceSource: 'tv',
    etfNav: { nav: 90.0, marketPrice: 90.9, date: '20261218', time: '10:29:30' },
    fetchedAt: tpMs('2026-12-18T10:30:00'),
    session: sesOpen,
    lastTradingDate: '2026-12-18',
    fromRelay: true,
  });
  assert.equal(misSame.sameSourceMis, true);
  assert.equal(misSame.usedPrice, 90.9);
  assert.equal(misSame.timeSyncStatus, 'SYNCED');
  assert.equal(misSame.canShowLivePremium, true);
  approx(misSame.premiumPct, 1.0);

  // 2. Mixed TV price + MIS iNAV with 180s skew (>120s) -> TIME_SKEW
  const tvSkew180 = FC.computeEtfPremium({
    price: 91.0,
    priceTimestamp: tpMs('2026-12-18T10:26:00'),
    priceDate: '2026-12-18',
    priceSource: 'tv',
    etfNav: { nav: 90.0, date: '2026-12-18', time: '10:29:00' },
    fetchedAt: tpMs('2026-12-18T10:30:00'),
    session: sesOpen,
    lastTradingDate: '2026-12-18',
    fromRelay: true,
  });
  assert.equal(tvSkew180.timeSyncStatus, 'TIME_SKEW');
  assert.equal(tvSkew180.isDisplayable, false);
  assert.equal(tvSkew180.premiumPct, null);

  // 3. Leveraged ETF Delta exposure + YYYYMM+CDF -> 2330 + missing-price holding does not distort totalPnlPct
  const lev = FC.computePortfolioExposure({
    holdings: [
      { code: '00631L', shares: 1000, cost: 200, hedge: false },   // 250k book, ~2x Delta = 500k
      { code: '00632R', shares: 10000, cost: 10, hedge: true },    // 100k hedge, -1x Delta = -100k
      { code: '9999', shares: 1000, cost: 50, hedge: false },      // missing price -> must NOT distort totalPnlPct
    ],
    cash: 150000,
    priceMap: { '00631L': 250, '00632R': 10 },
    nameMap: { '00631L': '元大台灣50正2', '00632R': '元大台灣50反1', '2330': '台積電' },
    kindMap: { '00631L': 'etf', '00632R': 'etf' },
    etfDetails: {
      '00631L': {
        holdingsDate: '2026-12-18',
        holdings: [
          { code: '202612CDF', name: '台積電期貨', weightPct: 120 },
          { code: '202612TX', name: '台指期貨', weightPct: 80 },
        ],
      },
    },
  });
  approx(lev.longMarketValue, 250000);
  approx(lev.grossLongDeltaValue, 500000);
  approx(lev.netDeltaExposure, 400000);
  approx(lev.totalAsset, 500000);
  approx(lev.netDeltaPctOfAsset, 80.0);
  const tsmcExp = lev.exposures.find(x => x.code === '2330');
  assert.ok(tsmcExp, 'YYYYMM+CDF must be normalized into 2330');
  approx(tsmcExp.value, 300000);
  // PnL: 00631L (+50k on 200k cost) + 00632R (0 on 100k cost) => +50k / 300k = +16.6667% (9999 50k cost excluded)
  approx(lev.totalPnl, 50000);
  approx(lev.pricedCost, 300000);
  approx(lev.totalPnlPct, (50000 / 300000) * 100, 1e-6);
});
