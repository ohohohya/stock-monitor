import test from 'node:test';
import assert from 'node:assert/strict';
import PaperTrader from '../frontend/paper_trader.js';

test('PT.1 Odd-lot buy/sell fees (2.8折 min 1 TWD), ETF 0.1% vs stock 0.3% tax, and 0.1% slippage', () => {
  const buy = PaperTrader.calcBuyFill(100, 100);
  assert.equal(buy.fillPrice, 100.1);
  assert.equal(buy.gross, 10010);
  assert.equal(buy.fee, 3);
  assert.equal(buy.totalCost, 10013);

  const tinyBuy = PaperTrader.calcBuyFill(20, 1);
  assert.equal(tinyBuy.fee, 1);

  const sellEtf = PaperTrader.calcSellFill(100, 100, 'etf', { code: '0050' });
  assert.equal(sellEtf.fillPrice, 99.9);
  assert.equal(sellEtf.tax, 9);
  assert.equal(sellEtf.netProceeds, 9990 - 3 - 9);

  const sellStock = PaperTrader.calcSellFill(100, 100, 'stock', { code: '2330' });
  assert.equal(sellStock.tax, 29);
  assert.equal(sellStock.netProceeds, 9990 - 3 - 29);
});

test('PT.2 No trading when market closed, no negative cash, -3.5% hard stop-loss & 30m cooldown', () => {
  const pt = PaperTrader.createInitialState('2026-12-23');
  assert.equal(pt.traderName, '巴肥特');
  assert.equal(pt.cash, 50000);

  const cand = {
    code: '2330', name: '台積電', market: 'TW', kind: 'stock', price: 2100, changePct: 2.5,
    judgeScore: 3.5, arrangement: '多頭排列', bias20: 2.0, streak: 3, amt1Yi: 5.0,
  };

  const closedRes = PaperTrader.evaluateStep(pt, {
    nowMs: 1_700_000_000_000, nowIso: '2026-12-23T08:30:00+08:00', dateStr: '2026-12-23',
    twOpen: false, usOpen: false, mins: 510, candidates: [cand], priceMap: { '2330': 2100 }, macro: { pUp: 0.65, pDown: 0.15 },
  });
  assert.equal(closedRes.traded, false);
  assert.equal(pt.cash, 50000);

  const openRes = PaperTrader.evaluateStep(pt, {
    nowMs: 1_700_000_000_000, nowIso: '2026-12-23T09:15:00+08:00', dateStr: '2026-12-23',
    twOpen: true, usOpen: false, mins: 555, candidates: [cand], priceMap: { '2330': 2100 }, macro: { pUp: 0.65, pDown: 0.15 },
  });
  assert.equal(openRes.traded, true);
  assert.ok(pt.cash >= 0);
  assert.ok(pt.positions['2330'].shares >= 1);

  const dropPx = Math.round(pt.positions['2330'].avgCost * 0.96);
  const stopRes = PaperTrader.evaluateStep(pt, {
    nowMs: 1_700_000_600_000, nowIso: '2026-12-23T09:25:00+08:00', dateStr: '2026-12-23',
    twOpen: true, usOpen: false, mins: 565, candidates: [{ ...cand, price: dropPx }], priceMap: { '2330': dropPx }, macro: { pUp: 0.65, pDown: 0.15 },
  });
  assert.equal(stopRes.traded, true);
  assert.equal(pt.positions['2330'], undefined);
  assert.equal(pt.losses, 1);
  assert.ok(pt.cooldowns['2330'] > 1_700_000_600_000);

  const coolRes = PaperTrader.evaluateStep(pt, {
    nowMs: 1_700_000_660_000, nowIso: '2026-12-23T09:26:00+08:00', dateStr: '2026-12-23',
    twOpen: true, usOpen: false, mins: 566, candidates: [cand], priceMap: { '2330': 2100 }, macro: { pUp: 0.65, pDown: 0.15 },
  });
  assert.equal(coolRes.traded, false);
});

test('PT.3 5-day strict walk-forward replay conserves equity and completes cleanly', () => {
  const makeBars = (base, step) => Array.from({ length: 15 }, (_, i) => {
    const d = `2026-12-${String(i + 1).padStart(2, '0')}`;
    const o = base + i * step;
    return [d, o, o * 1.03, o * 0.99, o * 1.02, 1000000];
  });
  const res = PaperTrader.runFiveDayReplay([
    { code: '00685L', name: '群益臺灣加權正2', kind: 'etf', bars: makeBars(100, 2.2) },
    { code: '2330', name: '台積電', kind: 'stock', bars: makeBars(2000, 25) },
  ]);
  assert.equal(res.ok, true);
  assert.equal(res.dates.length, 5);
  assert.equal(res.state.status, 'completed');
  assert.equal(Object.keys(res.state.positions).length, 0);
  assert.ok(res.state.trades.length >= 2);
  assert.equal(res.stats.equity, Math.round(res.state.cash));
});

test('PT.4 US fractional shares, USD/TWD conversion, 0% US sell tax, and inverse ETF during US selloff', () => {
  const buyUs = PaperTrader.calcBuyFill(100, 2.5, { code: 'NVDA', market: 'US', kind: 'us_stock', fxRate: 33.0 });
  assert.equal(buyUs.currency, 'USD');
  assert.equal(buyUs.fillPrice, 100.1);
  assert.equal(buyUs.gross, Math.round(100.1 * 2.5 * 33.0));
  assert.equal(buyUs.fee, Math.floor(buyUs.gross * 0.001));

  const sellUs = PaperTrader.calcSellFill(110, 2.5, 'us_stock', { code: 'NVDA', market: 'US', fxRate: 33.0 });
  assert.equal(sellUs.tax, 0, 'US stocks must have 0% Taiwan transaction tax');

  // Tuesday 12:15 EST = 2026-12-23T01:15:00+08:00 -> US open
  const usSes = PaperTrader.isUsMarketOpen(Date.parse('2026-12-23T01:15:00+08:00'));
  assert.equal(usSes.open, true);

  // During US selloff (QQQ -2%, SOX -5%), inverse SOXS (+8.5% near VWAP) is selected while weak NVDA (-4%) is rejected
  const pt = PaperTrader.createInitialState('2026-12-22');
  const res = PaperTrader.evaluateStep(pt, {
    nowMs: Date.parse('2026-12-23T01:15:00+08:00'),
    nowIso: '2026-12-23T01:15:00+08:00',
    dateStr: '2026-12-23',
    usDate: '2026-12-22',
    twOpen: false,
    usOpen: true,
    usMins: 735,
    fxRate: 33.11,
    candidates: [
      { code: 'NVDA', name: '輝達', market: 'US', kind: 'us_stock', price: 135.2, changePct: -4.3, rsi: 42, sma20: 145 },
      { code: 'SOXS', name: '費半3倍做空', market: 'US', kind: 'us_etf', price: 24.5, vwap: 24.1, open: 23.8, high: 24.7, low: 23.5, atr: 1.4, changePct: 8.5, rsi: 68, sma20: 21.0 },
    ],
    priceMap: { NVDA: 135.2, SOXS: 24.5 },
    macro: { qqqChg: -2.0, soxChg: -5.0 },
  });
  assert.equal(res.traded, true);
  assert.ok(pt.positions.SOXS && pt.positions.SOXS.shares > 0);
  assert.equal(pt.positions.NVDA, undefined);
  assert.equal(pt.positions.SOXS.market, 'US');
  assert.ok(pt.cash >= 0);
});

test('PT.5 ATR volatility position sizing & strictest-constraint cap', () => {
  const cons = PaperTrader.RISK_PROFILES.conservative;
  const hiVol = PaperTrader.calcAtrPositionBudget(50000, 50000, { code: 'SOXS', price: 39.0, atr: 8.5 }, 2.0, cons);
  assert.equal(hiVol.stopPct, 8.0);
  assert.equal(hiVol.budget, 12500);
  assert.equal(hiVol.bindingConstraint, 'ATR風控');

  const loVol = PaperTrader.calcAtrPositionBudget(50000, 50000, { code: 'NVDA', price: 100.0, atr: 1.5 }, 2.0, cons);
  assert.equal(loVol.stopPct, 2.5);
  assert.equal(loVol.budget, 19000);
  assert.equal(loVol.bindingConstraint, '單筆上限');
});

test('PT.6 Correlation mutual exclusion blocks SOXS + SQQQ simultaneous stacking', () => {
  const pt = PaperTrader.createInitialState('2026-12-22');
  const res = PaperTrader.evaluateStep(pt, {
    nowMs: Date.parse('2026-12-23T01:20:00+08:00'),
    nowIso: '2026-12-23T01:20:00+08:00',
    dateStr: '2026-12-23',
    usDate: '2026-12-22',
    twOpen: false,
    usOpen: true,
    usMins: 740,
    fxRate: 33.1,
    candidates: [
      { code: 'SOXS', name: '費半3倍做空', market: 'US', kind: 'us_etf', price: 38.9, vwap: 38.7, open: 37.9, high: 39.2, low: 37.8, atr: 8.5, changePct: 6.5, sma20: 36.0 },
      { code: 'SQQQ', name: '那指3倍做空', market: 'US', kind: 'us_etf', price: 41.5, vwap: 41.2, open: 40.5, high: 41.8, low: 40.3, atr: 5.0, changePct: 5.8, sma20: 39.0 },
    ],
    priceMap: { SOXS: 38.9, SQQQ: 41.5 },
    macro: { qqqChg: -2.0, soxChg: -5.0 },
  });
  const heldCodes = Object.keys(pt.positions);
  assert.equal(heldCodes.length, 1, 'Must hold at most 1 leveraged ETF from US_TECH_LEV_SHORT');
  assert.ok(res.blockedReasons.some(r => r.includes('同向高相關槓桿群組')));
});

test('PT.7 Anti-chasing gate rejects VWAP overextension and Stockbee upper-wick distribution', () => {
  const overVwap = PaperTrader.scoreCandidate({
    code: 'SOXL', market: 'US', kind: 'us_etf', price: 54.0, vwap: 50.0, changePct: 9.0, sma20: 45.0,
  }, { qqqChg: 1.5, soxChg: 2.5 });
  assert.equal(overVwap.score, -99);

  const upperWick = PaperTrader.scoreCandidate({
    code: 'NVDA', market: 'US', kind: 'us_stock', price: 102.0, open: 101.0, high: 110.0, low: 100.0, changePct: 3.0, sma20: 98.0,
  }, { qqqChg: 1.0, soxChg: 1.2 });
  assert.equal(upperWick.score, -99);
});

test('PT.8 Drawdown circuit breaker halts new entries (10% conservative / 20% aggressive)', () => {
  const pt = PaperTrader.createInitialState('2026-12-22', 'conservative');
  pt.peakEquity = 50000;
  pt.cash = 44000; // 12% drawdown >= 10%
  const res = PaperTrader.evaluateStep(pt, {
    nowMs: Date.parse('2026-12-23T09:15:00+08:00'),
    nowIso: '2026-12-23T09:15:00+08:00',
    dateStr: '2026-12-23',
    twOpen: true,
    usOpen: false,
    mins: 555,
    candidates: [
      { code: '2330', name: '台積電', market: 'TW', kind: 'stock', price: 2100, changePct: 2.5, judgeScore: 3.5, arrangement: '多頭排列', bias20: 2.0, streak: 3, amt1Yi: 5.0 },
    ],
    priceMap: { '2330': 2100 },
    macro: { pUp: 0.65, pDown: 0.15 },
  });
  assert.equal(res.traded, false);
  assert.ok(res.blockedReasons.some(r => r.includes('熔斷保護')));
});

test('PT.9 Option B aggressive pyramiding adds 50% at +1.0R and moves stop to breakeven', () => {
  const pt = PaperTrader.createInitialState('2026-12-23', 'aggressive');
  const buy = PaperTrader.executeBuy(pt, { code: '2330', name: '台積電', market: 'TW', kind: 'stock', price: 1000, atr: 25 }, 16000, '2026-12-23T09:10:00+08:00', '2026-12-23', '初始建倉');
  assert.ok(buy);
  const initShares = pt.positions['2330'].shares;
  const stopPx = pt.positions['2330'].stopPrice;
  const oneRUp = Math.ceil(pt.positions['2330'].avgCost + (pt.positions['2330'].avgCost - stopPx) * 1.15);

  const res = PaperTrader.evaluateStep(pt, {
    nowMs: Date.parse('2026-12-23T10:30:00+08:00'),
    nowIso: '2026-12-23T10:30:00+08:00',
    dateStr: '2026-12-23',
    twOpen: true,
    usOpen: false,
    mins: 630,
    candidates: [],
    priceMap: { '2330': oneRUp },
    macro: { pUp: 0.6, pDown: 0.2 },
  });
  assert.equal(res.traded, true);
  assert.equal(res.actions[0].tag, '盈利加碼');
  assert.ok(pt.positions['2330'].shares > initShares);
  assert.equal(pt.positions['2330'].pyramided, true);
  assert.ok(pt.positions['2330'].stopPrice >= pt.positions['2330'].avgCost);
});

test('PT.10 TAIFEX Micro-TAIEX Futures (TMF) after-hours night SHORT open, margin & profit close', () => {
  const pt = PaperTrader.createInitialState('2026-12-23', 'aggressive');
  const nightRes = PaperTrader.evaluateStep(pt, {
    nowMs: Date.parse('2026-12-23T15:15:00+08:00'),
    nowIso: '2026-12-23T15:15:00+08:00',
    dateStr: '2026-12-23',
    twOpen: false,
    futDayOpen: false,
    futNightOpen: true,
    usOpen: false,
    mins: 915,
    candidates: [
      { code: 'TMF', name: '微型臺指期貨', market: 'TW_FUT', kind: 'futures', price: 37200, changePct: -1.1, high: 37500, low: 37150, isNight: true },
    ],
    priceMap: { TMF: 37200 },
    macro: { qqqChg: -1.5, soxChg: -2.2, flashBull: 0, flashBear: 3 },
  });
  assert.equal(nightRes.traded, true);
  assert.ok(pt.positions.TMF);
  assert.equal(pt.positions.TMF.direction, 'SHORT');
  assert.equal(pt.positions.TMF.marginLocked, 35050);
  assert.ok(pt.cash < 15000 && pt.cash > 14800);

  // Price drops 300 pts in favor of SHORT -> +3,000 TWD gross profit
  const stats = PaperTrader.computePortfolioStats(pt, { TMF: 36900 });
  assert.ok(stats.equity > 52800, `Expected equity > 52800, got ${stats.equity}`);

  // Close manually and verify margin + profit returned to cash
  const closeTrade = PaperTrader.executeSell(pt, 'TMF', 36900, 1, '2026-12-23T16:00:00+08:00', '2026-12-23', '獲利了結', '夜盤空單獲利平倉');
  assert.ok(closeTrade && closeTrade.realizedPnl > 2800);
  assert.equal(pt.positions.TMF, undefined);
  assert.ok(pt.cash > 52800);
});

test('PT.11 TAIFEX TMF forced liquidation when equity breaches maintenance margin (26,900)', () => {
  const pt = PaperTrader.createInitialState('2026-12-23', 'aggressive');
  PaperTrader.executeFuturesOpen(pt, { code: 'TMF', price: 37000 }, 1, 'LONG', '2026-12-23T15:10:00+08:00', '2026-12-23', '測試開倉');
  assert.ok(pt.positions.TMF);
  // Crash 2,400 pts (-24,000 TWD) -> equity ~26,000 <= 26,900 maintenance margin -> forced liquidation
  const liqRes = PaperTrader.evaluateStep(pt, {
    nowMs: Date.parse('2026-12-23T15:40:00+08:00'),
    nowIso: '2026-12-23T15:40:00+08:00',
    dateStr: '2026-12-23',
    twOpen: false,
    futDayOpen: false,
    futNightOpen: true,
    usOpen: false,
    mins: 940,
    candidates: [],
    priceMap: { TMF: 34600 },
    macro: {},
  });
  assert.equal(liqRes.traded, true);
  assert.equal(liqRes.actions[0].tag, '斷頭強平');
  assert.equal(pt.positions.TMF, undefined);
});

test('PT.12 Custom initial cash and custom target equity validation & progress calculation', () => {
  const ptDefaultTgt = PaperTrader.createInitialState('2026-12-23', 'aggressive', 200000);
  assert.equal(ptDefaultTgt.traderName, '巴肥特');
  assert.equal(ptDefaultTgt.initialCash, 200000);
  assert.equal(ptDefaultTgt.cash, 200000);
  assert.equal(ptDefaultTgt.targetEquity, 400000);

  const ptCustom = PaperTrader.createInitialState('2026-12-23', 'aggressive', 100000, 150000);
  assert.equal(ptCustom.initialCash, 100000);
  assert.equal(ptCustom.targetEquity, 150000);
  ptCustom.cash = 125000;
  const stats = PaperTrader.computePortfolioStats(ptCustom, {});
  assert.equal(stats.totalPnl, 25000);
  assert.equal(stats.progressPct, 50);

  // Invalid target <= initialCash falls back to 2x initialCash
  const ptFallback = PaperTrader.createInitialState('2026-12-23', 'aggressive', 100000, 80000);
  assert.equal(ptFallback.targetEquity, 200000);
});

test('PT.13 Holding TMF futures no longer blocks spot US/TW entries & +80pt breakeven stop moves up', () => {
  const pt = PaperTrader.createInitialState('2026-12-23', 'aggressive');
  PaperTrader.executeFuturesOpen(pt, { code: 'TMF', price: 37500 }, 1, 'LONG', '2026-12-23T15:10:00+08:00', '2026-12-23', '微台建倉');
  assert.ok(pt.positions.TMF);
  // TMF +90 pts triggers breakeven stop move (+15 pts above entry), AND remaining cash ~14.9k can buy NVDA during US open
  const res = PaperTrader.evaluateStep(pt, {
    nowMs: Date.parse('2026-12-23T23:00:00+08:00'),
    nowIso: '2026-12-23T23:00:00+08:00',
    dateStr: '2026-12-23',
    twOpen: false,
    futDayOpen: false,
    futNightOpen: true,
    usOpen: true,
    usMins: 600,
    fxRate: 33.0,
    candidates: [
      { code: 'NVDA', name: '輝達', market: 'US', kind: 'us_stock', price: 140, changePct: 2.8, vwap: 138.5, rvol: 1.8, rsi: 62, sma20: 135, atr: 4.0 },
    ],
    priceMap: { TMF: 37595, NVDA: 140 },
    macro: { qqqChg: 1.2, soxChg: 2.0, vix: 16, flashBull: 2, flashBear: 0 },
  });
  assert.ok(pt.positions.TMF.stopPrice > pt.positions.TMF.avgCost, 'TMF stop should move above entry after +80 pts');
  assert.ok(pt.positions.NVDA, `Remaining cash should be allowed to buy NVDA while holding TMF (blocked: ${res.blockedReasons.join(',')})`);
});

test('PT.14 Trade timestamp formatter always renders Asia/Taipei time for both UTC and +08:00', () => {
  assert.equal(PaperTrader.fmtTradeTs('2026-12-23T15:35:12.000Z'), '12-23 23:35');
  assert.equal(PaperTrader.fmtTradeTs('2026-12-23T14:34:00.000Z'), '12-23 22:34');
  assert.equal(PaperTrader.fmtTradeTs('2026-12-23T23:35:00+08:00'), '12-23 23:35');
});

test('PT.15 Pre-close cross-market capital rotation clears weak positions and trims oversized winners to free cash', () => {
  const pt = PaperTrader.createInitialState('2026-12-23', 'aggressive');
  pt.cash = 100;
  // Weak US position (-0.2R) + Strong US winner (+1.2R, >50% equity)
  pt.positions.WEAK = {
    code: 'WEAK', name: 'WeakCo', market: 'US', currency: 'USD', kind: 'us_stock',
    shares: 10, avgCost: 50, highPrice: 50.5, lastPrice: 49.5, stopPct: 5, stopPrice: 47.5,
    entryFxRate: 32, entryFee: 16, costTwd: 16016, halfTpDone: false, pyramided: false,
  };
  pt.positions.WIN = {
    code: 'WIN', name: 'WinnerCo', market: 'US', currency: 'USD', kind: 'us_stock',
    shares: 10, avgCost: 100, highPrice: 106, lastPrice: 106, stopPct: 5, stopPrice: 95,
    entryFxRate: 32, entryFee: 32, costTwd: 32032, halfTpDone: false, pyramided: false,
  };
  const res = PaperTrader.evaluateStep(pt, {
    nowIso: '2026-12-24T04:35:00+08:00', nowMs: Date.parse('2026-12-24T04:35:00+08:00'),
    dateStr: '2026-12-24', usDate: '2026-12-23',
    twOpen: false, usOpen: true, futDayOpen: false, futNightOpen: false,
    mins: 275, usMins: 935, fxRate: 32,
    candidates: [], priceMap: { WEAK: 49.5, WIN: 106 },
    macro: { qqqChg: 0.5, soxChg: 0.8, vix: 17, flashBull: 1, flashBear: 0 },
  });
  assert.equal(res.traded, true);
  assert.equal(pt.positions.WEAK, undefined, 'Weak US position (< +0.8R) should be closed at pre-close');
  assert.ok(pt.positions.WIN, 'Strong US winner (>= +0.8R) should remain open overnight');
  assert.equal(pt.positions.WIN.shares, 5, 'Oversized winner (>50% equity) should trim 50% to free cash');
  assert.equal(pt.positions.WIN.halfTpDone, true);
  assert.ok(pt.positions.WIN.stopPrice > pt.positions.WIN.avgCost, 'Remaining winner stop should move to breakeven');
  assert.ok(pt.cash > 30000, `Cash should be freed for next-day TWSE/TMF (got ${pt.cash})`);
  assert.ok(pt.trades.some(t => t.tag === '尾盤換現' && t.code === 'WEAK'));
  assert.ok(pt.trades.some(t => t.tag === '尾盤減碼留強' && t.code === 'WIN'));
});

test('PT.16 Cloud ledger is Single Source of Truth unless local customConfig is enabled', () => {
  const localNewer = { updatedAt: '2026-12-24T19:22:00+08:00', cash: 1000, positions: { NVDA: {} }, customConfig: false };
  const cloudAuthoritative = { updatedAt: '2026-12-24T19:20:03+08:00', cash: 59, positions: { VSNT: {}, CAH: {} } };
  assert.equal(PaperTrader.shouldApplyCloudState(localNewer, cloudAuthoritative, false), true, 'Cloud state must override drifted local timestamp when not customConfig');
  const localCustom = { ...localNewer, customConfig: true };
  assert.equal(PaperTrader.shouldApplyCloudState(localCustom, cloudAuthoritative, false), false, 'Auto-sync must preserve local customConfig');
  assert.equal(PaperTrader.shouldApplyCloudState(localCustom, cloudAuthoritative, true), true, 'Manual sync button must still restore cloud ledger');
});
