import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const FC = require(path.join(ROOT, 'frontend', 'finance_core.js'));

function loadJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

test('P3-C2: computeVolRatioPrev matches model_backtest.py across historical audit samples & excludes unclosed today bar', () => {
  const twse = loadJson('data/backtest/raw/twse_fmtqik.json').rows;
  const report = loadJson('data/backtest/backtest_report.json');
  const bars = twse.map((r) => [r.date, r.close, r.close, r.close, r.close, r.volumeShares]);

  for (const s of report.auditSamples) {
    const res = FC.computeVolRatioPrev({
      dailyBars: bars,
      todayYmd: s.targetDate,
      isSessionClosed: false,
    });
    const pyFeat = s.features.volRatioPrev;
    assert.equal(res.availability, pyFeat.featureAvailability, `availability mismatch on ${s.targetDate}`);
    assert.equal(res.numeratorDate, pyFeat.featureSourceDate, `numeratorDate mismatch on ${s.targetDate}`);
    assert.ok(
      Math.abs(res.value - pyFeat.featureValue) < 1e-12,
      `volRatioPrev mismatch on ${s.targetDate}: js=${res.value} vs py=${pyFeat.featureValue}`,
    );
  }

  // Verify T intraday incomplete bar is strictly excluded when !isSessionClosed, and included when closed
  const lastDate = twse[twse.length - 1].date;
  const prevDate = twse[twse.length - 2].date;
  const beforeClose = FC.computeVolRatioPrev({ dailyBars: bars, todayYmd: lastDate, isSessionClosed: false });
  const afterClose = FC.computeVolRatioPrev({ dailyBars: bars, todayYmd: lastDate, isSessionClosed: true });
  assert.equal(beforeClose.numeratorDate, prevDate);
  assert.equal(afterClose.numeratorDate, lastDate);
  assert.notEqual(beforeClose.value, afterClose.value);
});

test('P3-C3: computeAdrGap matches model_backtest.py across EDT, EST, CNY stale holidays & blocks after-cutoff leakage', () => {
  const yfTsm = loadJson('data/backtest/raw/yf_tsm.json').rows;
  const yfTwd = loadJson('data/backtest/raw/yf_twd.json').rows;
  const yf2330 = loadJson('data/backtest/raw/yf_2330.json').rows;
  const report = loadJson('data/backtest/backtest_report.json');

  const tsmPrep = yfTsm.map((r) => ({ ...r, price: r.close, marketTimestampMs: r.closeTs * 1000 }));
  const twdPrep = yfTwd.map((r) => ({ ...r, price: r.close, marketTimestampMs: r.closeTs * 1000 }));
  const c2330Prep = yf2330.map((r) => ({
    ...r,
    completedClose: r.close,
    marketTimestampMs: Date.parse(`${r.date}T13:30:00+08:00`),
  }));

  const latestBefore = (arr, cutoffMs) => {
    let hit = null;
    for (const r of arr) {
      if (r.marketTimestampMs < cutoffMs) hit = r;
      else break;
    }
    return hit;
  };

  for (const s of report.auditSamples) {
    const cutoffMs = Date.parse(s.predictionCutoffAt);
    const tsm = latestBefore(tsmPrep, cutoffMs);
    const fx = latestBefore(twdPrep, cutoffMs);
    const t2330 = latestBefore(c2330Prep, cutoffMs);
    const jsRes = FC.computeAdrGap({ tsm, fx, tsmc2330: t2330, cutoffMs, maxAgeDays: 10 });
    const pyFeat = s.features.adrGap;

    if (pyFeat.featureValue == null) {
      assert.equal(jsRes.value, null, `expected null adrGap on ${s.targetDate}`);
      assert.equal(jsRes.availability, 'UNAVAILABLE_STALE');
    } else {
      assert.equal(jsRes.availability, 'AVAILABLE', `expected AVAILABLE on ${s.targetDate}`);
      assert.ok(
        Math.abs(jsRes.value - pyFeat.featureValue) < 1e-12,
        `adrGap mismatch on ${s.targetDate}: js=${jsRes.value} vs py=${pyFeat.featureValue}`,
      );
    }
  }

  // Explicit 2026 CNY first trading day (2026-02-23): 2330 closed 2026-02-11 (12 days stale) -> MUST be UNAVAILABLE_STALE
  const cny2026Cutoff = Date.parse('2026-02-23T08:30:00+08:00');
  const cny2026Res = FC.computeAdrGap({
    tsm: latestBefore(tsmPrep, cny2026Cutoff),
    fx: latestBefore(twdPrep, cny2026Cutoff),
    tsmc2330: latestBefore(c2330Prep, cny2026Cutoff),
    cutoffMs: cny2026Cutoff,
    maxAgeDays: 10,
  });
  assert.equal(cny2026Res.value, null);
  assert.equal(cny2026Res.availability, 'UNAVAILABLE_STALE');

  // Explicit EDT summer vs EST winter & strict after-cutoff rejection
  const edtCutoff = Date.parse('2026-06-16T08:30:00+08:00');
  const estCutoff = Date.parse('2026-12-16T08:30:00+08:00');
  const tsmEdtClose = Date.parse('2026-06-15T16:00:00-04:00'); // 2026-06-16 04:00+08:00 < 08:30+08:00
  const tsmEstClose = Date.parse('2026-12-15T16:00:00-05:00'); // 2026-12-16 05:00+08:00 < 08:30+08:00
  assert.equal(
    FC.computeAdrGap({
      tsm: { price: 300, marketTimestampMs: tsmEdtClose },
      fx: { price: 32, marketTimestampMs: Date.parse('2026-06-16T07:59:00+08:00') },
      tsmc2330: { completedClose: 1800, marketTimestampMs: Date.parse('2026-06-15T13:30:00+08:00') },
      cutoffMs: edtCutoff,
    }).availability,
    'AVAILABLE',
  );
  assert.equal(
    FC.computeAdrGap({
      tsm: { price: 300, marketTimestampMs: tsmEstClose },
      fx: { price: 32, marketTimestampMs: Date.parse('2026-12-16T07:59:00+08:00') },
      tsmc2330: { completedClose: 1800, marketTimestampMs: Date.parse('2026-12-15T13:30:00+08:00') },
      cutoffMs: estCutoff,
    }).availability,
    'AVAILABLE',
  );

  // If 2330 price is from T intraday 13:30 >= cutoff T 08:30, MUST reject with UNAVAILABLE_AFTER_CUTOFF
  const leakRes = FC.computeAdrGap({
    tsm: { price: 300, marketTimestampMs: tsmEdtClose },
    fx: { price: 32, marketTimestampMs: Date.parse('2026-06-16T07:59:00+08:00') },
    tsmc2330: { completedClose: 1850, marketTimestampMs: Date.parse('2026-06-16T13:30:00+08:00') },
    cutoffMs: edtCutoff,
  });
  assert.equal(leakRes.value, null);
  assert.equal(leakRes.availability, 'UNAVAILABLE_AFTER_CUTOFF');
});

test('P3-C4: evaluateScenarioLockState enforces TWSE holidays, ad-hoc closures, special weekends, window & post-close settlement', () => {
  const cal = loadJson('data/tw_calendar.json');
  const twse = loadJson('data/backtest/raw/twse_fmtqik.json').rows;
  const bars = twse.map((r) => [r.date, r.close, r.close, r.close, r.close, r.volumeShares]);
  const samplePred = { probs: [0.2, 0.5, 0.3], completeness: 0.95 };

  // 1. Official weekday holiday (2026-12-25 Constitution Day Friday) at 08:35 -> NEVER lock, targetDate=2026-12-28
  const hol = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-25T08:35:00+08:00'),
    cal,
    locks: [],
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.equal(hol.isTradingDayToday, false);
  assert.equal(hol.inLockWindow, false);
  assert.equal(hol.targetDate, '2026-12-28');
  assert.equal(hol.locks.length, 0);

  // 2. Compensatory holiday (2026-10-09) & CNY non-trading day (2027-02-02) at 08:35 -> NEVER lock
  const compHol = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-10-09T08:35:00+08:00'),
    cal,
    locks: [],
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.equal(compHol.inLockWindow, false);
  assert.equal(compHol.locks.length, 0);

  const cny27 = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2027-02-02T08:35:00+08:00'),
    cal,
    locks: [],
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.equal(cny27.inLockWindow, false);
  assert.equal(cny27.targetDate, '2027-02-11');
  assert.equal(cny27.locks.length, 0);

  // 3. Ad-hoc typhoon closure & weekend special trading day
  const calSpecial = {
    ...cal,
    adHocClosures: { '2026-12-18': '颱風停班休市' },
    specialTradingDays: { '2026-12-19': '週末補行交易日' },
  };
  const typhoon = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T08:35:00+08:00'),
    cal: calSpecial,
    locks: [],
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.equal(typhoon.inLockWindow, false);
  assert.equal(typhoon.targetDate, '2026-12-19');
  assert.equal(typhoon.locks.length, 0);

  const satSpecial = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-19T08:35:00+08:00'),
    cal: calSpecial,
    locks: [],
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.equal(satSpecial.isTradingDayToday, true);
  assert.equal(satSpecial.inLockWindow, true);
  assert.equal(satSpecial.targetDate, '2026-12-19');
  assert.equal(satSpecial.locks.length, 1);

  // 4. Uncovered year (2028) -> unconfirmed, NEVER lock
  const uncovered = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2028-05-04T08:35:00+08:00'),
    cal,
    locks: [],
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.equal(uncovered.calendarConfirmed, false);
  assert.equal(uncovered.inLockWindow, false);
  assert.equal(uncovered.targetDate, null);
  assert.equal(uncovered.locks.length, 0);

  // 5. Normal trading day window (2026-12-18): 08:29 out, 08:30 in, reload at 08:45 idempotent, 13:34 pending, 13:35 verified
  const pre = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T08:29:00+08:00'),
    cal,
    locks: [],
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.equal(pre.inLockWindow, false);
  assert.equal(pre.locks.length, 0);

  const lock1 = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T08:30:00+08:00'),
    cal,
    locks: [],
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.equal(lock1.inLockWindow, true);
  assert.equal(lock1.locks.length, 1);
  assert.equal(lock1.locks[0].actual, null);

  // Reload at 08:45 with different prediction MUST NOT overwrite existing 08:30 lock
  const reload = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T08:45:00+08:00'),
    cal,
    locks: lock1.locks,
    taiexBars: bars,
    pred: { probs: [0.8, 0.1, 0.1], completeness: 0.99 },
    enableScenarioLock: true,
  });
  assert.equal(reload.changed, false);
  assert.deepEqual(reload.locks[0].probs, [20, 50, 30]);

  const at1334 = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T13:34:00+08:00'),
    cal,
    locks: lock1.locks,
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.equal(at1334.locks[0].actual, null);

  const at1335 = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T13:35:00+08:00'),
    cal,
    locks: at1334.locks,
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: true,
  });
  assert.notEqual(at1335.locks[0].actual, null);
  assert.equal(at1335.targetDate, '2026-12-21');

  // 6. Public mode isolation (enableScenarioLock = false)
  const pub = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T08:35:00+08:00'),
    cal,
    locks: [],
    taiexBars: bars,
    pred: samplePred,
    enableScenarioLock: false,
  });
  assert.equal(pub.locks.length, 0);
});

test('P3-C1: app.js preserves V1 MODEL coefficients verbatim & exposes P3-B validation + 2026 overconfidence reference', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'frontend', 'app.js'), 'utf8');
  assert.ok(appSrc.includes("const MODEL={version:1,calibratedAt:'2026-12-15',trainStart:'2019-01-02',trainEnd:'2026-12-11',sampleN:1915"));
  assert.ok(appSrc.includes('const MODEL_V2='));
  assert.ok(appSrc.includes('const P3B_VALIDATION_REF={'));
  assert.ok(appSrc.includes('meanPredPct:74.56'));
  assert.ok(appSrc.includes('observedHitPct:48.78'));
  assert.ok(appSrc.includes('歷史 Walk-Forward 回測結果，尚未完成正式模型驗證。'));
});

test('V2 A-logistic: JS predictScenarioV2 matches Python model_backtest.py across all parity samples', () => {
  const paramsPath = path.join(ROOT, 'data', 'backtest', 'model_v2_params.json');
  const reportPath = path.join(ROOT, 'data', 'backtest', 'backtest_report.json');
  const v2Params = JSON.parse(fs.readFileSync(paramsPath, 'utf8'));
  const v2Report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const samples = v2Report.v2ParitySamples || [];
  assert.ok(samples.length >= 5, 'Expected v2ParitySamples in backtest_report.json');
  for (const s of samples) {
    const res = FC.predictScenarioV2(s.features, v2Params, 0);
    const sum = res.probs.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-12, `Prob sum mismatch on ${s.targetDate}: ${sum}`);
    assert.ok(Math.abs(res.mu - s.mu) < 1e-5, `mu mismatch on ${s.targetDate}: ${res.mu} vs ${s.mu}`);
    assert.ok(Math.abs(res.sigma - s.sigma) < 1e-5, `sigma mismatch on ${s.targetDate}: ${res.sigma} vs ${s.sigma}`);
    assert.ok(Math.abs(res.ph - s.ph) < 1e-5, `ph mismatch on ${s.targetDate}: ${res.ph} vs ${s.ph}`);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(res.probs[k] - s.probs[k]) < 1e-5, `prob[${k}] mismatch on ${s.targetDate}: ${res.probs[k]} vs ${s.probs[k]}`);
    }
  }
});

test('P3-C5: evaluateScenarioLockState keeps actual=null when ret>=0.5% and volume=null, respects allowAutoLock, and V2 discloses sigKeys/h2Keys missing', () => {
  const cal = loadJson('data/tw_calendar.json');
  const paramsPath = path.join(ROOT, 'data', 'backtest', 'model_v2_params.json');
  const v2Params = JSON.parse(fs.readFileSync(paramsPath, 'utf8'));

  // Build 25 synthetic bars ending on 2026-12-18 with +1.2% gain and volume = null (pre-FMTQIK)
  const syntheticBars = Array.from({ length: 24 }, (_, i) => [
    `2026-11-${String(i + 1).padStart(2, '0')}`, 20000, 20100, 19900, 20000, 3000000000,
  ]);
  syntheticBars.push(['2026-12-18', 20100, 20300, 20050, 20240, null]);

  // 1. allowAutoLock=false prevents locking stale snapshot before first live quote refresh
  const noAuto = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T08:35:00+08:00'),
    cal,
    locks: [],
    taiexBars: syntheticBars,
    pred: { probs: [0.2, 0.5, 0.3], completeness: 0.9 },
    enableScenarioLock: true,
    allowAutoLock: false,
  });
  assert.equal(noAuto.inLockWindow, true);
  assert.equal(noAuto.locks.length, 0, 'allowAutoLock=false must defer locking until live quotes arrive');

  // 2. At 13:35 with ret >= 0.5% and volume == null, actual MUST stay null (NOT 1)
  const existingLock = [{
    date: '2026-12-18', targetDate: '2026-12-18', lockedAt: '2026-12-18 08:35:00',
    probs: [20, 50, 30], completeness: 0.95, actual: null, verifiedAt: null,
  }];
  const pendingVol = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T13:35:00+08:00'),
    cal,
    locks: existingLock,
    taiexBars: syntheticBars,
    pred: { probs: [0.2, 0.5, 0.3], completeness: 0.95 },
    enableScenarioLock: true,
  });
  assert.equal(pendingVol.locks[0].actual, null, 'ret>=0.5% with null volume must stay actual=null until FMTQIK volume arrives');

  // 3. Once FMTQIK volume arrives (>= 0.9 * avg20), re-evaluation settles actual = 2
  const withVolBars = syntheticBars.map((b, i) => (i === syntheticBars.length - 1 ? ['2026-12-18', 20100, 20300, 20050, 20240, 3200000000] : b));
  const settled = FC.evaluateScenarioLockState({
    nowMs: Date.parse('2026-12-18T14:15:00+08:00'),
    cal,
    locks: pendingVol.locks,
    taiexBars: withVolBars,
    pred: { probs: [0.2, 0.5, 0.3], completeness: 0.95 },
    enableScenarioLock: true,
  });
  assert.equal(settled.locks[0].actual, 2, 'Once official volume arrives >= 0.9*avg20, actual must settle to 2');

  // 4. predictScenarioV2 discloses missing sigKeys / h2Keys (e.g., nightVolRatio, upGapNightVol)
  const baseFeats = {};
  for (const k of v2Params.muKeys) baseFeats[k] = 0.5;
  const derivedMissing = FC.deriveScenarioFeaturesV2(baseFeats, { targetDate: '2026-12-18', prevTwDate: '2026-12-17' });
  const predMissing = FC.predictScenarioV2(derivedMissing, v2Params, 0);
  assert.ok(predMissing.missingSigKeys.includes('nightVolRatio'), 'missingSigKeys must disclose nightVolRatio');
  assert.ok(predMissing.missingH2Keys.includes('upGapNightVol'), 'missingH2Keys must disclose upGapNightVol');
  assert.ok(predMissing.missingKeys.includes('nightVolRatio'), 'missingKeys must include nightVolRatio');

  const derivedPresent = FC.deriveScenarioFeaturesV2(baseFeats, { targetDate: '2026-12-18', prevTwDate: '2026-12-17', nightVolRatio: 1.5 });
  assert.equal(derivedPresent.nightVolRatio, 1.5);
  assert.ok(Math.abs(derivedPresent.upGapNightVol - 0.75) < 1e-9);
  const predPresent = FC.predictScenarioV2(derivedPresent, v2Params, 0);
  assert.ok(!predPresent.missingSigKeys.includes('nightVolRatio'));
  assert.ok(!predPresent.missingH2Keys.includes('upGapNightVol'));

  // 5. directionProbs & summarizeScenarioSignal
  assert.equal(predPresent.directionProbs.length, 3);
  const dSum = predPresent.directionProbs.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(dSum - 1) < 1e-6, `directionProbs must sum to 1, got ${dSum}`);
  assert.equal(FC.summarizeScenarioSignal({ directionProbs: [0.186, 0.266, 0.548], ph: 0.648 }, { realVol20: 3.36 }).label, '偏多・待補量');
  assert.equal(FC.summarizeScenarioSignal({ directionProbs: [0.10, 0.20, 0.70], ph: 0.78 }, { realVol20: 1.5 }).label, '明確偏多（量能配合）');
  assert.equal(FC.summarizeScenarioSignal({ directionProbs: [0.65, 0.20, 0.15], ph: 0.50 }, { realVol20: 1.8 }).label, '明確偏空');
  assert.equal(FC.summarizeScenarioSignal({ directionProbs: [0.36, 0.28, 0.36], ph: 0.55 }, { realVol20: 3.4 }).label, '高波動分歧（建議降槓桿）');
});
