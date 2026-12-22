import test from 'node:test';
import assert from 'node:assert/strict';
import PaperTrader from '../frontend/paper_trader.js';

test('PT.1 Odd-lot buy/sell fees (2.8折 min 1 TWD), ETF 0.1% vs stock 0.3% tax, and 0.1% slippage', () => {
  const buy = PaperTrader.calcBuyFill(100, 100); // fill=100.1, gross=10010, fee=floor(10010*0.001425*0.28)=3
  assert.equal(buy.fillPrice, 100.1);
  assert.equal(buy.gross, 10010);
  assert.equal(buy.fee, 3);
  assert.equal(buy.totalCost, 10013);

  const tinyBuy = PaperTrader.calcBuyFill(20, 1); // min 1 TWD fee
  assert.equal(tinyBuy.fee, 1);

  const sellEtf = PaperTrader.calcSellFill(100, 100, 'etf', { code: '0050' }); // fill=99.9, gross=9990, fee=3, tax=9
  assert.equal(sellEtf.fillPrice, 99.9);
  assert.equal(sellEtf.tax, 9);
  assert.equal(sellEtf.netProceeds, 9990 - 3 - 9);

  const sellStock = PaperTrader.calcSellFill(100, 100, 'stock', { code: '2330' }); // tax=29
  assert.equal(sellStock.tax, 29);
  assert.equal(sellStock.netProceeds, 9990 - 3 - 29);
});

test('PT.2 No trading when market closed, no negative cash, -3.5% hard stop-loss & 30m cooldown', () => {
  const pt = PaperTrader.createInitialState('2026-12-23');
  assert.equal(pt.traderName, '平行宇宙的我');
  assert.equal(pt.cash, 50000);

  const cand = {
    code: '2330', name: '台積電', kind: 'stock', price: 2100, changePct: 2.5,
    judgeScore: 3.5, arrangement: '多頭排列', bias20: 2.0, streak: 3, amt1Yi: 5.0,
  };

  // Market closed -> MUST NOT trade
  const closedRes = PaperTrader.evaluateStep(pt, {
    nowMs: 1_700_000_000_000, nowIso: '2026-12-23T08:30:00+08:00', dateStr: '2026-12-23',
    twOpen: false, mins: 510, candidates: [cand], priceMap: { '2330': 2100 }, macro: { pUp: 0.65, pDown: 0.15 },
  });
  assert.equal(closedRes.traded, false);
  assert.equal(pt.cash, 50000);

  // Market open -> buys odd-lot within 45% budget and cash stays >= 0
  const openRes = PaperTrader.evaluateStep(pt, {
    nowMs: 1_700_000_000_000, nowIso: '2026-12-23T09:15:00+08:00', dateStr: '2026-12-23',
    twOpen: true, mins: 555, candidates: [cand], priceMap: { '2330': 2100 }, macro: { pUp: 0.65, pDown: 0.15 },
  });
  assert.equal(openRes.traded, true);
  assert.ok(pt.cash >= 0);
  assert.ok(pt.positions['2330'].shares >= 1);

  // Price drops -4% -> triggers -3.5% hard stop-loss & sets 30-min cooldown
  const dropPx = Math.round(pt.positions['2330'].avgCost * 0.96);
  const stopRes = PaperTrader.evaluateStep(pt, {
    nowMs: 1_700_000_600_000, nowIso: '2026-12-23T09:25:00+08:00', dateStr: '2026-12-23',
    twOpen: true, mins: 565, candidates: [{ ...cand, price: dropPx }], priceMap: { '2330': dropPx }, macro: { pUp: 0.65, pDown: 0.15 },
  });
  assert.equal(stopRes.traded, true);
  assert.equal(pt.positions['2330'], undefined);
  assert.equal(pt.losses, 1);
  assert.ok(pt.cooldowns['2330'] > 1_700_000_600_000);

  // Immediately next minute -> cooldown blocks re-entry on same ticker
  const coolRes = PaperTrader.evaluateStep(pt, {
    nowMs: 1_700_000_660_000, nowIso: '2026-12-23T09:26:00+08:00', dateStr: '2026-12-23',
    twOpen: true, mins: 566, candidates: [cand], priceMap: { '2330': 2100 }, macro: { pUp: 0.65, pDown: 0.15 },
  });
  assert.equal(coolRes.traded, false);
});

test('PT.3 5-day strict walk-forward replay conserves equity and completes cleanly', () => {
  // Build 15 days of synthetic uptrend bars for 2 tickers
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
  assert.equal(Object.keys(res.state.positions).length, 0, 'Final day must liquidate all positions');
  assert.ok(res.state.trades.length >= 2);
  assert.equal(res.stats.equity, Math.round(res.state.cash));
});
