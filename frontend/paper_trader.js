/* Private-only Virtual Senior Stock Trader ("平行宇宙的我") — TW + US 100% paper trading, zero real brokerage orders. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PaperTrader = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TRADER_NAME = '平行宇宙的我';
  const INITIAL_CASH = 50000;
  const TARGET_EQUITY = 100000;
  const CHALLENGE_DAYS = 5;
  const FEE_RATE = 0.001425;
  const FEE_DISC = 0.28;
  const US_FEE_RATE = 0.001; // 0.1% realistic US sub-brokerage commission
  const SLIPPAGE = 0.001; // 0.1% realistic slippage
  const STOP_LOSS_PCT = -3.5;
  const LEV_US_STOP_LOSS_PCT = -5.0; // 2x/3x US ETFs need slightly wider intraday stop
  const TRAIL_ACTIVATE_PCT = 5.0;
  const TRAIL_PULLBACK_PCT = 2.5;
  const HALF_TP_PCT = 8.5;
  const MAX_POSITIONS = 3;
  const COOLDOWN_MS = 30 * 60 * 1000;
  const DEFAULT_FX = 33.0;

  const US_UNIVERSE = [
    { code: 'NVDA', name: '輝達', tv: 'NASDAQ:NVDA', kind: 'us_stock' },
    { code: 'TSM', name: '台積電ADR', tv: 'NYSE:TSM', kind: 'us_stock' },
    { code: 'AVGO', name: '博通', tv: 'NASDAQ:AVGO', kind: 'us_stock' },
    { code: 'AMD', name: '超微', tv: 'NASDAQ:AMD', kind: 'us_stock' },
    { code: 'MU', name: '美光', tv: 'NASDAQ:MU', kind: 'us_stock' },
    { code: 'ARM', name: '安謀', tv: 'NASDAQ:ARM', kind: 'us_stock' },
    { code: 'ASML', name: '艾司摩爾', tv: 'NASDAQ:ASML', kind: 'us_stock' },
    { code: 'PLTR', name: 'Palantir', tv: 'NASDAQ:PLTR', kind: 'us_stock' },
    { code: 'MRVL', name: '邁威爾', tv: 'NASDAQ:MRVL', kind: 'us_stock' },
    { code: 'SMCI', name: '美超微', tv: 'NASDAQ:SMCI', kind: 'us_stock' },
    { code: 'META', name: 'Meta', tv: 'NASDAQ:META', kind: 'us_stock' },
    { code: 'MSFT', name: '微軟', tv: 'NASDAQ:MSFT', kind: 'us_stock' },
    { code: 'GOOGL', name: 'Alphabet', tv: 'NASDAQ:GOOGL', kind: 'us_stock' },
    { code: 'AMZN', name: '亞馬遜', tv: 'NASDAQ:AMZN', kind: 'us_stock' },
    { code: 'AAPL', name: '蘋果', tv: 'NASDAQ:AAPL', kind: 'us_stock' },
    { code: 'TSLA', name: '特斯拉', tv: 'NASDAQ:TSLA', kind: 'us_stock' },
    { code: 'COIN', name: 'Coinbase', tv: 'NASDAQ:COIN', kind: 'us_stock' },
    { code: 'MSTR', name: 'Strategy', tv: 'NASDAQ:MSTR', kind: 'us_stock' },
    { code: 'QQQ', name: '那斯達克100 ETF', tv: 'NASDAQ:QQQ', kind: 'us_etf' },
    { code: 'SPY', name: '標普500 ETF', tv: 'AMEX:SPY', kind: 'us_etf' },
    { code: 'SOXL', name: '費半3倍做多', tv: 'AMEX:SOXL', kind: 'us_etf', lev: 3 },
    { code: 'SOXS', name: '費半3倍做空', tv: 'AMEX:SOXS', kind: 'us_etf', lev: -3, inverse: true },
    { code: 'TQQQ', name: '那指3倍做多', tv: 'NASDAQ:TQQQ', kind: 'us_etf', lev: 3 },
    { code: 'SQQQ', name: '那指3倍做空', tv: 'NASDAQ:SQQQ', kind: 'us_etf', lev: -3, inverse: true },
    { code: 'NVDL', name: '輝達2倍做多', tv: 'NASDAQ:NVDL', kind: 'us_etf', lev: 2 },
  ];

  const US_LEV_CODES = new Set(['SOXL', 'SOXS', 'TQQQ', 'SQQQ', 'NVDL']);
  const US_INVERSE_CODES = new Set(['SOXS', 'SQQQ']);

  function isUsMarket(code, market, kind) {
    if (market === 'US' || String(kind || '').startsWith('us')) return true;
    return /^[A-Z]{1,6}$/.test(String(code || '').trim());
  }

  function isEtfCode(code, kind) {
    if (kind === 'etf' || kind === 'us_etf') return true;
    return /^00\d{3,4}[A-Z]?$/i.test(String(code || '').trim());
  }

  function isUsMarketOpen(nowMs = Date.now()) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        weekday: 'short',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date(nowMs));
      const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
      const wd = map.weekday;
      if (wd === 'Sat' || wd === 'Sun') return { open: false, date: `${map.year}-${map.month}-${map.day}`, mins: 0 };
      const md = `${map.month}-${map.day}`;
      if (md === '12-25' || md === '01-01' || md === '07-04') return { open: false, date: `${map.year}-${map.month}-${map.day}`, mins: 0 };
      const hr = Number(map.hour === '24' ? 0 : map.hour);
      const mins = hr * 60 + Number(map.minute);
      // Regular US session 09:30 (570) to 16:00 (960) ET
      return { open: mins >= 570 && mins <= 960, date: `${map.year}-${map.month}-${map.day}`, mins };
    } catch (e) {
      return { open: false, date: '', mins: 0 };
    }
  }

  function calcBuyFill(price, shares, opts = {}) {
    const p = Number(price);
    const isUs = isUsMarket(opts.code, opts.market, opts.kind);
    const sh = isUs ? Math.round(Number(shares) * 10000) / 10000 : Math.floor(Number(shares));
    if (!(p > 0) || !(isUs ? sh >= 0.01 : sh >= 1)) return null;
    const slip = opts.slippage != null ? Number(opts.slippage) : SLIPPAGE;
    const fx = isUs ? (Number(opts.fxRate) > 0 ? Number(opts.fxRate) : DEFAULT_FX) : 1;
    const fillPrice = Math.round(p * (1 + slip) * 100) / 100;
    const grossNative = fillPrice * sh;
    const grossTwd = Math.round(grossNative * fx);
    const fee = isUs
      ? Math.max(1, Math.floor(grossTwd * US_FEE_RATE))
      : Math.max(1, Math.floor(grossTwd * FEE_RATE * (opts.feeDisc != null ? Number(opts.feeDisc) : FEE_DISC)));
    return {
      fillPrice,
      shares: sh,
      gross: grossTwd,
      grossNative: Math.round(grossNative * 100) / 100,
      fee,
      totalCost: grossTwd + fee,
      fxRate: fx,
      currency: isUs ? 'USD' : 'TWD',
    };
  }

  function calcSellFill(price, shares, kind, opts = {}) {
    const p = Number(price);
    const isUs = isUsMarket(opts.code, opts.market, kind);
    const sh = isUs ? Math.round(Number(shares) * 10000) / 10000 : Math.floor(Number(shares));
    if (!(p > 0) || !(isUs ? sh >= 0.001 : sh >= 1)) return null;
    const slip = opts.slippage != null ? Number(opts.slippage) : SLIPPAGE;
    const fx = isUs ? (Number(opts.fxRate) > 0 ? Number(opts.fxRate) : DEFAULT_FX) : 1;
    const fillPrice = Math.round(p * (1 - slip) * 100) / 100;
    const grossNative = fillPrice * sh;
    const grossTwd = Math.round(grossNative * fx);
    const fee = isUs
      ? Math.max(1, Math.floor(grossTwd * US_FEE_RATE))
      : Math.max(1, Math.floor(grossTwd * FEE_RATE * (opts.feeDisc != null ? Number(opts.feeDisc) : FEE_DISC)));
    const tax = isUs ? 0 : Math.floor(grossTwd * (isEtfCode(opts.code, kind) ? 0.001 : 0.003));
    return {
      fillPrice,
      shares: sh,
      gross: grossTwd,
      grossNative: Math.round(grossNative * 100) / 100,
      fee,
      tax,
      netProceeds: Math.max(0, grossTwd - fee - tax),
      fxRate: fx,
      currency: isUs ? 'USD' : 'TWD',
    };
  }

  function createInitialState(startDate = '') {
    const nowIso = new Date().toISOString();
    return {
      version: 2,
      traderName: TRADER_NAME,
      initialCash: INITIAL_CASH,
      targetEquity: TARGET_EQUITY,
      challengeDays: CHALLENGE_DAYS,
      startDate: startDate || nowIso.slice(0, 10),
      tradingDaysUsed: [],
      status: 'running',
      cash: INITIAL_CASH,
      positions: {},
      trades: [],
      equityCurve: [{ ts: nowIso, date: startDate || nowIso.slice(0, 10), equity: INITIAL_CASH, cash: INITIAL_CASH, marketValue: 0 }],
      cooldowns: {},
      totalFees: 0,
      totalTax: 0,
      wins: 0,
      losses: 0,
      realizedPnl: 0,
      lastFxRate: DEFAULT_FX,
      lastScanAt: null,
      lastScanSummary: '待掃描（支援台股＋美股）',
      universeCount: 0,
      updatedAt: nowIso,
      source: 'browser',
    };
  }

  function computePortfolioStats(pt, priceMap = {}, fxRate = null) {
    const cash = Number(pt?.cash ?? INITIAL_CASH);
    const liveFx = Number(fxRate || pt?.lastFxRate || DEFAULT_FX);
    let marketValue = 0;
    let unrealizedPnl = 0;
    const positionsList = [];
    for (const pos of Object.values(pt?.positions || {})) {
      if (!pos || !(pos.shares > 0)) continue;
      const isUs = isUsMarket(pos.code, pos.market, pos.kind);
      const livePx = Number(priceMap[pos.code] ?? pos.lastPrice ?? pos.avgCost);
      const sellEst = calcSellFill(livePx, pos.shares, pos.kind, {
        code: pos.code,
        market: isUs ? 'US' : 'TW',
        fxRate: liveFx,
        slippage: 0,
      });
      const netVal = sellEst ? sellEst.netProceeds : Math.round(livePx * pos.shares * (isUs ? liveFx : 1));
      const entryFx = isUs ? (Number(pos.entryFxRate) || liveFx) : 1;
      const costBasis = pos.costTwd != null
        ? Number(pos.costTwd)
        : Math.round(pos.avgCost * pos.shares * entryFx) + (pos.entryFee || 0);
      const pnl = netVal - costBasis;
      const pnlPct = costBasis > 0 ? (pnl / costBasis) * 100 : 0;
      const highPx = Math.max(Number(pos.highPrice || pos.avgCost), livePx);
      const stopPct = US_LEV_CODES.has(pos.code) ? LEV_US_STOP_LOSS_PCT : STOP_LOSS_PCT;
      const stopPx = Math.round(pos.avgCost * (1 + stopPct / 100) * 100) / 100;
      const trailActive = ((highPx / pos.avgCost) - 1) * 100 >= TRAIL_ACTIVATE_PCT;
      const trailStopPx = trailActive ? Math.round(highPx * (1 - TRAIL_PULLBACK_PCT / 100) * 100) / 100 : null;
      marketValue += netVal;
      unrealizedPnl += pnl;
      positionsList.push({
        ...pos,
        market: isUs ? 'US' : 'TW',
        currency: isUs ? 'USD' : 'TWD',
        livePx,
        marketValue: netVal,
        pnl,
        pnlPct,
        highPx,
        stopPx,
        trailActive,
        trailStopPx,
      });
    }
    const equity = Math.round(cash + marketValue);
    const initial = Number(pt?.initialCash || INITIAL_CASH);
    const target = Number(pt?.targetEquity || TARGET_EQUITY);
    const totalPnl = equity - initial;
    const totalPnlPct = initial > 0 ? (totalPnl / initial) * 100 : 0;
    const progressPct = target > initial ? Math.max(0, Math.min(100, ((equity - initial) / (target - initial)) * 100)) : 0;
    const closedCount = (pt?.wins || 0) + (pt?.losses || 0);
    const winRate = closedCount > 0 ? ((pt.wins || 0) / closedCount) * 100 : null;
    const investedPct = equity > 0 ? (marketValue / equity) * 100 : 0;
    return {
      cash: Math.round(cash),
      marketValue: Math.round(marketValue),
      equity,
      totalPnl,
      totalPnlPct,
      unrealizedPnl: Math.round(unrealizedPnl),
      realizedPnl: Math.round(pt?.realizedPnl || 0),
      progressPct,
      winRate,
      closedCount,
      investedPct,
      fxRate: liveFx,
      positionsList,
    };
  }

  function scoreCandidate(cand, macro = {}) {
    if (!cand) return { score: -99, reasons: [] };
    const isUs = isUsMarket(cand.code, cand.market, cand.kind);
    const px = Number(cand.price || 0);
    const chg = Number(cand.changePct ?? 0);
    if (isUs ? !(px >= 2) : !(px >= 10)) return { score: -99, reasons: [] };
    if (!isUs && (chg >= 9.4 || chg <= -9.4)) return { score: -99, reasons: ['漲跌停鎖死略過'] };

    let score = 0;
    const reasons = [];

    if (isUs) {
      const isInv = US_INVERSE_CODES.has(cand.code);
      const qqqChg = Number(macro.qqqChg ?? 0);
      const soxChg = Number(macro.soxChg ?? 0);
      const usBearish = qqqChg <= -1.2 || soxChg <= -2.0;
      const rsi = cand.rsi != null ? Number(cand.rsi) : null;
      const aboveSma20 = cand.sma20 != null && px > Number(cand.sma20);
      const macdBull = cand.macd != null && cand.macdSig != null && Number(cand.macd) > Number(cand.macdSig);

      if (isInv) {
        if (usBearish && chg >= 1.5) {
          score += 3.2;
          reasons.push(`美股轉弱(QQQ ${qqqChg.toFixed(1)}%)反向做空動能+${chg.toFixed(1)}%`);
          if (chg >= 5.0) { score += 1.0; reasons.push('空方趨勢加速'); }
          if (aboveSma20) { score += 0.8; reasons.push('站上20日線'); }
        } else {
          return { score: -99, reasons: ['美股未明顯轉空'] };
        }
      } else {
        if (usBearish && chg < 1.5) return { score: -99, reasons: ['美股偏空略過弱勢多單'] };
        if (chg >= 1.5 && chg <= 12.0) { score += 1.8; reasons.push(`盤中強勢+${chg.toFixed(1)}%`); }
        else if (chg > 12.0) { score += 0.7; reasons.push(`急漲+${chg.toFixed(1)}%`); }
        else if (chg < -2.0) { score -= 1.5; }
        if (aboveSma20) { score += 1.0; reasons.push('站上MA20'); }
        if (macdBull) { score += 0.9; reasons.push('MACD偏多'); }
        if (rsi != null && rsi >= 52 && rsi <= 74) { score += 0.8; reasons.push(`RSI ${Math.round(rsi)}強勢區`); }
        else if (rsi != null && rsi > 80) { score -= 1.0; reasons.push('RSI過熱'); }
        if (US_LEV_CODES.has(cand.code) && qqqChg >= 0.8 && chg >= 1.5) {
          score += 1.2;
          reasons.push('美股強多啟動槓桿衝刺');
        }
      }
      return { score: Math.round(score * 100) / 100, reasons };
    }

    // TW market scoring
    const isInverse = cand.code === '00632R';
    const isLeveraged = cand.code === '00631L' || cand.code === '00685L';
    const pUp = Number(macro.pUp ?? 0.45);
    const pDown = Number(macro.pDown ?? 0.30);

    if (isInverse) {
      if (pDown >= 0.55) {
        score += 3.5;
        reasons.push(`大盤V2偏空(${Math.round(pDown * 100)}%)啟用反向避險`);
      } else {
        return { score: -99, reasons: ['大盤未達偏空門檻'] };
      }
    } else {
      if (pDown >= 0.55) return { score: -99, reasons: ['大盤V2偏空禁開新多單'] };
      if (cand.judgeScore != null && Number.isFinite(Number(cand.judgeScore))) {
        score += Number(cand.judgeScore) * 0.7;
        if (cand.judgeScore >= 2) reasons.push(`技術評分+${cand.judgeScore.toFixed(1)}`);
      }
      if (cand.arrangement === '多頭排列') { score += 1.2; reasons.push('均線多頭排列'); }
      else if (cand.arrangement === '空頭排列') { score -= 1.5; }
      if (chg >= 1.2 && chg <= 7.5) { score += 1.4; reasons.push(`盤中強勢+${chg.toFixed(1)}%`); }
      else if (chg > 7.5) { score += 0.4; reasons.push(`漲幅已大+${chg.toFixed(1)}%`); }
      else if (chg < -2.0) { score -= 1.2; }
      if (cand.streak != null && cand.streak >= 2) { score += 0.9; reasons.push(`法人連買${cand.streak}日`); }
      if (cand.amt1Yi != null && cand.amt1Yi >= 2) { score += 1.1; reasons.push(`法人單日買超${cand.amt1Yi.toFixed(1)}億`); }
      if (cand.bias20 != null && cand.bias20 > 12) { score -= 1.2; reasons.push('乖離過熱扣分'); }
      if (isLeveraged && pUp >= 0.55) { score += 1.5; reasons.push(`大盤V2偏多(${Math.round(pUp * 100)}%)正2加碼`); }
    }
    return { score: Math.round(score * 100) / 100, reasons };
  }

  function executeBuy(pt, cand, budgetTwd, nowIso, dateStr, reason, fxRate = DEFAULT_FX) {
    if (!pt || !cand || !(cand.price > 0) || !(budgetTwd > 0)) return null;
    const isUs = isUsMarket(cand.code, cand.market, cand.kind);
    const fx = isUs ? (Number(fxRate) > 0 ? Number(fxRate) : DEFAULT_FX) : 1;
    const avail = Math.min(Number(pt.cash || 0), Number(budgetTwd));
    const estUnitTwd = cand.price * (1 + SLIPPAGE) * fx * (1 + (isUs ? US_FEE_RATE : FEE_RATE * FEE_DISC));
    let shares = isUs
      ? Math.floor(((avail - 5) / estUnitTwd) * 10000) / 10000
      : Math.floor((avail - 2) / estUnitTwd);
    if (isUs ? shares < 0.01 : shares < 1) return null;

    let fill = calcBuyFill(cand.price, shares, { code: cand.code, market: isUs ? 'US' : 'TW', kind: cand.kind, fxRate: fx });
    while (fill && fill.totalCost > pt.cash && (isUs ? shares > 0.02 : shares > 1)) {
      shares = isUs ? Math.round((shares - 0.01) * 10000) / 10000 : shares - 1;
      fill = calcBuyFill(cand.price, shares, { code: cand.code, market: isUs ? 'US' : 'TW', kind: cand.kind, fxRate: fx });
    }
    if (!fill || fill.totalCost > pt.cash) return null;

    pt.cash = Math.round((pt.cash - fill.totalCost) * 100) / 100;
    pt.totalFees = Math.round(((pt.totalFees || 0) + fill.fee) * 100) / 100;
    if (isUs) pt.lastFxRate = fx;

    const prev = pt.positions[cand.code];
    if (prev && prev.shares > 0) {
      const totalShares = Math.round((prev.shares + fill.shares) * 10000) / 10000;
      const newAvg = ((prev.avgCost * prev.shares) + (fill.fillPrice * fill.shares)) / totalShares;
      prev.shares = totalShares;
      prev.avgCost = Math.round(newAvg * 100) / 100;
      prev.highPrice = Math.max(prev.highPrice || newAvg, fill.fillPrice);
      prev.lastPrice = cand.price;
      prev.entryFee = (prev.entryFee || 0) + fill.fee;
      prev.costTwd = (prev.costTwd || Math.round(prev.avgCost * prev.shares * (isUs ? fx : 1))) + fill.totalCost;
    } else {
      pt.positions[cand.code] = {
        code: cand.code,
        name: cand.name || cand.code,
        market: isUs ? 'US' : 'TW',
        currency: isUs ? 'USD' : 'TWD',
        kind: isUs ? (cand.kind || 'us_stock') : (isEtfCode(cand.code, cand.kind) ? 'etf' : 'stock'),
        shares: fill.shares,
        avgCost: fill.fillPrice,
        highPrice: fill.fillPrice,
        lastPrice: cand.price,
        entryFxRate: fx,
        entryFee: fill.fee,
        costTwd: fill.totalCost,
        entryTime: nowIso,
        entryDate: dateStr,
        entryReason: reason,
        halfTpDone: false,
      };
    }

    const trade = {
      id: `T${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: nowIso,
      date: dateStr,
      market: isUs ? 'US' : 'TW',
      currency: isUs ? 'USD' : 'TWD',
      fxRate: fx,
      side: 'BUY',
      tag: '買進',
      code: cand.code,
      name: cand.name || cand.code,
      shares: fill.shares,
      price: fill.fillPrice,
      gross: fill.gross,
      fee: fill.fee,
      tax: 0,
      net: -fill.totalCost,
      realizedPnl: null,
      realizedPnlPct: null,
      reason,
    };
    pt.trades.unshift(trade);
    if (pt.trades.length > 150) pt.trades.length = 150;
    pt.updatedAt = nowIso;
    return trade;
  }

  function executeSell(pt, code, price, sharesToSell, nowIso, dateStr, tag, reason, nowMs = Date.now(), fxRate = DEFAULT_FX) {
    const pos = pt?.positions?.[code];
    if (!pos || !(pos.shares > 0) || !(price > 0)) return null;
    const isUs = isUsMarket(pos.code, pos.market, pos.kind);
    const fx = isUs ? (Number(fxRate || pt.lastFxRate) > 0 ? Number(fxRate || pt.lastFxRate) : DEFAULT_FX) : 1;
    const sh = isUs
      ? Math.min(pos.shares, Math.max(0.001, Math.round(Number(sharesToSell || pos.shares) * 10000) / 10000))
      : Math.min(pos.shares, Math.max(1, Math.floor(sharesToSell || pos.shares)));
    const fill = calcSellFill(price, sh, pos.kind, { code, market: isUs ? 'US' : 'TW', fxRate: fx });
    if (!fill) return null;

    const ratio = sh / pos.shares;
    const entryFx = isUs ? (Number(pos.entryFxRate) || fx) : 1;
    const totalCostBasis = pos.costTwd != null ? Number(pos.costTwd) : (Math.round(pos.avgCost * pos.shares * entryFx) + (pos.entryFee || 0));
    const costBasis = Math.round(totalCostBasis * ratio);
    const realizedPnl = fill.netProceeds - costBasis;
    const realizedPnlPct = costBasis > 0 ? Math.round((realizedPnl / costBasis) * 10000) / 100 : 0;

    pt.cash = Math.round((pt.cash + fill.netProceeds) * 100) / 100;
    pt.totalFees = Math.round(((pt.totalFees || 0) + fill.fee) * 100) / 100;
    pt.totalTax = Math.round(((pt.totalTax || 0) + fill.tax) * 100) / 100;
    pt.realizedPnl = Math.round(((pt.realizedPnl || 0) + realizedPnl) * 100) / 100;
    if (realizedPnl >= 0) pt.wins = (pt.wins || 0) + 1;
    else pt.losses = (pt.losses || 0) + 1;

    if (sh >= pos.shares - 1e-6) {
      delete pt.positions[code];
    } else {
      pos.shares = isUs ? Math.round((pos.shares - sh) * 10000) / 10000 : (pos.shares - sh);
      pos.costTwd = Math.max(0, totalCostBasis - costBasis);
      pos.entryFee = Math.max(0, (pos.entryFee || 0) - Math.round((pos.entryFee || 0) * ratio));
      pos.lastPrice = price;
    }

    if (tag === '停損') {
      pt.cooldowns = pt.cooldowns || {};
      pt.cooldowns[code] = nowMs + COOLDOWN_MS;
    }

    const trade = {
      id: `T${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: nowIso,
      date: dateStr,
      market: isUs ? 'US' : 'TW',
      currency: isUs ? 'USD' : 'TWD',
      fxRate: fx,
      side: 'SELL',
      tag: tag || '賣出',
      code,
      name: pos.name || code,
      shares: sh,
      price: fill.fillPrice,
      gross: fill.gross,
      fee: fill.fee,
      tax: fill.tax,
      net: fill.netProceeds,
      realizedPnl,
      realizedPnlPct,
      reason,
    };
    pt.trades.unshift(trade);
    if (pt.trades.length > 150) pt.trades.length = 150;
    pt.updatedAt = nowIso;
    return trade;
  }

  function evaluateStep(pt, ctx) {
    // ctx: { nowMs, nowIso, dateStr, twOpen, usOpen, usDate, mins, usMins, fxRate, candidates, priceMap, macro }
    const actions = [];
    if (!pt || pt.status !== 'running') return { traded: false, actions, reason: '未啟動' };
    const anyOpen = Boolean(ctx.twOpen || ctx.usOpen);
    const fx = Number(ctx.fxRate || pt.lastFxRate || DEFAULT_FX);
    pt.lastFxRate = fx;
    if (!anyOpen) {
      pt.lastScanAt = ctx.nowIso;
      pt.lastScanSummary = '台股與美股均休市中（待機監控，不執行下單）';
      return { traded: false, actions, reason: '休市' };
    }

    const activeDate = ctx.twOpen ? ctx.dateStr : (ctx.usDate || ctx.dateStr);
    if (activeDate && !pt.tradingDaysUsed.includes(activeDate)) {
      pt.tradingDaysUsed.push(activeDate);
      pt.tradingDaysUsed.sort();
    }
    const dayNum = pt.tradingDaysUsed.length;
    const twFinalClose = ctx.twOpen && dayNum >= (pt.challengeDays || CHALLENGE_DAYS) && (ctx.mins ?? 0) >= 800;
    const usFinalClose = ctx.usOpen && dayNum >= (pt.challengeDays || CHALLENGE_DAYS) && (ctx.usMins ?? 0) >= 945;

    // 1. Check exits ONLY for markets currently open
    for (const pos of Object.values(pt.positions)) {
      const isUs = isUsMarket(pos.code, pos.market, pos.kind);
      if (isUs && !ctx.usOpen) continue;
      if (!isUs && !ctx.twOpen) continue;
      const px = Number(ctx.priceMap[pos.code]);
      if (!(px > 0)) continue;
      pos.lastPrice = px;
      if (px > (pos.highPrice || pos.avgCost)) pos.highPrice = px;

      const grossRetPct = ((px / pos.avgCost) - 1) * 100;
      const peakRetPct = (((pos.highPrice || px) / pos.avgCost) - 1) * 100;
      const pullbackPct = ((px / (pos.highPrice || px)) - 1) * 100;
      const stopPct = US_LEV_CODES.has(pos.code) ? LEV_US_STOP_LOSS_PCT : STOP_LOSS_PCT;

      if ((isUs && usFinalClose) || (!isUs && twFinalClose)) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, activeDate, '結算', `第 ${dayNum} 交易日尾盤自動結算清倉`, ctx.nowMs, fx);
        if (t) actions.push(t);
        continue;
      }
      if (grossRetPct <= stopPct) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, activeDate, '停損', `觸及 ${stopPct}% 硬停損紀律（現價 ${px} vs 均價 ${pos.avgCost}）`, ctx.nowMs, fx);
        if (t) actions.push(t);
        continue;
      }
      if (peakRetPct >= TRAIL_ACTIVATE_PCT && pullbackPct <= -TRAIL_PULLBACK_PCT) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, activeDate, '移動停利', `曾衝高 +${peakRetPct.toFixed(1)}%，自高點回吐 ${Math.abs(pullbackPct).toFixed(1)}% 觸發移動保本獲利了結`, ctx.nowMs, fx);
        if (t) actions.push(t);
        continue;
      }
      if (!pos.halfTpDone && grossRetPct >= HALF_TP_PCT && (isUs ? pos.shares >= 0.04 : pos.shares >= 2)) {
        const half = isUs ? Math.round((pos.shares / 2) * 10000) / 10000 : Math.floor(pos.shares / 2);
        const t = executeSell(pt, pos.code, px, half, ctx.nowIso, activeDate, '分批停利', `單筆獲利達 +${grossRetPct.toFixed(1)}%，先獲利了結半數鎖住戰果`, ctx.nowMs, fx);
        if (t) {
          if (pt.positions[pos.code]) pt.positions[pos.code].halfTpDone = true;
          actions.push(t);
        }
        continue;
      }
    }

    if (twFinalClose || usFinalClose) {
      if (Object.keys(pt.positions).length === 0) pt.status = 'completed';
    }

    // 2. Check new entries in currently open market(s)
    const openCount = Object.keys(pt.positions).length;
    const allowTwEntry = ctx.twOpen && (ctx.mins ?? 0) < 795;
    const allowUsEntry = ctx.usOpen && (ctx.usMins ?? 0) < 940;
    if (pt.status === 'running' && (allowTwEntry || allowUsEntry) && openCount < MAX_POSITIONS && pt.cash >= 3000) {
      const scored = (ctx.candidates || [])
        .filter(c => {
          const isUs = isUsMarket(c.code, c.market, c.kind);
          if (isUs && !allowUsEntry) return false;
          if (!isUs && !allowTwEntry) return false;
          return !pt.positions[c.code] && !(pt.cooldowns?.[c.code] > ctx.nowMs);
        })
        .map(c => ({ cand: c, ...scoreCandidate(c, ctx.macro) }))
        .filter(x => x.score >= 2.2)
        .sort((a, b) => b.score - a.score);

      const slots = MAX_POSITIONS - openCount;
      for (const pick of scored.slice(0, slots)) {
        if (pt.cash < 3000) break;
        const statsNow = computePortfolioStats(pt, ctx.priceMap, fx);
        if (statsNow.investedPct >= 88) break;
        const budget = Math.min(pt.cash, Math.round(statsNow.equity * 0.45));
        if (budget < 2500) break;
        const mTag = isUsMarket(pick.cand.code, pick.cand.market, pick.cand.kind) ? '[美股]' : '[台股]';
        const reason = `${mTag} 綜合動能評分 +${pick.score}（${pick.reasons.slice(0, 3).join('、')}）`;
        const t = executeBuy(pt, pick.cand, budget, ctx.nowIso, activeDate, reason, fx);
        if (t) actions.push(t);
      }
    }

    const stats = computePortfolioStats(pt, ctx.priceMap, fx);
    const lastPt = pt.equityCurve[pt.equityCurve.length - 1];
    if (!lastPt || lastPt.date !== activeDate || Math.abs(lastPt.equity - stats.equity) >= 50 || actions.length > 0) {
      pt.equityCurve.push({ ts: ctx.nowIso, date: activeDate, equity: stats.equity, cash: stats.cash, marketValue: stats.marketValue });
      if (pt.equityCurve.length > 200) pt.equityCurve.shift();
    }
    const mktLabel = [ctx.twOpen ? '台股盤中' : '', ctx.usOpen ? '美股盤中' : ''].filter(Boolean).join('＋');
    pt.universeCount = (ctx.candidates || []).length;
    pt.lastScanAt = ctx.nowIso;
    pt.lastScanSummary = actions.length
      ? `${mktLabel}掃描 ${pt.universeCount} 檔，執行 ${actions.length} 筆交易`
      : `${mktLabel}掃描 ${pt.universeCount} 檔，維持現有部位（無新觸發）`;
    pt.updatedAt = ctx.nowIso;
    return { traded: actions.length > 0, actions, stats };
  }

  function runFiveDayReplay(universeBars) {
    const allDatesSet = new Set();
    for (const item of universeBars || []) {
      for (const b of (item.bars || [])) {
        if (b && b[0] && b[4] != null) allDatesSet.add(b[0]);
      }
    }
    const allDates = [...allDatesSet].sort();
    if (allDates.length < 6) {
      return { ok: false, error: '歷史日線不足 6 個交易日，無法進行無前視 5 日快轉試跑' };
    }
    const replayDates = allDates.slice(-5);
    const sim = createInitialState(replayDates[0]);
    sim.source = 'replay_5d';
    const byCode = new Map();
    for (const item of universeBars) {
      const mp = new Map((item.bars || []).map(b => [b[0], b]));
      byCode.set(item.code, { ...item, barMap: mp });
    }

    for (let di = 0; di < replayDates.length; di++) {
      const d = replayDates[di];
      const prevIdx = allDates.indexOf(d) - 1;
      const prevDate = prevIdx >= 0 ? allDates[prevIdx] : null;
      const isLastDay = di === replayDates.length - 1;
      sim.tradingDaysUsed.push(d);

      const openMap = {};
      const closeMap = {};
      const candidates = [];
      for (const item of byCode.values()) {
        const todayBar = item.barMap.get(d);
        if (!todayBar || !(todayBar[1] > 0) || !(todayBar[4] > 0)) continue;
        openMap[item.code] = todayBar[1];
        closeMap[item.code] = todayBar[4];
        const prevBars = (item.bars || []).filter(b => b[0] < d && b[4] != null);
        if (prevBars.length < 10) continue;
        const pLast = prevBars[prevBars.length - 1];
        const pPrev = prevBars[prevBars.length - 2];
        const prevChg = pPrev && pPrev[4] ? ((pLast[4] / pPrev[4]) - 1) * 100 : 0;
        const ma5 = prevBars.slice(-5).reduce((s, b) => s + b[4], 0) / 5;
        const ma10 = prevBars.slice(-10).reduce((s, b) => s + b[4], 0) / 10;
        const ma20 = prevBars.length >= 20 ? prevBars.slice(-20).reduce((s, b) => s + b[4], 0) / 20 : ma10;
        let jScore = 0;
        if (pLast[4] > ma5 && ma5 > ma10) jScore += 2.2;
        else if (pLast[4] < ma5 && ma5 < ma10) jScore -= 2.2;
        if (pLast[4] > ma20) jScore += 1.0;
        const bias20 = ma20 > 0 ? ((pLast[4] / ma20) - 1) * 100 : 0;
        candidates.push({
          code: item.code,
          name: item.name,
          kind: item.kind,
          market: 'TW',
          price: todayBar[1],
          changePct: prevChg,
          judgeScore: jScore,
          arrangement: (ma5 > ma10 && ma10 >= ma20) ? '多頭排列' : (ma5 < ma10 ? '空頭排列' : '均線糾結'),
          bias20,
          streak: 0,
          amt1Yi: 0,
        });
      }

      const openSlots = MAX_POSITIONS - Object.keys(sim.positions).length;
      if (openSlots > 0 && sim.cash >= 3000) {
        const ranked = candidates
          .filter(c => !sim.positions[c.code])
          .map(c => ({ cand: c, ...scoreCandidate(c, { pUp: 0.55, pDown: 0.25 }) }))
          .filter(x => x.score >= 2.2)
          .sort((a, b) => b.score - a.score);
        for (const pick of ranked.slice(0, openSlots)) {
          if (sim.cash < 3000) break;
          const stNow = computePortfolioStats(sim, openMap);
          const budget = Math.min(sim.cash, Math.round(stNow.equity * 0.45));
          if (budget < 2500) break;
          executeBuy(sim, pick.cand, budget, `${d}T09:05:00+08:00`, d, `依 ${prevDate || '前日'} 收盤強勢訊號於開盤進場（評分 +${pick.score}：${pick.reasons.slice(0, 2).join('、')}）`);
        }
      }

      for (const pos of Object.values(sim.positions)) {
        const bar = byCode.get(pos.code)?.barMap.get(d);
        if (!bar) continue;
        const [, o, h, l, c] = bar;
        const stopTriggerPx = pos.avgCost * (1 + STOP_LOSS_PCT / 100);
        if (l <= stopTriggerPx) {
          const fillAt = Math.min(o, Math.round(stopTriggerPx * 100) / 100);
          executeSell(sim, pos.code, fillAt, pos.shares, `${d}T11:00:00+08:00`, d, '停損', `盤中低點 ${l} 觸及 ${STOP_LOSS_PCT}% 硬停損線`);
          continue;
        }
        if (h > (pos.highPrice || pos.avgCost)) pos.highPrice = h;
        const peakRet = ((pos.highPrice / pos.avgCost) - 1) * 100;
        const closePullback = ((c / pos.highPrice) - 1) * 100;
        if (peakRet >= TRAIL_ACTIVATE_PCT && closePullback <= -TRAIL_PULLBACK_PCT) {
          executeSell(sim, pos.code, c, pos.shares, `${d}T13:20:00+08:00`, d, '移動停利', `盤中曾漲 +${peakRet.toFixed(1)}%，收盤回吐觸發移動停利`);
          continue;
        }
        if (isLastDay) {
          executeSell(sim, pos.code, c, pos.shares, `${d}T13:25:00+08:00`, d, '結算', `5 日挑戰最終交易日收盤平倉結算`);
        } else {
          pos.lastPrice = c;
        }
      }

      const endStats = computePortfolioStats(sim, closeMap);
      sim.equityCurve.push({ ts: `${d}T13:30:00+08:00`, date: d, equity: endStats.equity, cash: endStats.cash, marketValue: endStats.marketValue });
    }

    sim.status = 'completed';
    sim.universeCount = universeBars.length;
    sim.lastScanAt = `${replayDates[replayDates.length - 1]}T13:30:00+08:00`;
    sim.lastScanSummary = `完成 ${replayDates[0]}～${replayDates[replayDates.length - 1]} 共 5 個真實交易日快轉模擬`;
    return { ok: true, state: sim, stats: computePortfolioStats(sim, {}), dates: replayDates };
  }

  /* ---------- Private Dashboard UI Binding ---------- */
  let hostCtx = null;
  let ptState = null;
  let replayView = null;
  let extraQuotes = {};
  let usQuotes = {};
  let scanBusy = false;

  function storageKey() {
    return hostCtx?.CFG?.paperTraderStorageKey || 'tw-stock-paper-trader-private-v1';
  }

  function loadState() {
    let local = null;
    try {
      const raw = localStorage.getItem(storageKey());
      if (raw) local = JSON.parse(raw);
    } catch (e) {}
    const def = hostCtx?.CFG?.defaultPaperTrader || null;
    if (local && def) {
      const lt = Date.parse(local.updatedAt || '') || 0;
      const dt = Date.parse(def.updatedAt || '') || 0;
      return dt > lt ? JSON.parse(JSON.stringify(def)) : local;
    }
    return def ? JSON.parse(JSON.stringify(def)) : (local || createInitialState(hostCtx?.FC?.tpDateStr?.() || ''));
  }

  function saveState() {
    try {
      localStorage.setItem(storageKey(), JSON.stringify(ptState));
    } catch (e) {}
  }

  function getLiveFx() {
    const px = Number(hostCtx?.state?.cards?.USDTWD?.price);
    return px > 20 && px < 45 ? px : (Number(ptState?.lastFxRate) || DEFAULT_FX);
  }

  function buildMarketContext() {
    const { state, SNAP, sessionInfo, FC } = hostCtx;
    const ses = sessionInfo();
    const usSes = isUsMarketOpen(Date.now());
    const fxRate = getLiveFx();
    const priceMap = { ...extraQuotes };
    const candidates = [];
    const seen = new Set();

    // 1. TW watchlist
    for (const w of state.watch || []) {
      if (w.kind !== 'stock' && w.kind !== 'etf') continue;
      const c = state.cards[w.code];
      if (!c || !(c.price > 0)) continue;
      seen.add(w.code);
      priceMap[w.code] = c.price;
      let streak = 0;
      const inst = c.inst || [];
      for (let i = inst.length - 1; i >= 0; i--) {
        const net = (inst[i][1] || 0) + (inst[i][2] || 0) + (inst[i][3] || 0);
        if (i === inst.length - 1) streak = net > 0 ? 1 : (net < 0 ? -1 : 0);
        else if (streak > 0 && net > 0) streak++;
        else if (streak < 0 && net < 0) streak--;
        else break;
      }
      candidates.push({
        code: w.code, name: w.name, market: 'TW', kind: w.kind, price: c.price,
        changePct: c.changePct ?? 0, judgeScore: c.judge?.score ?? null,
        arrangement: c.ind?.arrangement || '', bias20: c.ind?.bias20 ?? null, streak, amt1Yi: 0,
      });
    }

    // 2. TW broader sector stocks
    const secAll = [...(SNAP.sector?.official || []), ...(SNAP.sector?.thematic || [])];
    for (const sec of secAll) {
      for (const con of (sec.constituents || [])) {
        const code = String(con.code || '').trim();
        if (!code || seen.has(code) || !/^\d{4,6}[A-Z]?$/.test(code)) continue;
        const px = Number(extraQuotes[code] || con.close || 0);
        if (!(px >= 10)) continue;
        seen.add(code);
        priceMap[code] = px;
        candidates.push({
          code, name: con.name || code, market: 'TW', kind: isEtfCode(code) ? 'etf' : 'stock', price: px,
          changePct: Number(con.chgPct ?? 0), judgeScore: con.amt1Yi >= 2 ? 2.5 : (con.amt1Yi >= 0.8 ? 1.5 : 0),
          arrangement: con.amt1Yi >= 1.5 ? '多頭排列' : '均線糾結', bias20: null, streak: con.amt1Yi > 0 ? 1 : 0,
          amt1Yi: Number(con.amt1Yi || 0),
        });
      }
    }

    // 3. US universe (live quotes from usQuotes cache)
    for (const u of US_UNIVERSE) {
      const q = usQuotes[u.code];
      if (!q || !(q.close > 0)) continue;
      priceMap[u.code] = q.close;
      candidates.push({
        code: u.code, name: u.name, market: 'US', kind: u.kind, price: q.close,
        changePct: Number(q.change ?? 0), rsi: q.RSI ?? null, sma20: q.SMA20 ?? null,
        macd: q['MACD.macd'] ?? null, macdSig: q['MACD.signal'] ?? null,
      });
    }

    const dp = state.scenario?.pred?.directionProbs || [0.3, 0.35, 0.35];
    const qqqChg = usQuotes.QQQ?.change ?? state.risk?.ixic?.change ?? 0;
    const soxChg = state.risk?.sox?.change ?? 0;
    return {
      nowMs: Date.now(),
      nowIso: new Date().toISOString(),
      dateStr: ses.today || FC.tpDateStr(),
      twOpen: Boolean(ses.twOpen),
      usOpen: Boolean(usSes.open),
      usDate: usSes.date,
      mins: ses.mins ?? 0,
      usMins: usSes.mins ?? 0,
      fxRate,
      candidates,
      priceMap,
      macro: { pDown: dp[0], pFlat: dp[1], pUp: dp[2], qqqChg, soxChg },
    };
  }

  function renderSvgCurve(curve, initialCash, targetEquity) {
    const pts = Array.isArray(curve) && curve.length ? curve : [{ equity: initialCash }];
    const vals = pts.map(p => Number(p.equity || initialCash));
    const minV = Math.min(initialCash * 0.92, ...vals);
    const maxV = Math.max(targetEquity * 1.02, ...vals, initialCash * 1.08);
    const span = Math.max(1, maxV - minV);
    const W = 360, H = 148, padL = 24, padR = 12, padT = 18, padB = 18;
    const xOf = i => padL + (pts.length === 1 ? (W - padL - padR) / 2 : (i / (pts.length - 1)) * (W - padL - padR));
    const yOf = v => padT + (1 - (v - minV) / span) * (H - padT - padB);
    const poly = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.equity).toFixed(1)}`).join(' ');
    const yInit = yOf(initialCash).toFixed(1);
    const yTgt = yOf(targetEquity).toFixed(1);
    const last = pts[pts.length - 1];
    const lx = xOf(pts.length - 1).toFixed(1);
    const ly = yOf(last.equity).toFixed(1);
    const col = last.equity >= initialCash ? 'var(--up)' : 'var(--down)';
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:148px;display:block" role="img" aria-label="虛擬淨值曲線">
      <line x1="${padL}" y1="${yTgt}" x2="${W - padR}" y2="${yTgt}" stroke="var(--border)" stroke-dasharray="4 4"/>
      <text x="${padL + 2}" y="${Math.max(11, Number(yTgt) - 4)}" fill="var(--dim)" font-size="10">目標 ${targetEquity.toLocaleString()}</text>
      <line x1="${padL}" y1="${yInit}" x2="${W - padR}" y2="${yInit}" stroke="var(--dim)" stroke-opacity=".55" stroke-dasharray="3 3"/>
      <text x="${padL + 2}" y="${Math.min(H - 3, Number(yInit) + 12)}" fill="var(--dim)" font-size="10">本金 ${initialCash.toLocaleString()}</text>
      ${pts.length > 1 ? `<polyline fill="none" stroke="#38bdf8" stroke-width="2.4" points="${poly}"/>` : ''}
      <circle cx="${lx}" cy="${ly}" r="4.2" fill="${col}"/>
      <text x="${Math.max(padL, Math.min(W - 68, Number(lx) - 24))}" y="${Math.max(14, Number(ly) - 8)}" fill="${col}" font-size="11" font-weight="700">${Math.round(last.equity).toLocaleString()}</text>
    </svg>`;
  }

  function renderPanel() {
    const body = document.getElementById('paper-trader-body');
    if (!body || !hostCtx) return;
    const { fmt, signed, dirClass, esc } = hostCtx;
    const active = replayView ? replayView.state : ptState;
    const ctx = buildMarketContext();
    const stats = computePortfolioStats(active, replayView ? {} : ctx.priceMap, ctx.fxRate);
    const daysUsed = (active.tradingDaysUsed || []).length;
    const daysLeft = Math.max(0, (active.challengeDays || CHALLENGE_DAYS) - daysUsed);
    const isBgSynced = active.source === 'python_daemon';
    const liveSessLabel = [ctx.twOpen ? '台股盤中' : '', ctx.usOpen ? '美股盤中' : ''].filter(Boolean).join('＋');
    const statusBadge = replayView
      ? '<span class="pill" style="background:rgba(245,158,11,.2);color:var(--status-warn)">⏩ 5 日真實歷史快轉檢視中</span>'
      : active.status === 'completed'
        ? '<span class="pill" style="background:rgba(56,189,248,.2);color:var(--accent)">✓ 5 日挑戰已結算</span>'
        : active.status === 'paused'
          ? '<span class="pill dim">⏸ 已暫停自動交易</span>'
          : (liveSessLabel
              ? `<span class="pill" style="background:rgba(34,197,94,.18);color:var(--status-ok)">● ${liveSessLabel}自動交易中（第 ${Math.max(1, daysUsed)}/${active.challengeDays} 日）</span>`
              : `<span class="pill" style="background:rgba(56,189,248,.16);color:var(--accent)">● 台美雙休市待機（已用 ${daysUsed}/${active.challengeDays} 日）</span>`);

    body.innerHTML = `
      <div class="pt-head">
        <div class="pt-title-wrap">
          <div class="pt-avatar">我</div>
          <div>
            <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px">
              <h3 style="margin:0;font-size:17px">${esc(active.traderName || TRADER_NAME)}・台美雙市場 5 日翻倍挑戰</h3>
              <span class="pill" style="background:rgba(245,179,1,.18);color:var(--status-warn)">私人版專屬・100% 虛擬模擬</span>
              ${isBgSynced ? '<span class="pill">背景 Python 同步</span>' : ''}
            </div>
            <div class="tiny dim" style="margin-top:2px">台股全市場零股（09:00–13:30）＋美股熱門/槓桿反向 ETF 碎股（22:30–05:00，匯率 USD/TWD ${fmt(stats.fxRate, 2)}）｜實扣手續費、證交稅與 0.1% 滑價</div>
          </div>
        </div>
        ${statusBadge}
      </div>

      <div class="pt-kpis">
        <div class="pt-kpi"><div class="tiny dim">目前總淨值（折合台幣）</div><div class="val num ${dirClass(stats.totalPnl)}">NT$ ${fmt(stats.equity, 0)}</div><div class="tiny num ${dirClass(stats.totalPnl)}">${signed(stats.totalPnl, 0)}（${signed(stats.totalPnlPct, 2)}%）</div></div>
        <div class="pt-kpi"><div class="tiny dim">目標進度（5萬→10萬）</div><div class="val num">${fmt(stats.progressPct, 1)}%</div><div class="tiny dim">距 10 萬還差 ${fmt(Math.max(0, active.targetEquity - stats.equity), 0)}</div></div>
        <div class="pt-kpi"><div class="tiny dim">虛擬可用現金</div><div class="val num">NT$ ${fmt(stats.cash, 0)}</div><div class="tiny dim">持股水位 ${fmt(stats.investedPct, 1)}%（${stats.positionsList.length} 檔）</div></div>
        <div class="pt-kpi"><div class="tiny dim">已實現損益 / 勝率</div><div class="val num ${dirClass(stats.realizedPnl)}">${signed(stats.realizedPnl, 0)}</div><div class="tiny dim">${stats.winRate != null ? `勝率 ${fmt(stats.winRate, 1)}%（${active.wins}勝${active.losses}敗）` : '尚無平倉紀錄'}</div></div>
        <div class="pt-kpi"><div class="tiny dim">累計扣除稅費</div><div class="val num" style="color:var(--status-warn)">NT$ ${fmt((active.totalFees || 0) + (active.totalTax || 0), 0)}</div><div class="tiny dim">手續費 ${fmt(active.totalFees || 0, 0)} + 稅 ${fmt(active.totalTax || 0, 0)}</div></div>
      </div>

      <div class="pt-prog">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:12px">
          <span class="dim">本金 NT$ ${fmt(active.initialCash, 0)}</span>
          <b>目前 NT$ ${fmt(stats.equity, 0)}（剩餘 ${daysLeft} 個交易日）</b>
          <span class="dim">目標 NT$ ${fmt(active.targetEquity, 0)}（+100%）</span>
        </div>
        <div class="pt-prog-bar"><div class="pt-prog-fill" style="width:${fmt(stats.progressPct, 1)}%"></div></div>
      </div>

      <div class="toolbar">
        ${replayView
          ? '<button class="btn primary" data-pt="exit-replay">← 返回即時實戰帳本</button>'
          : `<button class="btn primary" data-pt="toggle">${active.status === 'running' ? '⏸ 暫停自動交易' : '▶ 啟動自動交易'}</button>
             <button class="btn" data-pt="scan">⚡ 立即掃描台美股</button>
             <button class="btn" data-pt="replay" style="border-color:var(--status-warn);color:var(--status-warn)">⏩ 最近 5 個交易日歷史快轉試跑</button>
             <button class="btn" data-pt="export">匯出紀錄 JSON</button>
             <button class="btn" data-pt="import">匯入背景 JSON</button>
             <button class="btn" data-pt="reset">↺ 重置 5 萬</button>
             <input id="pt-file" type="file" accept="application/json" hidden>`}
      </div>

      <div class="pt-grid2">
        <div class="pt-box">
          <h4 style="margin:0 0 8px;font-size:13px">目前虛擬庫存（台股零股＋美股碎股即時估價）</h4>
          <div class="tscroll"><table class="tbl"><thead><tr><th>市場/標的</th><th>股數</th><th>均價</th><th>現價</th><th>台幣損益</th><th>風控線</th>${replayView ? '' : '<th>操作</th>'}</tr></thead>
          <tbody>${stats.positionsList.map(p => `<tr>
            <td><span class="pill" style="padding:1px 6px;font-size:10px;margin-right:4px">${p.market === 'US' ? '美股' : '台股'}</span><b>${esc(p.code)}</b> ${esc(p.name)}</td>
            <td class="num">${p.market === 'US' ? fmt(p.shares, 2) : fmt(p.shares, 0)}</td>
            <td class="num">${p.market === 'US' ? '$' : ''}${fmt(p.avgCost, 2)}</td>
            <td class="num">${p.market === 'US' ? '$' : ''}${fmt(p.livePx, 2)}</td>
            <td class="num ${dirClass(p.pnl)}">${signed(p.pnl, 0)} (${signed(p.pnlPct, 1)}%)</td>
            <td class="tiny dim num">${p.trailStopPx ? `停利 ${p.market === 'US' ? '$' : ''}${fmt(p.trailStopPx, 2)}` : `停損 ${p.market === 'US' ? '$' : ''}${fmt(p.stopPx, 2)}`}</td>
            ${replayView ? '' : `<td><button class="btn" style="min-height:28px;padding:0 10px;font-size:12px" data-pt="close-pos" data-code="${esc(p.code)}">平倉</button></td>`}
          </tr>`).join('') || `<tr><td colspan="${replayView ? 6 : 7}" class="dim">目前空手（100% 虛擬現金待機）</td></tr>`}</tbody></table></div>
        </div>
        <div class="pt-box">
          <h4 style="margin:0 0 6px;font-size:13px">虛擬淨值走勢</h4>
          ${renderSvgCurve(active.equityCurve, active.initialCash, active.targetEquity)}
          <div class="tiny dim" style="margin-top:4px">最後掃描：${esc(active.lastScanAt ? hostCtx.stampOf(Date.parse(active.lastScanAt)) : '尚未掃描')}・${esc(active.lastScanSummary || '')}</div>
        </div>
      </div>

      <div class="pt-box" style="margin-top:12px">
        <h4 style="margin:0 0 6px;font-size:13px">自動交易成交紀錄與「${esc(active.traderName || TRADER_NAME)}」決策筆記（近 ${Math.min(20, (active.trades || []).length)} 筆）</h4>
        ${(active.trades || []).slice(0, 20).map(t => `<div class="pt-log-item">
          <div>
            <span class="${t.side === 'BUY' ? 'pt-b' : 'pt-s'}">${esc(t.tag || (t.side === 'BUY' ? '買進' : '賣出'))}</span>
            <span class="pill" style="padding:1px 6px;font-size:10px;margin-right:4px">${t.market === 'US' ? '美股' : '台股'}</span>
            <b>${esc(t.code)} ${esc(t.name)}</b> ${t.market === 'US' ? fmt(t.shares, 2) : fmt(t.shares, 0)} 股 @ ${t.market === 'US' ? '$' : ''}${fmt(t.price, 2)}（折合 NT$ ${fmt(t.gross, 0)}・稅費 ${fmt((t.fee || 0) + (t.tax || 0), 0)} 元）
            <div class="tiny dim" style="margin-top:2px">理由：${esc(t.reason || '')}</div>
          </div>
          <div style="text-align:right;white-space:nowrap">
            ${t.realizedPnl != null ? `<div class="num ${dirClass(t.realizedPnl)}" style="font-weight:700">${signed(t.realizedPnl, 0)} 元 (${signed(t.realizedPnlPct, 1)}%)</div>` : ''}
            <div class="tiny dim">${esc(String(t.ts || '').slice(5, 16).replace('T', ' '))}</div>
          </div>
        </div>`).join('') || '<div class="small dim">尚無模擬成交紀錄。台股 09:00–13:30 與美股 22:30–05:00 會依即時報價自動下單，或點「⚡ 立即掃描台美股」／「⏩ 5 日快轉試跑」。</div>'}
      </div>
      <p class="tiny dim" style="margin:8px 0 0;line-height:1.5">⚠ 本區塊僅為本機虛擬模擬券商實驗（不連接任何真實下單帳戶），背景自動執行請開啟 <code>G:\\ai\\TEST\\平行宇宙的我（背景自動交易）.lnk</code>；5 日翻倍（+100%）屬高難度極限測試，盈虧皆依真實行情與稅費如實呈現，非投資建議。</p>
    `;
  }

  async function runScan(forceToast = false) {
    if (!hostCtx || scanBusy) return;
    scanBusy = true;
    try {
      const usSes = isUsMarketOpen(Date.now());
      const hasUsPos = Object.values(ptState.positions || {}).some(p => isUsMarket(p.code, p.market, p.kind));
      if ((usSes.open || hasUsPos || forceToast) && typeof hostCtx.fetchTvScan === 'function') {
        try {
          const syms = US_UNIVERSE.map(u => u.tv);
          const qMap = await hostCtx.fetchTvScan(syms, 9000);
          for (const u of US_UNIVERSE) {
            if (qMap[u.tv]?.close > 0) usQuotes[u.code] = qMap[u.tv];
          }
        } catch (e) {}
      }

      const ctx = buildMarketContext();
      if (ctx.twOpen && typeof hostCtx.fetchTvScan === 'function') {
        const extraPicks = ctx.candidates
          .filter(c => c.market === 'TW' && !hostCtx.state.cards[c.code] && c.amt1Yi >= 1.0)
          .sort((a, b) => b.amt1Yi - a.amt1Yi)
          .slice(0, 12);
        if (extraPicks.length) {
          try {
            const qMap = await hostCtx.fetchTvScan(extraPicks.map(x => `TWSE:${x.code}`), 8000);
            for (const p of extraPicks) {
              const q = qMap[`TWSE:${p.code}`];
              if (q && q.close > 0) {
                extraQuotes[p.code] = q.close;
                p.price = q.close;
                p.changePct = q.change ?? p.changePct;
                ctx.priceMap[p.code] = q.close;
              }
            }
          } catch (e) {}
        }
      }

      const res = evaluateStep(ptState, ctx);
      saveState();
      renderPanel();
      if (forceToast) {
        hostCtx.toast(res.traded ? `${TRADER_NAME}：完成 ${res.actions.length} 筆模擬交易` : (ptState.lastScanSummary || '掃描完成'));
      }
    } finally {
      scanBusy = false;
    }
  }

  function triggerFiveDayReplay() {
    if (!hostCtx) return;
    const { state } = hostCtx;
    const universeBars = [];
    for (const w of state.watch || []) {
      if (w.kind !== 'stock' && w.kind !== 'etf') continue;
      const c = state.cards[w.code];
      if (c && Array.isArray(c.bars) && c.bars.length >= 10) {
        universeBars.push({ code: w.code, name: w.name, kind: w.kind, bars: c.bars });
      }
    }
    const res = runFiveDayReplay(universeBars);
    if (!res.ok) {
      hostCtx.toast(res.error || '無法執行快轉試跑');
      return;
    }
    replayView = res;
    renderPanel();
    const s = res.stats;
    hostCtx.toast(`5 日快轉完成（${res.dates[0]}～${res.dates[4]}）：淨值 ${s.equity.toLocaleString()} 元（${s.totalPnl >= 0 ? '+' : ''}${s.totalPnl.toLocaleString()} 元 / ${s.totalPnlPct.toFixed(2)}%）`);
  }

  function mountDom() {
    if (document.getElementById('sec-paper-trader')) return;
    const navRow = document.querySelector('nav.quick .row');
    if (navRow) {
      const btn = document.createElement('button');
      btn.setAttribute('data-nav', 'paper-trader');
      btn.textContent = TRADER_NAME;
      btn.onclick = () => {
        const panel = document.getElementById('aux-paper-trader');
        const head = document.querySelector('[data-aux="paper-trader"]');
        if (panel && panel.style.display === 'none') {
          panel.style.display = '';
          if (head) {
            head.setAttribute('aria-expanded', 'true');
            const arr = head.querySelector('.aux-arrow');
            if (arr) arr.textContent = '▲';
          }
          renderPanel();
        }
        document.getElementById('sec-paper-trader')?.scrollIntoView({ behavior: 'smooth' });
        document.querySelectorAll('nav.quick button').forEach(x => x.removeAttribute('aria-current'));
        btn.setAttribute('aria-current', 'true');
      };
      navRow.appendChild(btn);
    }

    const secPort = document.getElementById('sec-portfolio');
    const sec = document.createElement('section');
    sec.id = 'sec-paper-trader';
    sec.className = 'aux';
    sec.innerHTML = `
      <button class="auxhead" data-aux="paper-trader" aria-expanded="true">
        <h2>${TRADER_NAME}（台美股虛擬 5 萬 → 10 萬自動交易實驗）</h2><span class="aux-arrow">▲</span>
      </button>
      <div id="aux-paper-trader" class="card"><div id="paper-trader-body"></div></div>
    `;
    if (secPort && secPort.parentNode) secPort.parentNode.insertBefore(sec, secPort.nextSibling);
    else document.querySelector('.wrap')?.appendChild(sec);

    sec.querySelector('[data-aux="paper-trader"]').onclick = () => {
      const panel = document.getElementById('aux-paper-trader');
      const head = sec.querySelector('[data-aux="paper-trader"]');
      const open = panel.style.display === 'none';
      panel.style.display = open ? '' : 'none';
      head.setAttribute('aria-expanded', String(open));
      const arr = head.querySelector('.aux-arrow');
      if (arr) arr.textContent = open ? '▲' : '▼';
      if (open) renderPanel();
    };

    sec.addEventListener('click', e => {
      const btn = e.target.closest('[data-pt]');
      if (!btn) return;
      const act = btn.dataset.pt;
      if (act === 'toggle') {
        ptState.status = ptState.status === 'running' ? 'paused' : 'running';
        ptState.updatedAt = new Date().toISOString();
        saveState();
        renderPanel();
        hostCtx.toast(ptState.status === 'running' ? `${TRADER_NAME}：已啟動自動交易` : `${TRADER_NAME}：已暫停`);
      } else if (act === 'scan') {
        runScan(true);
      } else if (act === 'replay') {
        triggerFiveDayReplay();
      } else if (act === 'exit-replay') {
        replayView = null;
        renderPanel();
      } else if (act === 'close-pos') {
        const code = btn.dataset.code;
        const ctx = buildMarketContext();
        const px = ctx.priceMap[code] || ptState.positions[code]?.lastPrice;
        if (code && px > 0 && confirm(`確定以目前價格 ${px} 模擬平倉 ${code}？`)) {
          executeSell(ptState, code, px, ptState.positions[code].shares, ctx.nowIso, ctx.dateStr, '手動平倉', '使用者手動觸發模擬平倉', ctx.nowMs, ctx.fxRate);
          saveState();
          renderPanel();
          hostCtx.toast(`已模擬平倉 ${code}`);
        }
      } else if (act === 'export') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(ptState, null, 2)], { type: 'application/json' }));
        a.download = 'paper_trader_state.json';
        a.click();
        URL.revokeObjectURL(a.href);
      } else if (act === 'import') {
        document.getElementById('pt-file')?.click();
      } else if (act === 'reset') {
        if (confirm(`確定將「${TRADER_NAME}」重置為本金 NT$ 50,000 重新開始 5 日挑戰？`)) {
          ptState = createInitialState(hostCtx.FC.tpDateStr());
          replayView = null;
          saveState();
          renderPanel();
          hostCtx.toast('已重置為 NT$ 50,000 重新開始 5 日挑戰');
        }
      }
    });

    document.addEventListener('change', async e => {
      if (e.target?.id !== 'pt-file') return;
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (typeof parsed.cash !== 'number' || typeof parsed.positions !== 'object') throw new Error('無效交易員 JSON');
        ptState = parsed;
        replayView = null;
        saveState();
        renderPanel();
        hostCtx.toast('已匯入背景交易員狀態');
      } catch (err) {
        hostCtx.toast('匯入失敗：' + err.message);
      }
      e.target.value = '';
    });
  }

  function init(ctx) {
    hostCtx = ctx;
    if (!ctx?.CFG?.enablePaperTrader) return;
    ptState = loadState();
    mountDom();
    renderPanel();
  }

  function onQuotesUpdated() {
    if (!hostCtx?.CFG?.enablePaperTrader || !ptState) return;
    if (!replayView) {
      if (ptState.status === 'running') runScan(false);
      else renderPanel();
    }
  }

  return {
    TRADER_NAME,
    INITIAL_CASH,
    TARGET_EQUITY,
    CHALLENGE_DAYS,
    US_UNIVERSE,
    isUsMarket,
    isUsMarketOpen,
    isEtfCode,
    calcBuyFill,
    calcSellFill,
    createInitialState,
    computePortfolioStats,
    scoreCandidate,
    executeBuy,
    executeSell,
    evaluateStep,
    runFiveDayReplay,
    init,
    onQuotesUpdated,
  };
});
