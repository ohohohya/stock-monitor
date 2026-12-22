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

  // During US selloff (QQQ -2%, SOX -5%), inverse SOXS (+14%) is selected while weak NVDA (-4%) is rejected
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
      { code: 'SOXS', name: '費半3倍做空', market: 'US', kind: 'us_etf', price: 24.5, changePct: 14.2, rsi: 68, sma20: 21.0 },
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
