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
  assert.equal(pt.traderName, '平行宇宙的我');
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
  // High-ATR 3x ETF (ATR=8.5 on $39 price -> clamped to 8.0% stop) -> 2% risk on 50k = 1000 / 0.08 = 12,500 TWD (strictly below 28% single cap 14,000)
  const hiVol = PaperTrader.calcAtrPositionBudget(50000, 50000, { code: 'SOXS', price: 39.0, atr: 8.5 }, 2.0);
  assert.equal(hiVol.stopPct, 8.0);
  assert.equal(hiVol.budget, 12500);
  assert.equal(hiVol.bindingConstraint, 'ATR風控');

  // Low-ATR regular stock (ATR=1.5 on $100 -> 2.5% floor stop) -> risk sizing 40,000 capped by 38% single cap = 19,000
  const loVol = PaperTrader.calcAtrPositionBudget(50000, 50000, { code: 'NVDA', price: 100.0, atr: 1.5 }, 2.0);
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
  // Overextended > +6% above VWAP on leveraged ETF -> rejected
  const overVwap = PaperTrader.scoreCandidate({
    code: 'SOXL', market: 'US', kind: 'us_etf', price: 54.0, vwap: 50.0, changePct: 9.0, sma20: 45.0,
  }, { qqqChg: 1.5, soxChg: 2.5 });
  assert.equal(overVwap.score, -99);

  // Heavy upper wick (CLV = (102-100)/(110-100) = 0.20 < 0.35) -> rejected
  const upperWick = PaperTrader.scoreCandidate({
    code: 'NVDA', market: 'US', kind: 'us_stock', price: 102.0, open: 101.0, high: 110.0, low: 100.0, changePct: 3.0, sma20: 98.0,
  }, { qqqChg: 1.0, soxChg: 1.2 });
  assert.equal(upperWick.score, -99);
});

test('PT.8 Drawdown circuit breaker halts new entries at >=10% drawdown', () => {
  const pt = PaperTrader.createInitialState('2026-12-22');
  pt.peakEquity = 50000;
  pt.cash = 44000; // 12% drawdown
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
