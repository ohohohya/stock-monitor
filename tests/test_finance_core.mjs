import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { nearContract as workerNearContract, isTwTradingDay as workerIsTradingDay } from '../worker/worker.js';

const require = createRequire(import.meta.url);
const FC = require('../frontend/finance_core.js');
const REAL_CAL = JSON.parse(fs.readFileSync(new URL('../data/tw_calendar.json', import.meta.url), 'utf8'));

const SAMPLE_CAL = {
  source: 'TWSE 官方休市行事曆',
  status: 'success',
  coveredYears: [2026, 2027],
  holidays: {
    '2026-01-01': '中華民國開國紀念日',
    '2026-02-12': '市場無交易，僅辦理結算交割作業',
    '2026-02-13': '市場無交易，僅辦理結算交割作業',
    '2026-02-16': '農曆除夕及春節',
    '2026-02-17': '農曆除夕及春節',
    '2026-02-18': '農曆除夕及春節',
    '2026-02-19': '農曆除夕及春節',
    '2026-02-20': '農曆除夕及春節',
    '2026-05-01': '勞動節',
    '2026-12-25': '行憲紀念日',
    '2027-01-01': '中華民國開國紀念日',
  },
  adHocClosures: {
    '2026-07-15': '颱風臨時休市',
  },
  specialTradingDays: {
    '2026-02-21': '特殊調整交易日',
  },
};

function tpMs(isoWithoutTz) {
  return Date.parse(`${isoWithoutTz}+08:00`);
}

function approx(actual, expected, tol = 1e-6, msg = '') {
  assert.ok(actual != null && Number.isFinite(actual), `${msg} expected finite number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tol, `${msg} expected ${expected} ± ${tol}, got ${actual}`);
}

/* ---------- A. Trading Calendar & Night Session Dates ---------- */
test('A. Trading calendar handles holidays, long weekends, ad-hoc typhoon closures, special trading weekends, and unconfirmed years', () => {
  const normal = FC.sessionInfo(tpMs('2026-12-17T10:00:00'), SAMPLE_CAL);
  assert.equal(normal.calendarStatus, 'confirmed');
  assert.equal(normal.isTradingDay, true);
  assert.equal(normal.twOpen, true);
  assert.equal(normal.futDay, true);
  assert.equal(normal.spotTradingDate, '2026-12-17');

  const labor = FC.sessionInfo(tpMs('2026-05-01T10:30:00'), SAMPLE_CAL);
  assert.equal(labor.isTradingDay, false);
  assert.equal(labor.twOpen, false);
  assert.equal(labor.futDay, false);
  assert.match(labor.label, /勞動節/);
  assert.equal(labor.spotTradingDate, '2026-04-30');

  const postLny = FC.sessionInfo(tpMs('2026-02-23T09:15:00'), SAMPLE_CAL);
  assert.equal(postLny.twOpen, true);
  assert.equal(postLny.spotTradingDate, '2026-02-23');

  const typhoon = FC.sessionInfo(tpMs('2026-07-15T10:00:00'), SAMPLE_CAL);
  assert.equal(typhoon.isTradingDay, false);
  assert.equal(typhoon.twOpen, false);
  assert.match(typhoon.label, /颱風/);

  const specialSat = FC.sessionInfo(tpMs('2026-02-21T10:00:00'), SAMPLE_CAL);
  assert.equal(specialSat.isTradingDay, true);
  assert.equal(specialSat.twOpen, true);

  // Midnight-crossing night session: Friday 23:30 and Saturday 02:30 both clear on Monday 2026-12-21
  const friNight = FC.sessionInfo(tpMs('2026-12-18T23:30:00'), SAMPLE_CAL);
  const satPostMidnight = FC.sessionInfo(tpMs('2026-12-19T02:30:00'), SAMPLE_CAL);
  assert.equal(friNight.night, true);
  assert.equal(friNight.nightTradingDate, '2026-12-21');
  assert.equal(satPostMidnight.night, true);
  assert.equal(satPostMidnight.nightTradingDate, '2026-12-21');

  // Unconfirmed calendar must NOT pretend market is open
  const missingCal = FC.sessionInfo(tpMs('2026-12-17T10:00:00'), null);
  assert.equal(missingCal.calendarStatus, 'unconfirmed');
  assert.equal(missingCal.label, '交易日狀態待確認');
  assert.equal(missingCal.twOpen, false);
  assert.equal(missingCal.futDay, false);

  const uncoveredYr = FC.sessionInfo(tpMs('2028-03-01T10:00:00'), SAMPLE_CAL);
  assert.equal(uncoveredYr.calendarStatus, 'unconfirmed');
  assert.equal(uncoveredYr.label, '交易日狀態待確認');
  assert.equal(uncoveredYr.twOpen, false);
});

/* ---------- B. Near Contract Rollover & Holiday Deferral ---------- */
test('B. Near contract honors 13:30 rollover and defers 3rd Wednesday expiry over official holidays', () => {
  const beforeRoll = FC.nearContract(tpMs('2026-12-16T13:29:00'), SAMPLE_CAL);
  const afterRoll = FC.nearContract(tpMs('2026-12-16T13:31:00'), SAMPLE_CAL);
  assert.equal(beforeRoll.ym, '202612');
  assert.equal(beforeRoll.taifexCode, 'L');
  assert.equal(beforeRoll.expiry, '2026-12-16');
  assert.equal(afterRoll.ym, '202701');
  assert.equal(afterRoll.taifexCode, 'A');
  assert.equal(afterRoll.expiry, '2027-01-20');

  const calNoSpecial = { ...SAMPLE_CAL, specialTradingDays: {} };
  const febBeforeDeferred = FC.nearContract(tpMs('2026-02-22T10:00:00'), calNoSpecial);
  assert.equal(febBeforeDeferred.ym, '202602');
  assert.equal(febBeforeDeferred.expiry, '2026-02-23');
  const febAfterDeferred = FC.nearContract(tpMs('2026-02-23T13:31:00'), calNoSpecial);
  assert.equal(febAfterDeferred.ym, '202603');
  assert.equal(febAfterDeferred.expiry, '2026-03-18');
});

test('A2. Official 2027 TWSE calendar checks (start/last trading days vs non-trading days)', () => {
  for (const [fnName, fn] of [['finance_core.isTradingDay', FC.isTradingDay], ['worker.isTwTradingDay', workerIsTradingDay]]) {
    assert.equal(fn('2027-01-01', REAL_CAL), false, `${fnName} 2027-01-01`);
    assert.equal(fn('2027-01-04', REAL_CAL), true, `${fnName} 2027-01-04`);
    assert.equal(fn('2027-02-01', REAL_CAL), true, `${fnName} 2027-02-01`);
    assert.equal(fn('2027-02-02', REAL_CAL), false, `${fnName} 2027-02-02`);
    assert.equal(fn('2027-02-03', REAL_CAL), false, `${fnName} 2027-02-03`);
    assert.equal(fn('2027-02-11', REAL_CAL), true, `${fnName} 2027-02-11`);
  }
});

test('B2. finance_core vs worker.js nearContract consistency and uncovered year flag', () => {
  const cases = [
    { at: '2026-02-18T10:00:00', cal: REAL_CAL, ym: '202602', expiry: '2026-02-23', confirmed: true },
    { at: '2027-09-15T10:00:00', cal: REAL_CAL, ym: '202709', expiry: '2027-09-16', confirmed: true },
    { at: '2026-07-15T10:00:00', cal: { ...REAL_CAL, adHocClosures: { '2026-07-15': '颱風休市' } }, ym: '202607', expiry: '2026-07-16', confirmed: true },
    { at: '2026-12-16T13:31:00', cal: REAL_CAL, ym: '202701', expiry: '2027-01-20', confirmed: true },
    { at: '2029-05-10T10:00:00', cal: REAL_CAL, ym: '202905', expiry: '2029-05-16', confirmed: false },
  ];
  for (const tc of cases) {
    const ms = tpMs(tc.at);
    const a = FC.nearContract(ms, tc.cal);
    const b = workerNearContract(ms, tc.cal);
    for (const [label, res] of [['finance_core', a], ['worker', b]]) {
      assert.equal(res.ym, tc.ym, `${label} ${tc.at} ym`);
      assert.equal(res.expiry, tc.expiry, `${label} ${tc.at} expiry`);
      assert.equal(res.calendarConfirmed, tc.confirmed, `${label} ${tc.at} calendarConfirmed`);
      assert.equal(res.expiryStatus, tc.confirmed ? 'confirmed' : 'unconfirmed', `${label} ${tc.at} status`);
    }
    assert.equal(a.taifexCode, b.taifexCode);
  }
});

/* ---------- C. MA5/MA10/MA20/MA60 Boundary & No SMA50 Substitution ---------- */
test('C1. MA5/MA10/MA20/MA60 boundary conditions and null safety', () => {
  const seq60 = Array.from({ length: 60 }, (_, i) => (i + 1) * 10);
  const ma5 = FC.sma(seq60, 5);
  const ma10 = FC.sma(seq60, 10);
  const ma20 = FC.sma(seq60, 20);
  const ma60 = FC.sma(seq60, 60);

  assert.equal(ma5[3], null);
  approx(ma5[4], 30);
  approx(ma5[59], 580);
  assert.equal(ma10[8], null);
  approx(ma10[9], 55);
  assert.equal(ma20[18], null);
  approx(ma20[19], 105);
  assert.equal(ma60[58], null);
  approx(ma60[59], 305);

  const bars59 = Array.from({ length: 59 }, (_, i) => [`2026-09-${String((i % 28) + 1).padStart(2, '0')}`, 100, 105, 95, 100 + i, 1000]);
  const j59 = FC.judge(bars59, FC.indicators(bars59));
  assert.equal(j59.ma60, null, '59 bars MUST yield null ma60');

  const bars60 = [...bars59, ['2026-12-18', 158, 160, 155, 159, 1000]];
  const j60 = FC.judge(bars60, FC.indicators(bars60));
  approx(j60.ma60, 129.5, 1e-9);

  const smaWithNull = FC.sma([10, 20, null, 40, 50, 60], 3);
  assert.equal(smaWithNull[2], null);
  assert.equal(smaWithNull[3], null);
  assert.equal(smaWithNull[4], null);
  approx(smaWithNull[5], 50);
});

test('C2. judgeFromTv NEVER aliases SMA50 to ma60, and closeOnly skips KD and OHLC ranges', () => {
  const tvJudge = FC.judgeFromTv({
    close: 100, SMA5: 99, SMA10: 98, SMA20: 96, SMA50: 92,
    'Stoch.K': 70, 'Stoch.D': 60, 'MACD.macd': 1.5, 'MACD.signal': 1.0,
    'BB.upper': 105, 'BB.lower': 95,
  });
  assert.equal(tvJudge.ma60, null);

  const closeOnlyBars = Array.from({ length: 25 }, (_, i) => [`2026-11-${String(i + 1).padStart(2, '0')}`, null, null, null, 200 + i, 100]);
  const coInd = FC.indicators(closeOnlyBars, { closeOnly: true });
  const coJ = FC.judge(closeOnlyBars, coInd);
  assert.equal(coJ.k, null);
  assert.equal(coJ.d, null);
  assert.equal(coJ.hi60, null);
  assert.equal(coJ.lo60, null);
  assert.ok(Number.isFinite(coJ.ma20));

  const coKInd = FC.klineIndicators(closeOnlyBars.map(b => ({ t: b[0], o: b[1], h: b[2], l: b[3], c: b[4], v: b[5] })), { closeOnly: true });
  assert.ok(coKInd.k.every(v => v === null));
});

/* ---------- D & E. Quote Freshness & Anti-Regression ---------- */
test('D & E. Freshness classifies LIVE/RECENT/STALE/UNAVAILABLE and blocks older quote overwrites', () => {
  const sesOpen = FC.sessionInfo(tpMs('2026-12-17T10:30:00'), SAMPLE_CAL);
  const fLive = FC.classifyFreshness({
    kind: 'stock', price: 2135,
    marketTimestamp: tpMs('2026-12-17T10:29:00'),
    fetchedAt: tpMs('2026-12-17T10:30:00'),
    tradingDate: '2026-12-17', session: sesOpen,
  });
  assert.equal(fLive.freshnessStatus, 'LIVE');

  const fStaleOpen = FC.classifyFreshness({
    kind: 'stock', price: 2135,
    marketTimestamp: tpMs('2026-12-17T10:00:00'),
    fetchedAt: tpMs('2026-12-17T10:30:00'),
    tradingDate: '2026-12-17', session: sesOpen,
  });
  assert.equal(fStaleOpen.freshnessStatus, 'STALE');

  const sesClosed = FC.sessionInfo(tpMs('2026-12-17T14:30:00'), SAMPLE_CAL);
  const fClosedOk = FC.classifyFreshness({
    kind: 'stock', price: 2135,
    marketTimestamp: tpMs('2026-12-17T13:30:00'),
    fetchedAt: tpMs('2026-12-17T14:30:00'),
    tradingDate: '2026-12-17', session: sesClosed, lastTradingDate: '2026-12-17',
  });
  assert.equal(fClosedOk.freshnessStatus, 'RECENT');

  const fErr = FC.classifyFreshness({
    kind: 'stock', price: 2135,
    marketTimestamp: tpMs('2026-12-17T10:29:30'),
    fetchedAt: tpMs('2026-12-17T10:30:00'),
    tradingDate: '2026-12-17', session: sesOpen, error: 'HTTP 429',
  });
  assert.equal(fErr.freshnessStatus, 'STALE');

  const fUnavail = FC.classifyFreshness({ kind: 'stock', price: null, session: sesOpen });
  assert.equal(fUnavail.freshnessStatus, 'UNAVAILABLE');

  const existing = { price: 2140, marketTimestamp: tpMs('2026-12-17T10:30:00'), tradingDate: '2026-12-17' };
  const older = { price: 2130, marketTimestamp: tpMs('2026-12-17T10:25:00'), tradingDate: '2026-12-17' };
  const untimestamped = { price: 2135, marketTimestamp: null, tradingDate: '2026-12-17' };
  const newer = { price: 2145, marketTimestamp: tpMs('2026-12-17T10:31:00'), tradingDate: '2026-12-17' };
  assert.equal(FC.shouldAcceptQuote(existing, older), false);
  assert.equal(FC.shouldAcceptQuote(existing, untimestamped), false);
  assert.equal(FC.shouldAcceptQuote(existing, newer), true);

  const sesNight = FC.sessionInfo(tpMs('2026-12-18T21:53:00'), SAMPLE_CAL);
  const fTxDayAtNight = FC.classifyFreshness({
    kind: 'futures', sessionType: 'day', price: 38757,
    marketTimestamp: tpMs('2026-12-18T13:45:00'),
    fetchedAt: tpMs('2026-12-18T21:53:00'),
    tradingDate: '2026-12-18', session: sesNight, lastTradingDate: '2026-12-18',
  });
  assert.equal(fTxDayAtNight.freshnessStatus, 'RECENT');

  const fTxNightWithDayTs = FC.classifyFreshness({
    kind: 'futures', sessionType: 'night', price: 38757,
    marketTimestamp: tpMs('2026-12-18T13:45:00'),
    fetchedAt: tpMs('2026-12-18T21:53:00'),
    tradingDate: '2026-12-18', session: sesNight, lastTradingDate: '2026-12-18',
  });
  assert.equal(fTxNightWithDayTs.freshnessStatus, 'STALE');
});

test('F. Weekend fx/us freshness, America/New_York bar slicing, and TX/UI regression guards', () => {
  // Saturday 12:00 Taipei = Friday 23:00 NY (US & FX weekend closed)
  const satNoon = tpMs('2026-12-19T12:00:00');
  const sesSat = FC.sessionInfo(satNoon, SAMPLE_CAL);
  const fFxWeekend = FC.classifyFreshness({
    kind: 'fx', price: 32.15,
    marketTimestamp: tpMs('2026-12-19T05:55:00'),
    fetchedAt: satNoon,
    tradingDate: '2026-12-18',
    session: sesSat,
    lastTradingDate: '2026-12-18',
  });
  assert.equal(fFxWeekend.freshnessStatus, 'RECENT', 'Weekend FX close must be RECENT, not STALE');

  const fUsWeekend = FC.classifyFreshness({
    kind: 'us', price: 135.2,
    marketTimestamp: tpMs('2026-12-19T08:59:59'),
    fetchedAt: satNoon,
    tradingDate: '2026-12-18',
    session: sesSat,
    lastTradingDate: '2026-12-18',
  });
  assert.equal(fUsWeekend.freshnessStatus, 'RECENT', 'Weekend US close must be RECENT, not STALE');

  // US Friday extended close (Sat 08:59:59 Taipei) maps to 2026-12-18 in America/New_York
  const nyDate = FC.dateStrInTimeZone(tpMs('2026-12-19T08:59:59'), 'America/New_York');
  assert.equal(nyDate, '2026-12-18');
  const usMerged = FC.mergeDailyAndLiveBar(
    [['2026-12-17', 130, 134, 129, 133, 1000], ['2026-12-18', 133, 136, 132, 135.2, 1200]],
    { open: 133, high: 136, low: 132, close: 135.2, volume: 1200 },
    'us',
    nyDate,
  );
  assert.equal(usMerged.length, 2, 'US Friday close must update 2026-12-18 without creating fake Saturday bar');
  assert.equal(usMerged.at(-1)[0], '2026-12-18');

  // Static contract guards in app.js & styles.css
  const appSrc = fs.readFileSync(new URL('../frontend/app.js', import.meta.url), 'utf8');
  const cssSrc = fs.readFileSync(new URL('../frontend/styles.css', import.meta.url), 'utf8');
  assert.ok(appSrc.includes('return mins>=start||mins<=300;'), 'isNightStamp must include 05:00:00 (mins <= 300)');
  assert.ok(appSrc.includes("const txKeepDayFront=w.kind==='futures'&&futIsNight&&(ses0.night||isClosedNonTradingDay);"), 'TX weekend closed day front must not require c.quote!=null');
  assert.ok(appSrc.includes('function safeUrl(u)'), 'safeUrl helper must exist');
  assert.ok(appSrc.includes("if(e.target?.id!=='portfolio-file')return;"), 'portfolio-file must use document change delegation');
  assert.ok(appSrc.includes("e.key==='Escape'"), 'Escape key must close drawer/modal');
  assert.ok(cssSrc.includes('--status-ok:') && cssSrc.includes('--status-warn:') && cssSrc.includes('--status-err:'), 'Semantic status color tokens must exist in styles.css');
  assert.ok(cssSrc.includes('.flip-inner{display:grid;'), 'flip-inner must use CSS Grid overlap to prevent back clipping');
  assert.ok(!cssSrc.includes('.flip-back{position:absolute;inset:0;'), 'flip-back must not use position:absolute inset:0');
});

test('G. ruleSentiment bilingual scoring, negation inversion, and neutral classification', () => {
  assert.equal(FC.ruleSentiment('聯準會暗示放棄降息計畫').sentiment, 'bearish');
  assert.equal(FC.ruleSentiment('美債10年殖利率飆升創波段新高').sentiment, 'bearish');
  assert.equal(FC.ruleSentiment('德黑蘭市政府遭網路攻擊', 'cyberattack against Tehran Municipality').sentiment, 'bearish');
  assert.equal(FC.ruleSentiment('美軍南方司令部展開軍事打擊', 'carried out lethal kinetic strike').sentiment, 'bearish');
  assert.equal(FC.ruleSentiment('國家數據局深化隱私計算', 'China to accelerate R&D in data collection').sentiment, 'bullish');
  assert.equal(FC.ruleSentiment('台積電營收優於預期且AI訂單滿載').sentiment, 'bullish');
  assert.equal(FC.ruleSentiment('美國CPI通膨降溫低於預期').sentiment, 'bullish');
  const dip = FC.ruleSentiment('阿聯酋總統致電祝賀以色列新任總理', 'UAE president congratulates Israel PM in phone call');
  assert.equal(dip.sentiment, 'neutral');
  assert.equal(dip.reason, '外交/人事');
});
