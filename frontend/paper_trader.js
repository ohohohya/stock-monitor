/* Virtual Senior Stock & Futures Trader ("巴肥特" Pro v4)
 * Supports: TW Spot (odd-lots) + US Stocks/ETFs (fractional) + TAIFEX Micro-TAIEX Futures TMF (Day 08:45-13:45 & Night 15:00-05:00, LONG/SHORT).
 * 100% paper trading, zero real brokerage orders.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PaperTrader = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TRADER_NAME = '巴肥特';
  const STRATEGY_VERSION = 'Pro v4 (方案B進取+加碼+微台日夜盤)';
  const INITIAL_CASH = 50000;
  const TARGET_EQUITY = 100000;
  const MIN_INITIAL_CASH = 10000;
  const MAX_INITIAL_CASH = 100000000;
  const MAX_TARGET_EQUITY = 1000000000;
  const CHALLENGE_DAYS = 5;
  const FEE_RATE = 0.001425;
  const FEE_DISC = 0.28;
  const US_FEE_RATE = 0.001;
  const SLIPPAGE = 0.001;
  const STOP_LOSS_PCT = -3.5;
  const LEV_US_STOP_LOSS_PCT = -5.0;
  const TRAIL_ACTIVATE_R = 1.5;
  const TRAIL_PULLBACK_PCT = 2.5;
  const MAX_POSITIONS = 3;
  const COOLDOWN_MS = 30 * 60 * 1000;
  const DEFAULT_FX = 33.0;

  // TAIFEX Micro-TAIEX Futures (TMF 微型臺指期貨) 2026 official specs
  const TMF_SPEC = {
    code: 'TMF',
    name: '微型臺指期貨',
    multiplier: 10, // NT$ 10 per index point
    initialMargin: 35050, // 2026 TAIFEX official initial margin per contract
    maintMargin: 26900, // 2026 TAIFEX official maintenance margin per contract
    feePerContract: 15, // NT$ 15 commission per contract per side
    taxRate: 0.00002, // TAIFEX futures transaction tax 2/100,000
    slippagePts: 2, // 2 index points realistic slippage
    minStopPts: 120,
    maxStopPts: 260,
    defaultStopPts: 180,
  };

  const RISK_PROFILES = {
    aggressive: {
      key: 'aggressive',
      label: '方案B 進取快打檔',
      riskPerTradePct: 4.5,
      maxPortfolioHeatPct: 14.0,
      maxNetLeverage: 2.8,
      maxSinglePosPct: 0.50,
      maxLevPosPct: 0.45,
      minScore: 1.6,
      trailActivateR: 1.0,
      halfTpR: 2.2,
      pyramidAtR: 1.0,
      allowPyramid: true,
      cooldownMs: 10 * 60 * 1000,
      futBreakevenPts: 80,
      futTrailActivatePts: 150,
      futTrailPullbackPts: 50,
      futTpPts: 300,
      ddDefensivePct: 10.0,
      ddBreakerPct: 20.0,
    },
    conservative: {
      key: 'conservative',
      label: '穩健專業檔',
      riskPerTradePct: 2.0,
      maxPortfolioHeatPct: 6.5,
      maxNetLeverage: 1.8,
      maxSinglePosPct: 0.38,
      maxLevPosPct: 0.28,
      minScore: 2.2,
      trailActivateR: 1.5,
      halfTpR: 2.0,
      pyramidAtR: 99,
      allowPyramid: false,
      cooldownMs: 30 * 60 * 1000,
      futBreakevenPts: 140,
      futTrailActivatePts: 240,
      futTrailPullbackPts: 80,
      futTpPts: 450,
      ddDefensivePct: 5.0,
      ddBreakerPct: 10.0,
    },
  };

  const US_UNIVERSE = [
    { code: 'NVDA', name: '輝達', tv: 'NASDAQ:NVDA', kind: 'us_stock', lev: 1, group: 'US_SEMI_LONG' },
    { code: 'TSM', name: '台積電ADR', tv: 'NYSE:TSM', kind: 'us_stock', lev: 1, group: 'US_SEMI_LONG' },
    { code: 'AVGO', name: '博通', tv: 'NASDAQ:AVGO', kind: 'us_stock', lev: 1, group: 'US_SEMI_LONG' },
    { code: 'AMD', name: '超微', tv: 'NASDAQ:AMD', kind: 'us_stock', lev: 1, group: 'US_SEMI_LONG' },
    { code: 'MU', name: '美光', tv: 'NASDAQ:MU', kind: 'us_stock', lev: 1, group: 'US_SEMI_LONG' },
    { code: 'ARM', name: '安謀', tv: 'NASDAQ:ARM', kind: 'us_stock', lev: 1, group: 'US_SEMI_LONG' },
    { code: 'ASML', name: '艾司摩爾', tv: 'NASDAQ:ASML', kind: 'us_stock', lev: 1, group: 'US_SEMI_LONG' },
    { code: 'PLTR', name: 'Palantir', tv: 'NASDAQ:PLTR', kind: 'us_stock', lev: 1, group: 'US_AI_SW' },
    { code: 'MRVL', name: '邁威爾', tv: 'NASDAQ:MRVL', kind: 'us_stock', lev: 1, group: 'US_SEMI_LONG' },
    { code: 'SMCI', name: '美超微', tv: 'NASDAQ:SMCI', kind: 'us_stock', lev: 1, group: 'US_AI_HW' },
    { code: 'META', name: 'Meta', tv: 'NASDAQ:META', kind: 'us_stock', lev: 1, group: 'US_MEGA' },
    { code: 'MSFT', name: '微軟', tv: 'NASDAQ:MSFT', kind: 'us_stock', lev: 1, group: 'US_MEGA' },
    { code: 'GOOGL', name: 'Alphabet', tv: 'NASDAQ:GOOGL', kind: 'us_stock', lev: 1, group: 'US_MEGA' },
    { code: 'AMZN', name: '亞馬遜', tv: 'NASDAQ:AMZN', kind: 'us_stock', lev: 1, group: 'US_MEGA' },
    { code: 'AAPL', name: '蘋果', tv: 'NASDAQ:AAPL', kind: 'us_stock', lev: 1, group: 'US_MEGA' },
    { code: 'TSLA', name: '特斯拉', tv: 'NASDAQ:TSLA', kind: 'us_stock', lev: 1, group: 'US_EV' },
    { code: 'COIN', name: 'Coinbase', tv: 'NASDAQ:COIN', kind: 'us_stock', lev: 1, group: 'US_CRYPTO' },
    { code: 'MSTR', name: 'Strategy', tv: 'NASDAQ:MSTR', kind: 'us_stock', lev: 1, group: 'US_CRYPTO' },
    { code: 'QQQ', name: '那斯達克100 ETF', tv: 'NASDAQ:QQQ', kind: 'us_etf', lev: 1, group: 'US_INDEX_LONG' },
    { code: 'SPY', name: '標普500 ETF', tv: 'AMEX:SPY', kind: 'us_etf', lev: 1, group: 'US_INDEX_LONG' },
    { code: 'SOXL', name: '費半3倍做多', tv: 'AMEX:SOXL', kind: 'us_etf', lev: 3, group: 'US_TECH_LEV_LONG' },
    { code: 'SOXS', name: '費半3倍做空', tv: 'AMEX:SOXS', kind: 'us_etf', lev: -3, inverse: true, group: 'US_TECH_LEV_SHORT' },
    { code: 'TQQQ', name: '那指3倍做多', tv: 'NASDAQ:TQQQ', kind: 'us_etf', lev: 3, group: 'US_TECH_LEV_LONG' },
    { code: 'SQQQ', name: '那指3倍做空', tv: 'NASDAQ:SQQQ', kind: 'us_etf', lev: -3, inverse: true, group: 'US_TECH_LEV_SHORT' },
    { code: 'NVDL', name: '輝達2倍做多', tv: 'NASDAQ:NVDL', kind: 'us_etf', lev: 2, group: 'US_TECH_LEV_LONG' },
  ];

  const US_META = new Map(US_UNIVERSE.map(u => [u.code, u]));
  const US_LEV_CODES = new Set(['SOXL', 'SOXS', 'TQQQ', 'SQQQ', 'NVDL']);
  const US_INVERSE_CODES = new Set(['SOXS', 'SQQQ']);
  const TW_LEV_MAP = { '00631L': 2, '00685L': 2, '00632R': -1 };

  const PRO_TV_COLS = [
    'close', 'change', 'open', 'high', 'low', 'volume',
    'ATR', 'VWAP', 'RSI', 'MACD.macd', 'MACD.signal',
    'SMA20', 'SMA50', 'BB.upper', 'relative_volume_10d_calc',
  ];

  function getRiskProfile(ptOrMode) {
    const mode = typeof ptOrMode === 'string' ? ptOrMode : (ptOrMode?.riskProfile || 'aggressive');
    return RISK_PROFILES[mode] || RISK_PROFILES.aggressive;
  }

  function isFuturesCode(code, market, kind) {
    return market === 'TW_FUT' || kind === 'futures' || String(code || '').trim() === 'TMF';
  }

  function isUsMarket(code, market, kind) {
    if (isFuturesCode(code, market, kind)) return false;
    if (market === 'US' || String(kind || '').startsWith('us')) return true;
    return /^[A-Z]{1,6}$/.test(String(code || '').trim());
  }

  function isEtfCode(code, kind) {
    if (kind === 'etf' || kind === 'us_etf') return true;
    return /^00\d{3,4}[A-Z]?$/i.test(String(code || '').trim());
  }

  function getLeverage(code, direction = 'LONG') {
    const c = String(code || '').trim();
    if (c === 'TMF') return direction === 'SHORT' ? -3 : 3;
    if (US_META.has(c)) return US_META.get(c).lev || 1;
    if (TW_LEV_MAP[c] != null) return TW_LEV_MAP[c];
    return 1;
  }

  function getCorrGroup(code, direction = 'LONG') {
    const c = String(code || '').trim();
    if (c === 'TMF') return direction === 'SHORT' ? 'TW_FUT_SHORT' : 'TW_FUT_LONG';
    if (US_META.has(c)) return US_META.get(c).group || `US_${c}`;
    if (c === '00631L' || c === '00685L') return 'TW_INDEX_LEV_LONG';
    if (c === '00632R') return 'TW_INDEX_SHORT';
    if (c === '0050' || c === '0052') return 'TW_INDEX_LONG';
    return `TW_${c}`;
  }

  function isLeveragedInstrument(code) {
    return Math.abs(getLeverage(code)) >= 2;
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
      return { open: mins >= 570 && mins <= 960, date: `${map.year}-${map.month}-${map.day}`, mins };
    } catch (e) {
      return { open: false, date: '', mins: 0 };
    }
  }

  function calcDynamicStopPct(cand) {
    const px = Number(cand?.price || 0);
    const atr = Number(cand?.atr || 0);
    if (isFuturesCode(cand?.code, cand?.market, cand?.kind)) {
      const pts = atr > 0 ? Math.max(TMF_SPEC.minStopPts, Math.min(TMF_SPEC.maxStopPts, Math.round(1.2 * atr))) : TMF_SPEC.defaultStopPts;
      return px > 0 ? Math.round((pts / px) * 10000) / 100 : 0.5;
    }
    const isLev = isLeveragedInstrument(cand?.code);
    const fallback = isLev ? Math.abs(LEV_US_STOP_LOSS_PCT) : Math.abs(STOP_LOSS_PCT);
    if (!(px > 0) || !(atr > 0)) return fallback;
    const rawPct = (1.5 * atr / px) * 100;
    const minStop = isLev ? 3.5 : 2.5;
    const maxStop = isLev ? 8.0 : 6.0;
    return Math.round(Math.max(minStop, Math.min(maxStop, rawPct)) * 100) / 100;
  }

  function calcAtrPositionBudget(equity, cash, cand, riskPct = null, profile = RISK_PROFILES.aggressive) {
    const prof = profile || RISK_PROFILES.aggressive;
    const rPct = riskPct != null ? Number(riskPct) : prof.riskPerTradePct;
    const eq = Number(equity || INITIAL_CASH);
    const stopPct = calcDynamicStopPct(cand);
    const riskTwd = eq * (rPct / 100);
    const byRisk = Math.round(riskTwd / (stopPct / 100));
    const singleCap = Math.round(eq * (isLeveragedInstrument(cand?.code) ? prof.maxLevPosPct : prof.maxSinglePosPct));
    const budget = Math.min(Number(cash || 0), byRisk, singleCap);
    return {
      budget: Math.max(0, budget),
      stopPct,
      riskTwd: Math.round(budget * (stopPct / 100)),
      bindingConstraint: budget === singleCap ? '單筆上限' : (budget === byRisk ? 'ATR風控' : '可用現金'),
    };
  }

  function calcFuturesOpenFill(price, contracts, direction = 'LONG', opts = {}) {
    const p = Number(price);
    const qty = Math.floor(Number(contracts));
    if (!(p > 0) || !(qty >= 1)) return null;
    const slip = opts.slippagePts != null ? Number(opts.slippagePts) : TMF_SPEC.slippagePts;
    const isShort = direction === 'SHORT';
    const fillPrice = Math.round((isShort ? (p - slip) : (p + slip)) * 100) / 100;
    const notional = Math.round(fillPrice * TMF_SPEC.multiplier * qty);
    const fee = TMF_SPEC.feePerContract * qty;
    const tax = Math.max(1, Math.floor(notional * TMF_SPEC.taxRate));
    const margin = TMF_SPEC.initialMargin * qty;
    return {
      fillPrice,
      contracts: qty,
      direction: isShort ? 'SHORT' : 'LONG',
      notional,
      margin,
      fee,
      tax,
      totalOutlay: margin + fee + tax,
    };
  }

  function calcFuturesCloseFill(price, contracts, direction = 'LONG', opts = {}) {
    const p = Number(price);
    const qty = Math.floor(Number(contracts));
    if (!(p > 0) || !(qty >= 1)) return null;
    const slip = opts.slippagePts != null ? Number(opts.slippagePts) : TMF_SPEC.slippagePts;
    const isShort = direction === 'SHORT';
    const fillPrice = Math.round((isShort ? (p + slip) : (p - slip)) * 100) / 100;
    const notional = Math.round(fillPrice * TMF_SPEC.multiplier * qty);
    const fee = TMF_SPEC.feePerContract * qty;
    const tax = Math.max(1, Math.floor(notional * TMF_SPEC.taxRate));
    return { fillPrice, contracts: qty, notional, fee, tax, closeCost: fee + tax };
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
      fillPrice, shares: sh, gross: grossTwd,
      grossNative: Math.round(grossNative * 100) / 100,
      fee, totalCost: grossTwd + fee, fxRate: fx,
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
      fillPrice, shares: sh, gross: grossTwd,
      grossNative: Math.round(grossNative * 100) / 100,
      fee, tax, netProceeds: Math.max(0, grossTwd - fee - tax),
      fxRate: fx, currency: isUs ? 'USD' : 'TWD',
    };
  }

  function normalizeInitialCash(val) {
    const n = Math.round(Number(val));
    if (!Number.isFinite(n) || n < MIN_INITIAL_CASH) return INITIAL_CASH;
    return Math.min(MAX_INITIAL_CASH, n);
  }

  function normalizeTargetEquity(val, initCash) {
    const base = normalizeInitialCash(initCash);
    const n = Math.round(Number(val));
    if (!Number.isFinite(n) || n <= base) return Math.min(MAX_TARGET_EQUITY, base * 2);
    return Math.min(MAX_TARGET_EQUITY, n);
  }

  function fmtTradeTs(ts) {
    if (!ts) return '—';
    const ms = Date.parse(String(ts));
    if (!Number.isFinite(ms)) return String(ts).slice(5, 16).replace('T', ' ');
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Taipei',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date(ms));
      const m = Object.fromEntries(parts.map(p => [p.type, p.value]));
      const hh = m.hour === '24' ? '00' : m.hour;
      return `${m.month}-${m.day} ${hh}:${m.minute}`;
    } catch (e) {
      return String(ts).slice(5, 16).replace('T', ' ');
    }
  }

  function fmtShortAmt(n) {
    const v = Number(n) || 0;
    if (v >= 10000 && v % 1000 === 0) {
      const w = v / 10000;
      return `${Number.isInteger(w) ? w : w.toFixed(1)}萬`;
    }
    return `NT$ ${Math.round(v).toLocaleString()}`;
  }

  function createInitialState(startDate = '', riskProfile = 'aggressive', initialCash = INITIAL_CASH, targetEquity = null) {
    const nowIso = new Date().toISOString();
    const initCash = normalizeInitialCash(initialCash);
    const tgtEq = normalizeTargetEquity(targetEquity, initCash);
    return {
      version: 4,
      strategyVersion: STRATEGY_VERSION,
      riskProfile: RISK_PROFILES[riskProfile] ? riskProfile : 'aggressive',
      traderName: TRADER_NAME,
      initialCash: initCash,
      targetEquity: tgtEq,
      challengeDays: CHALLENGE_DAYS,
      startDate: startDate || nowIso.slice(0, 10),
      tradingDaysUsed: [],
      status: 'running',
      cash: initCash,
      peakEquity: initCash,
      positions: {},
      trades: [],
      equityCurve: [{ ts: nowIso, date: startDate || nowIso.slice(0, 10), equity: initCash, cash: initCash, marketValue: 0 }],
      cooldowns: {},
      totalFees: 0,
      totalTax: 0,
      wins: 0,
      losses: 0,
      realizedPnl: 0,
      lastFxRate: DEFAULT_FX,
      lastScanAt: null,
      lastScanSummary: '待掃描（Pro v4：台股＋美股＋微台指日夜盤期貨）',
      universeCount: 0,
      updatedAt: nowIso,
      source: 'browser',
      customConfig: false,
    };
  }

  function computePortfolioStats(pt, priceMap = {}, fxRate = null) {
    const prof = getRiskProfile(pt);
    const cash = Number(pt?.cash ?? INITIAL_CASH);
    const liveFx = Number(fxRate || pt?.lastFxRate || DEFAULT_FX);
    let marketValue = 0;
    let unrealizedPnl = 0;
    let totalOpenRiskTwd = 0;
    let netEffectiveExposureTwd = 0;
    let spotNetEffectiveExposureTwd = 0;
    let grossEffectiveExposureTwd = 0;
    let maintMarginRequired = 0;
    const positionsList = [];

    for (const pos of Object.values(pt?.positions || {})) {
      if (!pos || !(pos.shares > 0)) continue;
      const isFut = isFuturesCode(pos.code, pos.market, pos.kind);
      const isUs = isUsMarket(pos.code, pos.market, pos.kind);
      const livePx = Number(priceMap[pos.code] ?? pos.lastPrice ?? pos.avgCost);
      const dir = pos.direction === 'SHORT' ? 'SHORT' : 'LONG';

      if (isFut) {
        const sign = dir === 'SHORT' ? -1 : 1;
        const mult = Number(pos.multiplier || TMF_SPEC.multiplier);
        const rawPnl = Math.round((livePx - pos.avgCost) * sign * mult * pos.shares);
        const closeEst = calcFuturesCloseFill(livePx, pos.shares, dir, { slippagePts: 0 });
        const estCost = closeEst ? closeEst.closeCost : 23 * pos.shares;
        const marginLocked = Number(pos.marginLocked ?? (TMF_SPEC.initialMargin * pos.shares));
        const netVal = Math.max(0, marginLocked + rawPnl - estCost);
        const pnl = rawPnl - estCost - (pos.entryFee || 0) - (pos.entryTax || 0);
        const pnlPct = marginLocked > 0 ? (pnl / marginLocked) * 100 : 0;
        const bestPx = dir === 'SHORT'
          ? Math.min(Number(pos.bestPrice ?? pos.avgCost), livePx)
          : Math.max(Number(pos.highPrice ?? pos.avgCost), livePx);
        const stopPts = Number(pos.stopPts || TMF_SPEC.defaultStopPts);
        const stopPx = pos.stopPrice != null ? Number(pos.stopPrice) : (dir === 'SHORT' ? pos.avgCost + stopPts : pos.avgCost - stopPts);
        const rUnit = Math.max(10, Math.abs(pos.avgCost - stopPx));
        const currentR = Math.round((((livePx - pos.avgCost) * sign) / rUnit) * 100) / 100;
        const peakR = Math.round((((bestPx - pos.avgCost) * sign) / rUnit) * 100) / 100;
        const trailActive = peakR >= TRAIL_ACTIVATE_R;
        const trailStopPx = trailActive
          ? Math.round((dir === 'SHORT' ? Math.min(pos.avgCost - 10, bestPx + Math.round(rUnit * 0.7)) : Math.max(pos.avgCost + 10, bestPx - Math.round(rUnit * 0.7))) * 100) / 100
          : null;
        const effStop = trailStopPx != null ? (dir === 'SHORT' ? Math.min(stopPx, trailStopPx) : Math.max(stopPx, trailStopPx)) : stopPx;
        const openRiskPts = Math.max(0, (livePx - effStop) * sign);
        const openRiskTwd = Math.round(openRiskPts * mult * pos.shares);
        const notional = Math.round(livePx * mult * pos.shares);

        marketValue += netVal;
        unrealizedPnl += pnl;
        totalOpenRiskTwd += openRiskTwd;
        netEffectiveExposureTwd += notional * sign;
        grossEffectiveExposureTwd += notional;
        maintMarginRequired += TMF_SPEC.maintMargin * pos.shares;

        positionsList.push({
          ...pos,
          market: 'TW_FUT',
          currency: 'TWD',
          direction: dir,
          lev: sign * Math.round((notional / Math.max(1, marginLocked)) * 10) / 10,
          corrGroup: getCorrGroup(pos.code, dir),
          livePx,
          marketValue: netVal,
          pnl,
          pnlPct,
          stopPx,
          currentR,
          peakR,
          trailActive,
          trailStopPx,
          openRiskTwd,
        });
        continue;
      }

      const sellEst = calcSellFill(livePx, pos.shares, pos.kind, {
        code: pos.code, market: isUs ? 'US' : 'TW', fxRate: liveFx, slippage: 0,
      });
      const netVal = sellEst ? sellEst.netProceeds : Math.round(livePx * pos.shares * (isUs ? liveFx : 1));
      const entryFx = isUs ? (Number(pos.entryFxRate) || liveFx) : 1;
      const costBasis = pos.costTwd != null
        ? Number(pos.costTwd)
        : Math.round(pos.avgCost * pos.shares * entryFx) + (pos.entryFee || 0);
      const pnl = netVal - costBasis;
      const pnlPct = costBasis > 0 ? (pnl / costBasis) * 100 : 0;
      const highPx = Math.max(Number(pos.highPrice || pos.avgCost), livePx);
      const stopPct = Number(pos.stopPct) > 0 ? Number(pos.stopPct) : (US_LEV_CODES.has(pos.code) ? Math.abs(LEV_US_STOP_LOSS_PCT) : Math.abs(STOP_LOSS_PCT));
      const stopPx = pos.stopPrice != null ? Number(pos.stopPrice) : Math.round(pos.avgCost * (1 - stopPct / 100) * 100) / 100;
      const rUnitPx = Math.max(0.01, pos.avgCost - stopPx);
      const currentR = Math.round(((livePx - pos.avgCost) / rUnitPx) * 100) / 100;
      const peakR = Math.round(((highPx - pos.avgCost) / rUnitPx) * 100) / 100;
      const trailActive = peakR >= TRAIL_ACTIVATE_R;
      const atrTrailPx = pos.atr > 0 ? (highPx - Number(pos.atr)) : (highPx * (1 - TRAIL_PULLBACK_PCT / 100));
      const trailStopPx = trailActive ? Math.round(Math.max(pos.avgCost * 1.003, atrTrailPx) * 100) / 100 : null;
      const effectiveStopPx = trailStopPx ? Math.max(stopPx, trailStopPx) : stopPx;
      const openRiskTwd = Math.round(Math.max(0, (livePx - effectiveStopPx) * pos.shares) * (isUs ? liveFx : 1));
      const lev = getLeverage(pos.code);

      marketValue += netVal;
      unrealizedPnl += pnl;
      totalOpenRiskTwd += openRiskTwd;
      netEffectiveExposureTwd += netVal * lev;
      spotNetEffectiveExposureTwd += netVal * lev;
      grossEffectiveExposureTwd += netVal * Math.abs(lev);

      positionsList.push({
        ...pos,
        market: isUs ? 'US' : 'TW',
        currency: isUs ? 'USD' : 'TWD',
        direction: 'LONG',
        lev,
        corrGroup: getCorrGroup(pos.code),
        livePx,
        marketValue: netVal,
        pnl,
        pnlPct,
        highPx,
        stopPct,
        stopPx,
        currentR,
        peakR,
        trailActive,
        trailStopPx,
        openRiskTwd,
      });
    }

    const equity = Math.round(cash + marketValue);
    const initial = Number(pt?.initialCash || INITIAL_CASH);
    const target = Number(pt?.targetEquity || TARGET_EQUITY);
    const curveMax = (pt?.equityCurve || []).reduce((m, p) => Math.max(m, Number(p?.equity || 0)), initial);
    const peakEquity = Math.max(Number(pt?.peakEquity || initial), curveMax, equity);
    const drawdownPct = peakEquity > 0 ? Math.round(((peakEquity - equity) / peakEquity) * 10000) / 100 : 0;
    const riskMode = drawdownPct >= prof.ddBreakerPct ? 'circuit_breaker' : (drawdownPct >= prof.ddDefensivePct ? 'defensive' : 'normal');
    const portfolioHeatPct = equity > 0 ? Math.round((totalOpenRiskTwd / equity) * 10000) / 100 : 0;
    const netLeverage = equity > 0 ? Math.round((netEffectiveExposureTwd / equity) * 100) / 100 : 0;
    const spotNetLeverage = equity > 0 ? Math.round((spotNetEffectiveExposureTwd / equity) * 100) / 100 : 0;
    const grossLeverage = equity > 0 ? Math.round((grossEffectiveExposureTwd / equity) * 100) / 100 : 0;
    const marginRatioPct = maintMarginRequired > 0 ? Math.round((equity / maintMarginRequired) * 1000) / 10 : null;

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
      peakEquity,
      drawdownPct,
      riskMode,
      riskProfile: prof.key,
      riskProfileLabel: prof.label,
      portfolioHeatPct,
      totalOpenRiskTwd,
      netLeverage,
      spotNetLeverage,
      grossLeverage,
      maintMarginRequired,
      marginRatioPct,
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

  function scoreFuturesCandidate(cand, macro = {}) {
    if (!cand || !(Number(cand.price) > 0)) return { score: -99, direction: null, reasons: [] };
    const px = Number(cand.price);
    const chg = Number(cand.changePct ?? 0);
    const highPx = cand.high != null ? Number(cand.high) : null;
    const lowPx = cand.low != null ? Number(cand.low) : null;
    const clv = (highPx != null && lowPx != null && highPx > lowPx) ? (px - lowPx) / (highPx - lowPx) : 0.5;
    const pUp = Number(macro.pUp ?? 0.45);
    const pDown = Number(macro.pDown ?? 0.30);
    const qqqChg = Number(macro.qqqChg ?? 0);
    const soxChg = Number(macro.soxChg ?? 0);
    const flashNet = Number(macro.flashBull ?? 0) - Number(macro.flashBear ?? 0);
    const isNight = Boolean(cand.isNight);

    // Evaluate LONG vs SHORT momentum & regime alignment
    let longScore = 0, shortScore = 0;
    const longReasons = [], shortReasons = [];

    if (chg >= 0.4 && chg <= 2.8) {
      longScore += 1.6;
      longReasons.push(`${isNight ? '夜盤' : '日盤'}偏多動能+${chg.toFixed(2)}%`);
    } else if (chg > 2.8) {
      longScore -= 1.0;
    }
    if (clv >= 0.65 && chg > 0) { longScore += 0.7; longReasons.push(`高檔強勢(CLV ${(clv * 100).toFixed(0)}%)`); }
    if (!isNight && pUp >= 0.52) { longScore += 1.0; longReasons.push(`V2大盤偏多(${Math.round(pUp * 100)}%)`); }
    if (isNight && (qqqChg >= 0.7 || soxChg >= 1.2)) { longScore += 1.1; longReasons.push(`美股夜盤順風(QQQ ${qqqChg >= 0 ? '+' : ''}${qqqChg.toFixed(1)}%)`); }
    if (flashNet >= 2) { longScore += 0.5; longReasons.push('國際快訊偏多'); }

    if (chg <= -0.4 && chg >= -2.8) {
      shortScore += 1.6;
      shortReasons.push(`${isNight ? '夜盤' : '日盤'}偏空動能${chg.toFixed(2)}%`);
    } else if (chg < -2.8) {
      shortScore -= 1.0;
    }
    if (clv <= 0.35 && chg < 0) { shortScore += 0.7; shortReasons.push(`低檔弱勢(CLV ${(clv * 100).toFixed(0)}%)`); }
    if (!isNight && pDown >= 0.52) { shortScore += 1.0; shortReasons.push(`V2大盤偏空(${Math.round(pDown * 100)}%)`); }
    if (isNight && (qqqChg <= -0.7 || soxChg <= -1.2)) { shortScore += 1.1; shortReasons.push(`美股夜盤轉空(QQQ ${qqqChg.toFixed(1)}%)`); }
    if (flashNet <= -2) { shortScore += 0.5; shortReasons.push('國際快訊偏空'); }

    if (longScore >= shortScore && longScore >= 2.2) {
      return { score: Math.round(longScore * 100) / 100, direction: 'LONG', reasons: longReasons };
    }
    if (shortScore > longScore && shortScore >= 2.2) {
      return { score: Math.round(shortScore * 100) / 100, direction: 'SHORT', reasons: shortReasons };
    }
    return { score: -99, direction: null, reasons: ['微台指方向訊號未達門檻'] };
  }

  function scoreCandidate(cand, macro = {}) {
    if (!cand) return { score: -99, reasons: [] };
    if (isFuturesCode(cand.code, cand.market, cand.kind)) {
      return scoreFuturesCandidate(cand, macro);
    }
    const isUs = isUsMarket(cand.code, cand.market, cand.kind);
    const px = Number(cand.price || 0);
    const chg = Number(cand.changePct ?? 0);
    if (isUs ? !(px >= 2) : !(px >= 10)) return { score: -99, reasons: [] };
    if (!isUs && (chg >= 9.4 || chg <= -9.4)) return { score: -99, reasons: ['漲跌停鎖死略過'] };

    let score = 0;
    const reasons = [];
    const isLev = isLeveragedInstrument(cand.code);
    const vwap = cand.vwap != null ? Number(cand.vwap) : null;
    const openPx = cand.open != null ? Number(cand.open) : null;
    const highPx = cand.high != null ? Number(cand.high) : null;
    const lowPx = cand.low != null ? Number(cand.low) : null;
    const rvol = cand.rvol != null ? Number(cand.rvol) : null;
    const flashNet = Number(macro.flashBull ?? 0) - Number(macro.flashBear ?? 0);

    if (highPx != null && lowPx != null && highPx > lowPx) {
      const clv = (px - lowPx) / (highPx - lowPx);
      if (clv < 0.35 && chg > 1.0) {
        return { score: -99, reasons: [`長上影線出貨(CLV ${(clv * 100).toFixed(0)}%)拒絕追高`] };
      }
      if (clv >= 0.72) {
        score += 0.6;
        reasons.push(`收盤強度佳(CLV ${(clv * 100).toFixed(0)}%)`);
      }
    }

    if (vwap && vwap > 0) {
      const vwapDevPct = ((px / vwap) - 1) * 100;
      const maxVwapDev = isLev ? 6.0 : 4.5;
      if (vwapDevPct > maxVwapDev) {
        return { score: -99, reasons: [`高於VWAP +${vwapDevPct.toFixed(1)}%過熱拒追`] };
      }
      if (vwapDevPct >= 0 && vwapDevPct <= 2.2) {
        score += 0.7;
        reasons.push(`貼近VWAP(+${vwapDevPct.toFixed(1)}%)良性突破`);
      } else if (vwapDevPct < -0.5) {
        score -= 0.8;
        reasons.push('跌破VWAP動能轉弱');
      }
    }
    if (openPx && openPx > 0) {
      const fromOpenPct = ((px / openPx) - 1) * 100;
      if (fromOpenPct > (isLev ? 8.5 : 6.5)) {
        return { score: -99, reasons: [`盤中自開盤急衝+${fromOpenPct.toFixed(1)}%防追高`] };
      }
    }

    if (rvol != null && rvol > 0) {
      if (rvol >= 1.3) {
        score += 0.8;
        reasons.push(`量能放大(${rvol.toFixed(1)}x)`);
      } else if (rvol < 0.55) {
        score -= 0.6;
        reasons.push(`量縮(${rvol.toFixed(1)}x)`);
      }
    }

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
          score += 2.6;
          reasons.push(`美股轉弱(QQQ ${qqqChg.toFixed(1)}%)反向避險+${chg.toFixed(1)}%`);
          if (chg > 14.0 && !vwap) {
            return { score: -99, reasons: [`反向ETF已飆漲+${chg.toFixed(1)}%拒追高`] };
          }
          if (aboveSma20) { score += 0.7; reasons.push('站上20日線'); }
          if (flashNet <= -2) { score += 0.7; reasons.push('國際快訊偏空共振'); }
        } else {
          return { score: -99, reasons: ['美股未明顯轉空'] };
        }
      } else {
        if (usBearish && chg < 1.5) return { score: -99, reasons: ['美股偏空略過弱勢多單'] };
        if (chg >= 1.2 && chg <= 8.5) { score += 1.6; reasons.push(`盤中強勢+${chg.toFixed(1)}%`); }
        else if (chg > 8.5) { score -= 0.8; reasons.push(`漲幅過大+${chg.toFixed(1)}%防追高`); }
        else if (chg < -2.0) { score -= 1.5; }
        if (aboveSma20) { score += 0.9; reasons.push('站上MA20'); }
        if (macdBull) { score += 0.8; reasons.push('MACD偏多'); }
        if (rsi != null && rsi >= 52 && rsi <= 72) { score += 0.7; reasons.push(`RSI ${Math.round(rsi)}健康強勢`); }
        else if (rsi != null && rsi > 78) { score -= 1.2; reasons.push('RSI超買過熱'); }
        if (US_LEV_CODES.has(cand.code) && qqqChg >= 0.8 && chg >= 1.5) {
          score += 1.0;
          reasons.push('美股多頭啟動槓桿');
        }
        if (flashNet >= 2) { score += 0.5; reasons.push('快訊偏多順風'); }
        else if (flashNet <= -3) { score -= 0.9; reasons.push('重大利空快訊壓抑'); }
      }
      return { score: Math.round(score * 100) / 100, reasons };
    }

    const isInverse = cand.code === '00632R';
    const isLeveraged = cand.code === '00631L' || cand.code === '00685L';
    const pUp = Number(macro.pUp ?? 0.45);
    const pDown = Number(macro.pDown ?? 0.30);

    if (isInverse) {
      if (pDown >= 0.55 || flashNet <= -3) {
        score += 3.0;
        reasons.push(`大盤偏空(V2 ${Math.round(pDown * 100)}%)啟用反向避險`);
      } else {
        return { score: -99, reasons: ['大盤未達偏空門檻'] };
      }
    } else {
      if (pDown >= 0.55) return { score: -99, reasons: ['大盤V2偏空禁開新多單'] };
      if (cand.judgeScore != null && Number.isFinite(Number(cand.judgeScore))) {
        score += Number(cand.judgeScore) * 0.65;
        if (cand.judgeScore >= 2) reasons.push(`技術評分+${cand.judgeScore.toFixed(1)}`);
      }
      if (cand.arrangement === '多頭排列') { score += 1.1; reasons.push('均線多頭排列'); }
      else if (cand.arrangement === '空頭排列') { score -= 1.5; }
      if (chg >= 1.2 && chg <= 6.5) { score += 1.3; reasons.push(`盤中強勢+${chg.toFixed(1)}%`); }
      else if (chg > 7.5) { return { score: -99, reasons: [`台股漲幅+${chg.toFixed(1)}%過熱拒追`] }; }
      else if (chg < -2.0) { score -= 1.2; }
      if (cand.streak != null && cand.streak >= 2) { score += 0.9; reasons.push(`法人連買${cand.streak}日`); }
      if (cand.amt1Yi != null && cand.amt1Yi >= 2) { score += 1.0; reasons.push(`法人買超${cand.amt1Yi.toFixed(1)}億`); }
      if (cand.bias20 != null && cand.bias20 > 10) { score -= 1.4; reasons.push('20MA乖離過熱'); }
      if (isLeveraged && pUp >= 0.55) { score += 1.2; reasons.push(`大盤V2偏多(${Math.round(pUp * 100)}%)正2順勢`); }
      if (flashNet >= 2) { score += 0.4; reasons.push('快訊偏多'); }
      else if (flashNet <= -3) { score -= 0.9; reasons.push('重大利空快訊減分'); }
    }
    return { score: Math.round(score * 100) / 100, reasons };
  }

  function canAddPosition(pt, cand, budgetTwd, statsNow) {
    const prof = getRiskProfile(pt);
    if (!cand || !(budgetTwd > 0)) return { ok: false, reason: '預算不足' };
    if (statsNow.riskMode === 'circuit_breaker') {
      return { ok: false, reason: `回撤達 ${statsNow.drawdownPct}% 觸發熔斷保護，暫停開新倉` };
    }
    if (isFuturesCode(cand.code, cand.market, cand.kind)) {
      if (pt.positions?.TMF) return { ok: false, reason: '已持有微台指倉位，避免同商品重複開倉' };
      if (pt.cash < TMF_SPEC.initialMargin + 3000) {
        return { ok: false, reason: `可用現金不足微台指原始保證金(${TMF_SPEC.initialMargin.toLocaleString()})+安全緩衝` };
      }
      const stopPts = cand.atr > 0 ? Math.max(TMF_SPEC.minStopPts, Math.min(TMF_SPEC.maxStopPts, Math.round(1.2 * cand.atr))) : TMF_SPEC.defaultStopPts;
      const newRiskPct = statsNow.equity > 0 ? ((stopPts * TMF_SPEC.multiplier) / statsNow.equity) * 100 : 0;
      if (statsNow.portfolioHeatPct + newRiskPct > prof.maxPortfolioHeatPct) {
        return { ok: false, reason: `組合熱度將達 ${(statsNow.portfolioHeatPct + newRiskPct).toFixed(1)}%，超過上限 ${prof.maxPortfolioHeatPct}%` };
      }
      return { ok: true, reason: '' };
    }

    const candGroup = getCorrGroup(cand.code);
    if (isLeveragedInstrument(cand.code)) {
      const conflict = statsNow.positionsList.find(p => p.corrGroup === candGroup && p.code !== cand.code);
      if (conflict) {
        return { ok: false, reason: `同向高相關槓桿群組(${candGroup})已持有 ${conflict.code}，避免雙重槓桿疊加` };
      }
    }
    const maxLev = statsNow.riskMode === 'defensive' ? Math.min(1.4, prof.maxNetLeverage * 0.5) : prof.maxNetLeverage;
    const candLev = getLeverage(cand.code);
    const baseSpotLev = statsNow.spotNetLeverage != null ? statsNow.spotNetLeverage : statsNow.netLeverage;
    const projectedNetLev = statsNow.equity > 0
      ? Math.abs(baseSpotLev + (budgetTwd * candLev) / statsNow.equity)
      : 0;
    if (projectedNetLev > maxLev) {
      return { ok: false, reason: `現貨淨有效槓桿將達 ${projectedNetLev.toFixed(2)}x，超過上限 ${maxLev.toFixed(1)}x` };
    }
    const stopPct = calcDynamicStopPct(cand);
    const newRiskPct = statsNow.equity > 0 ? ((budgetTwd * (stopPct / 100)) / statsNow.equity) * 100 : 0;
    if (statsNow.portfolioHeatPct + newRiskPct > prof.maxPortfolioHeatPct) {
      return { ok: false, reason: `組合熱度將達 ${(statsNow.portfolioHeatPct + newRiskPct).toFixed(1)}%，超過上限 ${prof.maxPortfolioHeatPct}%` };
    }
    return { ok: true, reason: '' };
  }

  function executeFuturesOpen(pt, cand, contracts, direction, nowIso, dateStr, reason) {
    if (!pt || !cand || !(cand.price > 0) || !(contracts >= 1)) return null;
    const fill = calcFuturesOpenFill(cand.price, contracts, direction);
    if (!fill || fill.totalOutlay > pt.cash) return null;

    const stopPts = cand.atr > 0
      ? Math.max(TMF_SPEC.minStopPts, Math.min(TMF_SPEC.maxStopPts, Math.round(1.2 * cand.atr)))
      : TMF_SPEC.defaultStopPts;
    const stopPrice = direction === 'SHORT'
      ? Math.round((fill.fillPrice + stopPts) * 100) / 100
      : Math.round((fill.fillPrice - stopPts) * 100) / 100;

    pt.cash = Math.round((pt.cash - fill.totalOutlay) * 100) / 100;
    pt.totalFees = Math.round(((pt.totalFees || 0) + fill.fee) * 100) / 100;
    pt.totalTax = Math.round(((pt.totalTax || 0) + fill.tax) * 100) / 100;

    pt.positions.TMF = {
      code: 'TMF',
      name: TMF_SPEC.name,
      market: 'TW_FUT',
      currency: 'TWD',
      kind: 'futures',
      direction: fill.direction,
      multiplier: TMF_SPEC.multiplier,
      shares: fill.contracts,
      avgCost: fill.fillPrice,
      highPrice: fill.fillPrice,
      bestPrice: fill.fillPrice,
      lastPrice: cand.price,
      marginLocked: fill.margin,
      stopPts,
      stopPrice,
      entryFee: fill.fee,
      entryTax: fill.tax,
      entryTime: nowIso,
      entryDate: dateStr,
      entryReason: reason,
      halfTpDone: false,
      pyramided: false,
    };

    const trade = {
      id: `FUT${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: nowIso,
      date: dateStr,
      market: 'TW_FUT',
      currency: 'TWD',
      fxRate: 1,
      side: fill.direction === 'SHORT' ? 'SHORT' : 'BUY',
      tag: fill.direction === 'SHORT' ? '期貨放空' : '期貨做多',
      code: 'TMF',
      name: TMF_SPEC.name,
      shares: fill.contracts,
      price: fill.fillPrice,
      gross: fill.margin,
      fee: fill.fee,
      tax: fill.tax,
      net: -fill.totalOutlay,
      realizedPnl: null,
      realizedPnlPct: null,
      reason,
    };
    pt.trades.unshift(trade);
    if (pt.trades.length > 150) pt.trades.length = 150;
    pt.updatedAt = nowIso;
    return trade;
  }

  function executeFuturesClose(pt, price, contractsToClose, nowIso, dateStr, tag, reason, nowMs = Date.now()) {
    const pos = pt?.positions?.TMF;
    if (!pos || !(pos.shares > 0) || !(price > 0)) return null;
    const qty = Math.min(pos.shares, Math.max(1, Math.floor(contractsToClose || pos.shares)));
    const dir = pos.direction === 'SHORT' ? 'SHORT' : 'LONG';
    const fill = calcFuturesCloseFill(price, qty, dir);
    if (!fill) return null;

    const sign = dir === 'SHORT' ? -1 : 1;
    const mult = Number(pos.multiplier || TMF_SPEC.multiplier);
    const ratio = qty / pos.shares;
    const marginReleased = Math.round((pos.marginLocked || TMF_SPEC.initialMargin * pos.shares) * ratio);
    const rawPnl = Math.round((fill.fillPrice - pos.avgCost) * sign * mult * qty);
    const entryCostAlloc = Math.round(((pos.entryFee || 0) + (pos.entryTax || 0)) * ratio);
    const realizedPnl = rawPnl - fill.closeCost - entryCostAlloc;
    const realizedPnlPct = marginReleased > 0 ? Math.round((realizedPnl / marginReleased) * 10000) / 100 : 0;
    const cashReturn = Math.max(0, marginReleased + rawPnl - fill.closeCost);

    pt.cash = Math.round((pt.cash + cashReturn) * 100) / 100;
    pt.totalFees = Math.round(((pt.totalFees || 0) + fill.fee) * 100) / 100;
    pt.totalTax = Math.round(((pt.totalTax || 0) + fill.tax) * 100) / 100;
    pt.realizedPnl = Math.round(((pt.realizedPnl || 0) + realizedPnl) * 100) / 100;
    if (realizedPnl >= 0) pt.wins = (pt.wins || 0) + 1;
    else pt.losses = (pt.losses || 0) + 1;

    if (qty >= pos.shares) {
      delete pt.positions.TMF;
    } else {
      pos.shares -= qty;
      pos.marginLocked = Math.max(0, (pos.marginLocked || 0) - marginReleased);
      pos.lastPrice = price;
    }

    if (tag === '停損' || tag === '斷頭強平') {
      pt.cooldowns = pt.cooldowns || {};
      pt.cooldowns.TMF = nowMs + COOLDOWN_MS;
    }

    const trade = {
      id: `FUT${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: nowIso,
      date: dateStr,
      market: 'TW_FUT',
      currency: 'TWD',
      fxRate: 1,
      side: 'SELL',
      tag: tag || '期貨平倉',
      code: 'TMF',
      name: TMF_SPEC.name,
      shares: qty,
      price: fill.fillPrice,
      gross: marginReleased,
      fee: fill.fee,
      tax: fill.tax,
      net: cashReturn,
      realizedPnl,
      realizedPnlPct,
      reason,
    };
    pt.trades.unshift(trade);
    if (pt.trades.length > 150) pt.trades.length = 150;
    pt.updatedAt = nowIso;
    return trade;
  }

  function executeBuy(pt, cand, budgetTwd, nowIso, dateStr, reason, fxRate = DEFAULT_FX, tag = '買進') {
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

    const stopPct = calcDynamicStopPct(cand);
    const stopPrice = Math.round(fill.fillPrice * (1 - stopPct / 100) * 100) / 100;
    const atrVal = cand.atr != null && Number(cand.atr) > 0 ? Math.round(Number(cand.atr) * 100) / 100 : null;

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
      if (tag === '盈利加碼') {
        prev.pyramided = true;
        prev.stopPrice = Math.max(prev.stopPrice || 0, Math.round(prev.avgCost * 1.002 * 100) / 100);
      }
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
        atr: atrVal,
        stopPct,
        stopPrice,
        entryFxRate: fx,
        entryFee: fill.fee,
        costTwd: fill.totalCost,
        entryTime: nowIso,
        entryDate: dateStr,
        entryReason: reason,
        halfTpDone: false,
        pyramided: false,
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
      tag,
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
    if (isFuturesCode(pos.code, pos.market, pos.kind)) {
      return executeFuturesClose(pt, price, sharesToSell, nowIso, dateStr, tag, reason, nowMs);
    }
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
    const actions = [];
    if (!pt || pt.status !== 'running') return { traded: false, actions, reason: '未啟動' };
    const prof = getRiskProfile(pt);
    const futOpen = Boolean(ctx.futDayOpen || ctx.futNightOpen);
    const anyOpen = Boolean(ctx.twOpen || ctx.usOpen || futOpen);
    const fx = Number(ctx.fxRate || pt.lastFxRate || DEFAULT_FX);
    pt.lastFxRate = fx;
    if (!anyOpen) {
      pt.lastScanAt = ctx.nowIso;
      pt.lastScanSummary = '台股、微台指日夜盤與美股均休市中（待機監控）';
      return { traded: false, actions, reason: '休市' };
    }

    const activeDate = (ctx.twOpen || futOpen) ? ctx.dateStr : (ctx.usDate || ctx.dateStr);
    if (activeDate && !pt.tradingDaysUsed.includes(activeDate)) {
      pt.tradingDaysUsed.push(activeDate);
      pt.tradingDaysUsed.sort();
    }
    const dayNum = pt.tradingDaysUsed.length;
    const twFinalClose = ctx.twOpen && dayNum >= (pt.challengeDays || CHALLENGE_DAYS) && (ctx.mins ?? 0) >= 800;
    const futFinalClose = ctx.futDayOpen && dayNum >= (pt.challengeDays || CHALLENGE_DAYS) && (ctx.mins ?? 0) >= 815;
    const usFinalClose = ctx.usOpen && dayNum >= (pt.challengeDays || CHALLENGE_DAYS) && (ctx.usMins ?? 0) >= 945;
    const twPreClose = ctx.twOpen && (ctx.mins ?? 0) >= 795;
    const usPreClose = ctx.usOpen && (ctx.usMins ?? 0) >= 930;

    // 1. Check exits & pyramiding ONLY for markets currently open
    const preStats = computePortfolioStats(pt, ctx.priceMap, fx);
    for (const pos of Object.values(pt.positions)) {
      const isFut = isFuturesCode(pos.code, pos.market, pos.kind);
      const isUs = isUsMarket(pos.code, pos.market, pos.kind);
      if (isFut && !futOpen) continue;
      if (isUs && !ctx.usOpen) continue;
      if (!isFut && !isUs && !ctx.twOpen) continue;
      const px = Number(ctx.priceMap[pos.code]);
      if (!(px > 0)) continue;
      pos.lastPrice = px;

      if (isFut) {
        const dir = pos.direction === 'SHORT' ? 'SHORT' : 'LONG';
        const sign = dir === 'SHORT' ? -1 : 1;
        pos.bestPrice = dir === 'SHORT'
          ? Math.min(Number(pos.bestPrice ?? pos.avgCost), px)
          : Math.max(Number(pos.bestPrice ?? pos.avgCost), px);
        pos.highPrice = Math.max(Number(pos.highPrice ?? pos.avgCost), px);
        const stopPts = Number(pos.stopPts || TMF_SPEC.defaultStopPts);
        const stopPx = pos.stopPrice != null ? Number(pos.stopPrice) : (dir === 'SHORT' ? pos.avgCost + stopPts : pos.avgCost - stopPts);
        const rUnit = Math.max(10, Math.abs(pos.avgCost - stopPx));
        const curR = ((px - pos.avgCost) * sign) / rUnit;
        const peakR = ((pos.bestPrice - pos.avgCost) * sign) / rUnit;
        const bestPts = (pos.bestPrice - pos.avgCost) * (dir === 'SHORT' ? -1 : 1);
        const curPts = (px - pos.avgCost) * (dir === 'SHORT' ? -1 : 1);
        if (bestPts >= (prof.futBreakevenPts || 80)) {
          const bePx = dir === 'SHORT' ? (pos.avgCost - 15) : (pos.avgCost + 15);
          if ((dir === 'LONG' && bePx > stopPx) || (dir === 'SHORT' && bePx < stopPx)) {
            pos.stopPrice = bePx;
          }
        }
        const effStopPx = pos.stopPrice != null ? Number(pos.stopPrice) : stopPx;
        const trailPull = prof.futTrailPullbackPts || 50;
        const trailPx = dir === 'SHORT'
          ? Math.min(pos.avgCost - 15, pos.bestPrice + trailPull)
          : Math.max(pos.avgCost + 15, pos.bestPrice - trailPull);

        if (preStats.equity <= TMF_SPEC.maintMargin * pos.shares) {
          const t = executeFuturesClose(pt, px, pos.shares, ctx.nowIso, activeDate, '斷頭強平', `總權益低於維持保證金(${TMF_SPEC.maintMargin * pos.shares})觸發強制平倉`, ctx.nowMs);
          if (t) actions.push(t);
          continue;
        }
        if (futFinalClose) {
          const t = executeFuturesClose(pt, px, pos.shares, ctx.nowIso, activeDate, '結算', `第 ${dayNum} 交易日期貨尾盤結算`, ctx.nowMs);
          if (t) actions.push(t);
          continue;
        }
        if ((dir === 'LONG' && px <= effStopPx) || (dir === 'SHORT' && px >= effStopPx)) {
          const isBe = bestPts >= (prof.futBreakevenPts || 80);
          const t = executeFuturesClose(pt, px, pos.shares, ctx.nowIso, activeDate, isBe ? '保本出場' : '停損', `微台指${dir === 'SHORT' ? '空單' : '多單'}觸及${isBe ? '上移保本線' : '停損線'} ${effStopPx}`, ctx.nowMs);
          if (t) actions.push(t);
          continue;
        }
        if (bestPts >= (prof.futTrailActivatePts || 150) && ((dir === 'LONG' && px <= trailPx) || (dir === 'SHORT' && px >= trailPx))) {
          const t = executeFuturesClose(pt, px, pos.shares, ctx.nowIso, activeDate, '移動停利', `微台指曾浮盈 +${Math.round(bestPts)} 點，回測鎖利線 ${trailPx} 出場`, ctx.nowMs);
          if (t) actions.push(t);
          continue;
        }
        if (curPts >= (prof.futTpPts || 300)) {
          const t = executeFuturesClose(pt, px, pos.shares, ctx.nowIso, activeDate, '獲利了結', `微台指獲利達 +${Math.round(curPts)} 點，落袋為安`, ctx.nowMs);
          if (t) actions.push(t);
          continue;
        }
        continue;
      }

      if (px > (pos.highPrice || pos.avgCost)) pos.highPrice = px;
      const stopPct = Number(pos.stopPct) > 0 ? Number(pos.stopPct) : (US_LEV_CODES.has(pos.code) ? Math.abs(LEV_US_STOP_LOSS_PCT) : Math.abs(STOP_LOSS_PCT));
      const stopPx = pos.stopPrice != null ? Number(pos.stopPrice) : Math.round(pos.avgCost * (1 - stopPct / 100) * 100) / 100;
      const rUnit = Math.max(0.01, pos.avgCost - stopPx);
      const curR = (px - pos.avgCost) / rUnit;
      const peakR = ((pos.highPrice || px) - pos.avgCost) / rUnit;
      const atrTrailPx = pos.atr > 0 ? (pos.highPrice - Number(pos.atr)) : (pos.highPrice * (1 - TRAIL_PULLBACK_PCT / 100));
      const trailStopPx = Math.max(pos.avgCost * 1.003, atrTrailPx);

      if ((isUs && usFinalClose) || (!isUs && twFinalClose)) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, activeDate, '結算', `第 ${dayNum} 交易日尾盤自動結算清倉`, ctx.nowMs, fx);
        if (t) actions.push(t);
        continue;
      }
      if (px <= stopPx) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, activeDate, '停損', `觸及 ATR 動態停損線 ${stopPx}（-${stopPct.toFixed(1)}% / -1.0R）`, ctx.nowMs, fx);
        if (t) actions.push(t);
        continue;
      }
      if (peakR >= (prof.trailActivateR || TRAIL_ACTIVATE_R) && px <= trailStopPx) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, activeDate, '移動停利', `曾達 +${peakR.toFixed(1)}R，回測移動保本線 ${trailStopPx.toFixed(2)} 鎖利出場`, ctx.nowMs, fx);
        if (t) actions.push(t);
        continue;
      }
      if (!pos.halfTpDone && curR >= prof.halfTpR && (isUs ? pos.shares >= 0.04 : pos.shares >= 2)) {
        const half = isUs ? Math.round((pos.shares / 2) * 10000) / 10000 : Math.floor(pos.shares / 2);
        const t = executeSell(pt, pos.code, px, half, ctx.nowIso, activeDate, '分批停利', `獲利達 +${curR.toFixed(1)}R，先獲利了結半倉並將餘倉停損上移至保本`, ctx.nowMs, fx);
        if (t) {
          if (pt.positions[pos.code]) {
            pt.positions[pos.code].halfTpDone = true;
            pt.positions[pos.code].stopPrice = Math.max(stopPx, Math.round(pos.avgCost * 1.002 * 100) / 100);
          }
          actions.push(t);
        }
        continue;
      }
      // Cross-market pre-close capital rotation: clear weak/flat positions before close so next timezone market has dry powder;
      // keep strong winners (>= +0.8R) overnight, trimming 50% if overnight exposure in closing market exceeds 50% equity.
      if ((isUs && usPreClose) || (!isUs && twPreClose)) {
        const mktLbl = isUs ? '美股' : '台股';
        if (curR < 0.8) {
          const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, activeDate, '尾盤換現', `${mktLbl}收盤前動能不足（${curR >= 0 ? '+' : ''}${curR.toFixed(1)}R < +0.8R），主動平倉回收現金給下一時區市場`, ctx.nowMs, fx);
          if (t) actions.push(t);
          continue;
        }
        const statsRot = computePortfolioStats(pt, ctx.priceMap, fx);
        const mktMv = Object.values(pt.positions).reduce((acc, p2) => {
          if (isFuturesCode(p2.code, p2.market, p2.kind) || isUsMarket(p2.code, p2.market, p2.kind) !== isUs) return acc;
          const p2Px = Number(ctx.priceMap[p2.code] ?? p2.lastPrice ?? p2.avgCost);
          return acc + p2.shares * p2Px * (isUs ? fx : 1);
        }, 0);
        if (!pos.halfTpDone && statsRot.equity > 0 && (mktMv / statsRot.equity) > 0.50 && (isUs ? pos.shares >= 0.04 : pos.shares >= 2)) {
          const half = isUs ? Math.round((pos.shares / 2) * 10000) / 10000 : Math.floor(pos.shares / 2);
          const t = executeSell(pt, pos.code, px, half, ctx.nowIso, activeDate, '尾盤減碼留強', `${mktLbl}尾盤浮盈 +${curR.toFixed(1)}R 留強不滿倉，先減碼半數回收資金並上移保本`, ctx.nowMs, fx);
          if (t) {
            if (pt.positions[pos.code]) {
              pt.positions[pos.code].halfTpDone = true;
              pt.positions[pos.code].stopPrice = Math.max(stopPx, Math.round(pos.avgCost * 1.002 * 100) / 100);
            }
            actions.push(t);
          }
          continue;
        }
      }
      // Option B Pyramiding: add 50% size when winning >= +1.0R and move stop to breakeven
      if (prof.allowPyramid && !pos.pyramided && curR >= prof.pyramidAtR && pt.cash >= 3000) {
        const statsPy = computePortfolioStats(pt, ctx.priceMap, fx);
        const addBudget = Math.min(pt.cash, Math.round((pos.costTwd || 10000) * 0.5));
        if (statsPy.riskMode === 'normal' && addBudget >= 2500 && statsPy.investedPct < 88) {
          const gate = canAddPosition(pt, { code: pos.code, market: pos.market, kind: pos.kind, price: px, atr: pos.atr }, addBudget, statsPy);
          if (gate.ok) {
            const t = executeBuy(pt, { code: pos.code, name: pos.name, market: pos.market, kind: pos.kind, price: px, atr: pos.atr }, addBudget, ctx.nowIso, activeDate, `浮盈達 +${curR.toFixed(1)}R 啟動方案B順勢盈利加碼（停損同步上移至保本）`, fx, '盈利加碼');
            if (t) actions.push(t);
          }
        }
      }
    }

    if (twFinalClose || usFinalClose || futFinalClose) {
      if (Object.keys(pt.positions).length === 0) pt.status = 'completed';
    }

    // 2. Check new entries across TW spot, US spot/ETF, and TAIFEX TMF Day & Night Futures
    const openCount = Object.keys(pt.positions).length;
    const allowTwEntry = ctx.twOpen && (ctx.mins ?? 0) < 795;
    const allowUsEntry = ctx.usOpen && (ctx.usMins ?? 0) < 930;
    const allowFutEntry = (ctx.futDayOpen && (ctx.mins ?? 0) < 810) || (ctx.futNightOpen && ((ctx.mins ?? 0) >= 900 || (ctx.mins ?? 0) < 280));
    const blockedReasons = [];

    if (pt.status === 'running' && (allowTwEntry || allowUsEntry || allowFutEntry) && openCount < MAX_POSITIONS && pt.cash >= 3000) {
      const scored = (ctx.candidates || [])
        .filter(c => {
          const isFut = isFuturesCode(c.code, c.market, c.kind);
          const isUs = isUsMarket(c.code, c.market, c.kind);
          if (isFut && !allowFutEntry) return false;
          if (isUs && !allowUsEntry) return false;
          if (!isFut && !isUs && !allowTwEntry) return false;
          return !pt.positions[c.code] && !(pt.cooldowns?.[c.code] > ctx.nowMs);
        })
        .map(c => ({ cand: c, ...scoreCandidate(c, ctx.macro) }))
        .filter(x => x.score >= (prof.minScore || 2.2))
        .sort((a, b) => b.score - a.score);

      for (const pick of scored) {
        if (Object.keys(pt.positions).length >= MAX_POSITIONS || pt.cash < 3000) break;
        const statsNow = computePortfolioStats(pt, ctx.priceMap, fx);
        const isFut = isFuturesCode(pick.cand.code, pick.cand.market, pick.cand.kind);
        if (isFut) {
          const gate = canAddPosition(pt, pick.cand, TMF_SPEC.initialMargin, statsNow);
          if (!gate.ok) {
            blockedReasons.push(`${pick.cand.code}:${gate.reason}`);
            continue;
          }
          const dir = pick.direction === 'SHORT' ? 'SHORT' : 'LONG';
          const sessLbl = pick.cand.isNight ? '微台夜盤' : '微台日盤';
          const reason = `[${sessLbl}] Pro評分+${pick.score}｜${dir === 'SHORT' ? '放空' : '做多'} 1 口（保證金 ${TMF_SPEC.initialMargin.toLocaleString()}）｜${pick.reasons.slice(0, 3).join('、')}`;
          const t = executeFuturesOpen(pt, pick.cand, 1, dir, ctx.nowIso, activeDate, reason);
          if (t) actions.push(t);
          continue;
        }

        if (statsNow.investedPct >= 90) break;
        const vix = Number(ctx.macro?.vix ?? 18);
        const riskPct = (statsNow.riskMode === 'defensive' || vix >= 28) ? prof.riskPerTradePct * 0.5 : prof.riskPerTradePct;
        const sizing = calcAtrPositionBudget(statsNow.equity, pt.cash, pick.cand, riskPct, prof);
        if (sizing.budget < 2500) continue;

        const gate = canAddPosition(pt, pick.cand, sizing.budget, statsNow);
        if (!gate.ok) {
          blockedReasons.push(`${pick.cand.code}:${gate.reason}`);
          continue;
        }
        const mTag = isUsMarket(pick.cand.code, pick.cand.market, pick.cand.kind) ? '[美股]' : '[台股]';
        const reason = `${mTag} Pro評分+${pick.score}｜ATR停損-${sizing.stopPct}%（${sizing.bindingConstraint}）｜${pick.reasons.slice(0, 3).join('、')}`;
        const t = executeBuy(pt, pick.cand, sizing.budget, ctx.nowIso, activeDate, reason, fx);
        if (t) actions.push(t);
      }
    }

    const stats = computePortfolioStats(pt, ctx.priceMap, fx);
    pt.peakEquity = stats.peakEquity;
    const lastPt = pt.equityCurve[pt.equityCurve.length - 1];
    if (!lastPt || lastPt.date !== activeDate || Math.abs(lastPt.equity - stats.equity) >= 50 || actions.length > 0) {
      pt.equityCurve.push({ ts: ctx.nowIso, date: activeDate, equity: stats.equity, cash: stats.cash, marketValue: stats.marketValue });
      if (pt.equityCurve.length > 200) pt.equityCurve.shift();
    }
    const mktLabel = [
      ctx.twOpen ? '台股盤中' : '',
      ctx.futDayOpen ? '微台日盤' : (ctx.futNightOpen ? '微台夜盤' : ''),
      ctx.usOpen ? '美股盤中' : '',
    ].filter(Boolean).join('＋');
    pt.universeCount = (ctx.candidates || []).length;
    pt.lastScanAt = ctx.nowIso;
    const blockNote = blockedReasons.length ? `（風控攔截 ${blockedReasons.length} 檔）` : '';
    pt.lastScanSummary = actions.length
      ? `${mktLabel}掃描 ${pt.universeCount} 檔，執行 ${actions.length} 筆交易${blockNote}`
      : `${mktLabel}掃描 ${pt.universeCount} 檔，維持現有部位${blockNote}`;
    pt.updatedAt = ctx.nowIso;
    return { traded: actions.length > 0, actions, stats, blockedReasons };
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
    const sim = createInitialState(replayDates[0], ptState?.riskProfile || 'aggressive');
    const prof = getRiskProfile(sim);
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
        const atrWin = prevBars.slice(-14);
        const atr = atrWin.reduce((s, b, idx) => {
          const prevC = idx > 0 ? atrWin[idx - 1][4] : b[1];
          const tr = Math.max(b[2] - b[3], Math.abs(b[2] - prevC), Math.abs(b[3] - prevC));
          return s + tr;
        }, 0) / Math.max(1, atrWin.length);
        let jScore = 0;
        if (pLast[4] > ma5 && ma5 > ma10) jScore += 2.2;
        else if (pLast[4] < ma5 && ma5 < ma10) jScore -= 2.2;
        if (pLast[4] > ma20) jScore += 1.0;
        const bias20 = ma20 > 0 ? ((pLast[4] / ma20) - 1) * 100 : 0;
        candidates.push({
          code: item.code, name: item.name, kind: item.kind, market: 'TW',
          price: todayBar[1], changePct: prevChg, atr,
          judgeScore: jScore,
          arrangement: (ma5 > ma10 && ma10 >= ma20) ? '多頭排列' : (ma5 < ma10 ? '空頭排列' : '均線糾結'),
          bias20, streak: 0, amt1Yi: 0,
        });
      }

      if (Object.keys(sim.positions).length < MAX_POSITIONS && sim.cash >= 3000) {
        const ranked = candidates
          .filter(c => !sim.positions[c.code])
          .map(c => ({ cand: c, ...scoreCandidate(c, { pUp: 0.55, pDown: 0.25 }) }))
          .filter(x => x.score >= 2.2)
          .sort((a, b) => b.score - a.score);
        for (const pick of ranked) {
          if (Object.keys(sim.positions).length >= MAX_POSITIONS || sim.cash < 3000) break;
          const stNow = computePortfolioStats(sim, openMap);
          const sizing = calcAtrPositionBudget(stNow.equity, sim.cash, pick.cand, prof.riskPerTradePct, prof);
          if (sizing.budget < 2500) continue;
          if (!canAddPosition(sim, pick.cand, sizing.budget, stNow).ok) continue;
          executeBuy(sim, pick.cand, sizing.budget, `${d}T09:05:00+08:00`, d, `依 ${prevDate || '前日'} 收盤強勢訊號於開盤進場（Pro評分+${pick.score}・ATR停損-${sizing.stopPct}%）`);
        }
      }

      for (const pos of Object.values(sim.positions)) {
        const bar = byCode.get(pos.code)?.barMap.get(d);
        if (!bar) continue;
        const [, o, h, l, c] = bar;
        const stopTriggerPx = pos.stopPrice || (pos.avgCost * (1 + STOP_LOSS_PCT / 100));
        if (l <= stopTriggerPx) {
          const fillAt = Math.min(o, Math.round(stopTriggerPx * 100) / 100);
          executeSell(sim, pos.code, fillAt, pos.shares, `${d}T11:00:00+08:00`, d, '停損', `盤中低點 ${l} 觸及 ATR 停損線 ${stopTriggerPx}`);
          continue;
        }
        if (h > (pos.highPrice || pos.avgCost)) pos.highPrice = h;
        const rUnit = Math.max(0.01, pos.avgCost - stopTriggerPx);
        const peakR = (pos.highPrice - pos.avgCost) / rUnit;
        const trailPx = Math.max(pos.avgCost * 1.003, pos.atr > 0 ? (pos.highPrice - pos.atr) : (pos.highPrice * (1 - TRAIL_PULLBACK_PCT / 100)));
        if (peakR >= TRAIL_ACTIVATE_R && c <= trailPx) {
          executeSell(sim, pos.code, c, pos.shares, `${d}T13:20:00+08:00`, d, '移動停利', `曾達 +${peakR.toFixed(1)}R，收盤回測移動停利線出場`);
          continue;
        }
        if (isLastDay) {
          executeSell(sim, pos.code, c, pos.shares, `${d}T13:25:00+08:00`, d, '結算', '5 日挑戰最終交易日收盤平倉結算');
        } else {
          pos.lastPrice = c;
        }
      }

      const endStats = computePortfolioStats(sim, closeMap);
      sim.peakEquity = endStats.peakEquity;
      sim.equityCurve.push({ ts: `${d}T13:30:00+08:00`, date: d, equity: endStats.equity, cash: endStats.cash, marketValue: endStats.marketValue });
    }

    sim.status = 'completed';
    sim.universeCount = universeBars.length;
    sim.lastScanAt = `${replayDates[replayDates.length - 1]}T13:30:00+08:00`;
    sim.lastScanSummary = `完成 ${replayDates[0]}～${replayDates[replayDates.length - 1]} 共 5 個真實交易日 ${prof.label} 快轉模擬`;
    return { ok: true, state: sim, stats: computePortfolioStats(sim, {}), dates: replayDates };
  }

  /* ---------- Private Dashboard UI Binding ---------- */
  let hostCtx = null;
  let ptState = null;
  let replayView = null;
  let extraQuotes = {};
  let usQuotes = {};
  let dynamicUsCands = [];
  let dynamicTwCands = [];
  let scanBusy = false;

  async function fetchDynamicMarketScan(market, limit = 35, timeoutMs = 9000) {
    const isUs = market === 'america';
    const cols = ['name', 'description', 'close', 'change', 'open', 'high', 'low', 'volume', 'ATR', 'VWAP', 'RSI', 'MACD.macd', 'MACD.signal', 'SMA20', 'relative_volume_10d_calc', 'Value.Traded'];
    const filter = isUs
      ? [
          { left: 'exchange', operation: 'in_range', right: ['NASDAQ', 'NYSE', 'AMEX'] },
          { left: 'type', operation: 'in_range', right: ['stock', 'fund'] },
          { left: 'close', operation: 'greater', right: 5 },
          { left: 'Value.Traded', operation: 'greater', right: 100000000 },
          { left: 'change', operation: 'in_range', right: [0.8, 18] },
        ]
      : [
          { left: 'type', operation: 'in_range', right: ['stock', 'fund'] },
          { left: 'close', operation: 'greater', right: 10 },
          { left: 'Value.Traded', operation: 'greater', right: 100000000 },
          { left: 'change', operation: 'in_range', right: [0.5, 8.5] },
        ];
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(`https://scanner.tradingview.com/${market}/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({
          filter,
          columns: cols,
          sort: { sortBy: isUs ? 'relative_volume_10d_calc' : 'Value.Traded', sortOrder: 'desc' },
          range: [0, limit],
        }),
        signal: ctrl.signal,
      });
      if (!resp.ok) return [];
      const data = await resp.json();
      const out = [];
      for (const row of (data?.data || [])) {
        const d = row?.d || [];
        const code = String(d[0] || '').trim().toUpperCase();
        const close = Number(d[2]);
        if (!code || !(close > 0)) continue;
        if (isUs && !/^[A-Z]{1,6}$/.test(code)) continue;
        if (!isUs && !/^\d{4,6}[A-Z]?$/.test(code)) continue;
        const desc = String(d[1] || code).trim();
        out.push({
          code, name: desc.slice(0, 20) || code, tvSymbol: row.s || '',
          market: isUs ? 'US' : 'TW',
          kind: isUs ? (/ETF/i.test(desc) ? 'us_etf' : 'us_stock') : (isEtfCode(code) ? 'etf' : 'stock'),
          price: close, changePct: Number(d[3] ?? 0),
          open: d[4] ?? null, high: d[5] ?? null, low: d[6] ?? null,
          atr: d[8] ?? null, vwap: d[9] ?? null, rsi: d[10] ?? null,
          macd: d[11] ?? null, macdSig: d[12] ?? null, sma20: d[13] ?? null,
          rvol: d[14] ?? null, amt1Yi: isUs ? 0 : Math.round((Number(d[15] || 0) / 1e8) * 100) / 100,
        });
      }
      return out;
    } catch (e) {
      return [];
    } finally {
      clearTimeout(tid);
    }
  }

  async function fetchProTvScan(symbols, timeoutMs = 10000) {
    const tickers = [...new Set(symbols)];
    if (!tickers.length) return {};
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch('https://scanner.tradingview.com/global/scan?_=' + Date.now(), {
        cache: 'no-store',
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ symbols: { tickers }, columns: PRO_TV_COLS }),
        signal: ctrl.signal,
      });
      const j = await r.json();
      const out = {};
      for (const row of (j?.data || [])) {
        if (!row?.s || !Array.isArray(row.d)) continue;
        const q = {};
        PRO_TV_COLS.forEach((k, i) => { q[k] = row.d[i] ?? null; });
        if (q.close != null) out[row.s] = q;
      }
      return out;
    } finally {
      clearTimeout(tid);
    }
  }

  let lastCloudSyncMs = 0;

  function storageKey() {
    return hostCtx?.CFG?.paperTraderStorageKey || 'tw-stock-paper-trader-public-v1';
  }

  function normalizeLoadedState(st) {
    if (!st || typeof st !== 'object') return createInitialState(hostCtx?.FC?.tpDateStr?.() || '');
    if (!st.riskProfile) st.riskProfile = 'aggressive';
    st.traderName = TRADER_NAME;
    st.initialCash = normalizeInitialCash(st.initialCash);
    st.targetEquity = normalizeTargetEquity(st.targetEquity, st.initialCash);
    return st;
  }

  function loadState() {
    let local = null;
    try {
      const raw = localStorage.getItem(storageKey());
      if (raw) local = JSON.parse(raw);
    } catch (e) {}
    const def = hostCtx?.CFG?.defaultPaperTrader || null;
    let chosen = def ? JSON.parse(JSON.stringify(def)) : (local || createInitialState(hostCtx?.FC?.tpDateStr?.() || ''));
    if (local && def) {
      if (local.customConfig) {
        chosen = local;
      } else {
        const lt = Date.parse(local.updatedAt || '') || 0;
        const dt = Date.parse(def.updatedAt || '') || 0;
        chosen = dt > lt ? JSON.parse(JSON.stringify(def)) : local;
      }
    }
    return normalizeLoadedState(chosen);
  }

  function isCloudManaged() {
    return Boolean(hostCtx?.CFG?.paperTraderCloudUrl && !ptState?.customConfig);
  }

  function shouldApplyCloudState(localState, cloudState, force = false) {
    if (!cloudState || typeof cloudState.cash !== 'number' || typeof cloudState.positions !== 'object') return false;
    if (force) return true;
    if (localState?.customConfig) return false;
    // Cloud ledger is the Single Source of Truth when not in local customConfig mode;
    // always accept cloud state even if local updatedAt drifted ahead on another device.
    return true;
  }

  async function syncCloudState(forceToast = false) {
    const url = hostCtx?.CFG?.paperTraderCloudUrl;
    if (!url) {
      if (forceToast) hostCtx?.toast?.('目前無設定雲端同步來源');
      return false;
    }
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 7000);
      let resp;
      try {
        resp = await fetch(`${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store', signal: ctrl.signal });
      } finally {
        clearTimeout(tid);
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const cloud = await resp.json();
      if (!cloud || typeof cloud.cash !== 'number' || typeof cloud.positions !== 'object') throw new Error('無效雲端帳本');
      lastCloudSyncMs = Date.now();
      if (shouldApplyCloudState(ptState, cloud, forceToast)) {
        const prevSig = `${ptState?.updatedAt || ''}|${ptState?.cash}|${Object.keys(ptState?.positions || {}).sort().join(',')}|${(ptState?.trades || []).length}`;
        const nextSig = `${cloud.updatedAt || ''}|${cloud.cash}|${Object.keys(cloud.positions || {}).sort().join(',')}|${(cloud.trades || []).length}`;
        ptState = normalizeLoadedState(cloud);
        ptState.customConfig = false;
        replayView = null;
        saveState();
        renderPanel();
        if (forceToast) hostCtx?.toast?.(prevSig === nextSig ? `目前已是雲端「${TRADER_NAME}」最新戰績` : `已同步雲端「${TRADER_NAME}」最新戰績`);
        return true;
      }
      if (forceToast) hostCtx?.toast?.('目前已是雲端最新戰績');
      return false;
    } catch (e) {
      if (forceToast) hostCtx?.toast?.('雲端同步失敗：' + e.message);
      return false;
    }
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

  function getFlashSentiment() {
    const items = hostCtx?.state?.flash?.items || [];
    let bull = 0, bear = 0;
    for (const it of items.slice(0, 15)) {
      if (it?.sent === 'bull') bull++;
      else if (it?.sent === 'bear') bear++;
    }
    return { flashBull: bull, flashBear: bear };
  }

  function buildMarketContext() {
    const { state, SNAP, sessionInfo, FC } = hostCtx;
    const ses = sessionInfo();
    const usSes = isUsMarketOpen(Date.now());
    const fxRate = getLiveFx();
    const priceMap = { ...extraQuotes };
    const candidates = [];
    const seen = new Set();

    // 0. TAIFEX TMF Micro-TAIEX Futures (Day & Night) mapped from live TX card
    const txCard = state.cards?.TX;
    if (txCard) {
      const isNight = Boolean(ses.night && !ses.futDay);
      const futPx = Number(isNight ? (txCard.futQuote?.close ?? txCard.price) : txCard.price);
      const futChg = Number(isNight ? (txCard.futQuote?.change ?? txCard.changePct ?? 0) : (txCard.changePct ?? 0));
      const futHigh = Number(isNight ? (txCard.futQuote?.high ?? futPx) : (txCard.high ?? futPx));
      const futLow = Number(isNight ? (txCard.futQuote?.low ?? futPx) : (txCard.low ?? futPx));
      if (futPx > 1000) {
        priceMap.TMF = futPx;
        candidates.push({
          code: 'TMF', name: TMF_SPEC.name, market: 'TW_FUT', kind: 'futures',
          price: futPx, changePct: futChg, high: futHigh, low: futLow, isNight,
        });
      }
    }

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
      const bars = c.bars || [];
      let atr = null;
      if (bars.length >= 15) {
        const win = bars.slice(-14);
        atr = win.reduce((s, b, i) => {
          const prevC = i > 0 ? win[i - 1][4] : b[1];
          return s + Math.max(b[2] - b[3], Math.abs(b[2] - prevC), Math.abs(b[3] - prevC));
        }, 0) / win.length;
      }
      candidates.push({
        code: w.code, name: w.name, market: 'TW', kind: w.kind, price: c.price,
        changePct: c.changePct ?? 0, open: c.open ?? null, high: c.high ?? null, low: c.low ?? null,
        atr, judgeScore: c.judge?.score ?? null,
        arrangement: c.ind?.arrangement || '', bias20: c.ind?.bias20 ?? null, streak, amt1Yi: 0,
      });
    }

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

    for (const u of US_UNIVERSE) {
      const q = usQuotes[u.code];
      if (!q || !(q.close > 0)) continue;
      seen.add(u.code);
      priceMap[u.code] = q.close;
      candidates.push({
        code: u.code, name: u.name, tvSymbol: u.tv, market: 'US', kind: u.kind, price: q.close,
        changePct: Number(q.change ?? 0), open: q.open ?? null, high: q.high ?? null, low: q.low ?? null,
        atr: q.ATR ?? null, vwap: q.VWAP ?? null, rvol: q.relative_volume_10d_calc ?? null,
        rsi: q.RSI ?? null, sma20: q.SMA20 ?? null, macd: q['MACD.macd'] ?? null, macdSig: q['MACD.signal'] ?? null,
      });
    }
    for (const dc of [...dynamicTwCands, ...dynamicUsCands]) {
      if (!dc || !(dc.price > 0)) continue;
      if (priceMap[dc.code] == null) priceMap[dc.code] = dc.price;
      if (!seen.has(dc.code)) {
        seen.add(dc.code);
        candidates.push(dc);
      }
    }

    const dp = state.scenario?.pred?.directionProbs || [0.3, 0.35, 0.35];
    const qqqChg = usQuotes.QQQ?.change ?? state.risk?.ixic?.change ?? 0;
    const soxChg = state.risk?.sox?.change ?? 0;
    const vix = Number(state.risk?.vix?.price ?? 18);
    const flashSent = getFlashSentiment();
    return {
      nowMs: Date.now(),
      nowIso: new Date().toISOString(),
      dateStr: ses.today || FC.tpDateStr(),
      twOpen: Boolean(ses.twOpen),
      futDayOpen: Boolean(ses.futDay),
      futNightOpen: Boolean(ses.night),
      usOpen: Boolean(usSes.open),
      usDate: usSes.date,
      mins: ses.mins ?? 0,
      usMins: usSes.mins ?? 0,
      fxRate,
      candidates,
      priceMap,
      macro: { pDown: dp[0], pFlat: dp[1], pUp: dp[2], qqqChg, soxChg, vix, ...flashSent },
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
    const prof = getRiskProfile(active);
    const ctx = buildMarketContext();
    const stats = computePortfolioStats(active, replayView ? {} : ctx.priceMap, ctx.fxRate);
    const daysUsed = (active.tradingDaysUsed || []).length;
    const daysLeft = Math.max(0, (active.challengeDays || CHALLENGE_DAYS) - daysUsed);
    const isBgSynced = active.source === 'python_daemon';
    const liveSessLabel = [
      ctx.twOpen ? '台股盤中' : '',
      ctx.futDayOpen ? '微台日盤' : (ctx.futNightOpen ? '微台夜盤' : ''),
      ctx.usOpen ? '美股盤中' : '',
    ].filter(Boolean).join('＋');
    const modeLabel = stats.riskMode === 'circuit_breaker' ? '🔴 回撤熔斷' : (stats.riskMode === 'defensive' ? '🟡 防禦減倉' : '🟢 正常風控');
    const statusBadge = replayView
      ? '<span class="pill" style="background:rgba(245,158,11,.2);color:var(--status-warn)">⏩ 5 日真實歷史快轉檢視中</span>'
      : active.status === 'completed'
        ? '<span class="pill" style="background:rgba(56,189,248,.2);color:var(--accent)">✓ 5 日挑戰已結算</span>'
        : active.status === 'paused'
          ? '<span class="pill dim">⏸ 已暫停自動交易</span>'
          : (liveSessLabel
              ? `<span class="pill" style="background:rgba(34,197,94,.18);color:var(--status-ok)">● ${liveSessLabel}自動交易中（第 ${Math.max(1, daysUsed)}/${active.challengeDays} 日）</span>`
              : `<span class="pill" style="background:rgba(56,189,248,.16);color:var(--accent)">● 休市待機（微台夜盤 15:00 開盤）</span>`);

    const isPublic = hostCtx?.CFG?.mode === 'public';
    const isCloudSynced = active.source === 'github_actions' || active.source === 'python_daemon';
    const initAmt = Number(active.initialCash || INITIAL_CASH);
    const tgtAmt = Number(active.targetEquity || initAmt * 2);
    const tgtGainPct = initAmt > 0 ? ((tgtAmt / initAmt) - 1) * 100 : 100;
    const headTitle = document.querySelector('#sec-paper-trader .auxhead h2');
    if (headTitle) headTitle.textContent = `${TRADER_NAME}（台美股＋微台日夜盤期貨 ${fmtShortAmt(initAmt)} → ${fmtShortAmt(tgtAmt)} 挑戰）`;

    const modeBadgeText = active.customConfig
      ? '自訂本金目標・本機模擬'
      : (isPublic ? '公開模擬・雲端 24H 自動交易' : '私人版・100% 虛擬模擬');

    body.innerHTML = `
      <div class="pt-head">
        <div class="pt-title-wrap">
          <div class="pt-avatar">巴</div>
          <div>
            <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px">
              <h3 style="margin:0;font-size:17px">${esc(active.traderName || TRADER_NAME)}・Pro v4（${esc(prof.label)}）</h3>
              <span class="pill" style="background:rgba(245,179,1,.18);color:var(--status-warn)">${modeBadgeText}</span>
              ${isCloudSynced && !active.customConfig ? '<span class="pill">☁ 雲端排程同步</span>' : ''}
            </div>
            <div class="tiny dim" style="margin-top:2px">全台股動態雷達(09:00–13:30)＋微台日夜盤期貨(08:45–13:45 / 15:00–05:00，保證金 35,050)＋全美股動態雷達(22:30–05:00)｜單筆風險 ${prof.riskPerTradePct}%｜${prof.allowPyramid ? '含+1R盈利加碼' : '無加碼'}</div>
          </div>
        </div>
        ${statusBadge}
      </div>

      <div class="pt-kpis">
        <div class="pt-kpi"><div class="tiny dim">目前總淨值（折合台幣）</div><div class="val num ${dirClass(stats.totalPnl)}">NT$ ${fmt(stats.equity, 0)}</div><div class="tiny num ${dirClass(stats.totalPnl)}">${signed(stats.totalPnl, 0)}（${signed(stats.totalPnlPct, 2)}%）</div></div>
        <div class="pt-kpi"><div class="tiny dim">目標進度（${esc(fmtShortAmt(initAmt))}→${esc(fmtShortAmt(tgtAmt))}）</div><div class="val num">${fmt(stats.progressPct, 1)}%</div><div class="tiny dim">距目標還差 ${fmt(Math.max(0, tgtAmt - stats.equity), 0)}</div></div>
        <div class="pt-kpi"><div class="tiny dim">組合熱度 / 淨有效槓桿</div><div class="val num" style="color:${stats.portfolioHeatPct > prof.maxPortfolioHeatPct * 0.85 ? 'var(--status-warn)' : 'var(--accent)'}">${fmt(stats.portfolioHeatPct, 1)}% / ${signed(stats.netLeverage, 2)}x</div><div class="tiny dim">${modeLabel}｜回撤 ${fmt(stats.drawdownPct, 1)}%${stats.marginRatioPct != null ? `｜維持率 ${fmt(stats.marginRatioPct, 0)}%` : ''}</div></div>
        <div class="pt-kpi"><div class="tiny dim">虛擬可用現金</div><div class="val num">NT$ ${fmt(stats.cash, 0)}</div><div class="tiny dim">持股/保證金水位 ${fmt(stats.investedPct, 1)}%（${stats.positionsList.length} 檔）</div></div>
        <div class="pt-kpi"><div class="tiny dim">已實現損益 / 稅費</div><div class="val num ${dirClass(stats.realizedPnl)}">${signed(stats.realizedPnl, 0)}</div><div class="tiny dim">${stats.winRate != null ? `勝率 ${fmt(stats.winRate, 0)}%` : '尚無平倉'}｜稅費 ${fmt((active.totalFees || 0) + (active.totalTax || 0), 0)}</div></div>
      </div>

      <div class="pt-prog">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:12px">
          <span class="dim">本金 NT$ ${fmt(initAmt, 0)}</span>
          <b>目前 NT$ ${fmt(stats.equity, 0)}（剩餘 ${daysLeft} 個交易日｜快訊 利多${ctx.macro.flashBull}/利空${ctx.macro.flashBear}）</b>
          <span class="dim">目標 NT$ ${fmt(tgtAmt, 0)}（+${fmt(tgtGainPct, 0)}%）</span>
        </div>
        <div class="pt-prog-bar"><div class="pt-prog-fill" style="width:${fmt(stats.progressPct, 1)}%"></div></div>
      </div>

      <div class="toolbar">
        ${replayView
          ? '<button class="btn primary" data-pt="exit-replay">← 返回即時實戰帳本</button>'
          : `<button class="btn primary" data-pt="toggle">${active.status === 'running' ? '⏸ 暫停自動交易' : '▶ 啟動自動交易'}</button>
             <button class="btn" data-pt="mode" style="border-color:var(--accent);color:var(--accent)">⚙ 模式：${esc(prof.label)}（點擊切換）</button>
             <button class="btn" data-pt="scan">⚡ 立即掃描台美期</button>
             ${hostCtx?.CFG?.paperTraderCloudUrl ? '<button class="btn" data-pt="sync-cloud" style="border-color:var(--status-ok);color:var(--status-ok)">☁ 同步雲端最新戰績</button>' : ''}
             <button class="btn" data-pt="replay" style="border-color:var(--status-warn);color:var(--status-warn)">⏩ 5 日歷史快轉</button>
             <button class="btn" data-pt="export">匯出 JSON</button>
             <button class="btn" data-pt="import">匯入帳本</button>
             <button class="btn" data-pt="reset">↺ 重置（${esc(fmtShortAmt(initAmt))}）</button>
             <input id="pt-file" type="file" accept="application/json" hidden>`}
      </div>

      ${replayView ? '' : `<div class="pt-cfg-bar">
        <label>初始本金 NT$ <input id="pt-init-cash" type="number" min="${MIN_INITIAL_CASH}" max="${MAX_INITIAL_CASH}" step="10000" value="${initAmt}"></label>
        <label>目標金額 NT$ <input id="pt-target-equity" type="number" min="${MIN_INITIAL_CASH + 1000}" max="${MAX_TARGET_EQUITY}" step="10000" value="${tgtAmt}"></label>
        <button class="btn" data-pt="apply-config" style="border-color:var(--accent);color:var(--accent)">套用本金／目標並重置</button>
        <span class="tiny dim">（可自訂 1 萬～1 億本金與任意目標；套用後存在本機瀏覽器）</span>
      </div>`}

      <div class="pt-grid2">
        <div class="pt-box">
          <h4 style="margin:0 0 8px;font-size:13px">目前虛擬庫存（台股＋美股＋微台指日夜盤期貨）</h4>
          <div class="tscroll"><table class="tbl"><thead><tr><th>市場/標的</th><th>口/股數</th><th>均價</th><th>現價</th><th>台幣損益 / R</th><th>ATR風控線</th>${replayView ? '' : '<th>操作</th>'}</tr></thead>
          <tbody>${stats.positionsList.map(p => {
            const isFut = p.market === 'TW_FUT';
            const badge = isFut ? (p.direction === 'SHORT' ? '期貨空' : '期貨多') : (p.market === 'US' ? '美股' : '台股');
            const unit = isFut ? `${fmt(p.shares, 0)} 口` : (p.market === 'US' ? fmt(p.shares, 2) : fmt(p.shares, 0));
            return `<tr>
              <td><span class="pill" style="padding:1px 6px;font-size:10px;margin-right:4px">${badge}</span><b>${esc(p.code)}</b> ${esc(p.name)}</td>
              <td class="num">${unit}</td>
              <td class="num">${p.market === 'US' ? '$' : ''}${fmt(p.avgCost, isFut ? 0 : 2)}</td>
              <td class="num">${p.market === 'US' ? '$' : ''}${fmt(p.livePx, isFut ? 0 : 2)}</td>
              <td class="num ${dirClass(p.pnl)}">${signed(p.pnl, 0)} (${signed(p.currentR, 1)}R)</td>
              <td class="tiny dim num">${p.trailStopPx ? `保本 ${p.market === 'US' ? '$' : ''}${fmt(p.trailStopPx, isFut ? 0 : 2)}` : `停損 ${p.market === 'US' ? '$' : ''}${fmt(p.stopPx, isFut ? 0 : 2)}`}</td>
              ${replayView ? '' : `<td><button class="btn" style="min-height:28px;padding:0 10px;font-size:12px" data-pt="close-pos" data-code="${esc(p.code)}">平倉</button></td>`}
            </tr>`;
          }).join('') || `<tr><td colspan="${replayView ? 6 : 7}" class="dim">目前空手（100% 虛擬現金待機）</td></tr>`}</tbody></table></div>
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
            <span class="${t.side === 'BUY' || t.side === 'SHORT' ? 'pt-b' : 'pt-s'}">${esc(t.tag || (t.side === 'BUY' ? '買進' : '賣出'))}</span>
            <span class="pill" style="padding:1px 6px;font-size:10px;margin-right:4px">${t.market === 'TW_FUT' ? '期貨' : (t.market === 'US' ? '美股' : '台股')}</span>
            <b>${esc(t.code)} ${esc(t.name)}</b> ${t.market === 'TW_FUT' ? `${fmt(t.shares, 0)} 口` : `${t.market === 'US' ? fmt(t.shares, 2) : fmt(t.shares, 0)} 股`} @ ${t.market === 'US' ? '$' : ''}${fmt(t.price, t.market === 'TW_FUT' ? 0 : 2)}（${t.market === 'TW_FUT' ? '保證金' : '折合'} NT$ ${fmt(t.gross, 0)}・稅費 ${fmt((t.fee || 0) + (t.tax || 0), 0)} 元）
            <div class="tiny dim" style="margin-top:2px">理由：${esc(t.reason || '')}</div>
          </div>
          <div style="text-align:right;white-space:nowrap">
            ${t.realizedPnl != null ? `<div class="num ${dirClass(t.realizedPnl)}" style="font-weight:700">${signed(t.realizedPnl, 0)} 元 (${signed(t.realizedPnlPct, 1)}%)</div>` : ''}
            <div class="tiny dim">${esc(fmtTradeTs(t.ts))}</div>
          </div>
        </div>`).join('') || '<div class="small dim">尚無模擬成交紀錄。台股 09:00–13:30、微台指日盤 08:45–13:45／夜盤 15:00–05:00 與美股 22:30–05:00 會自動下單。</div>'}
      </div>
      <p class="tiny dim" style="margin:8px 0 0;line-height:1.5">⚠ 本區塊僅為 100% 虛擬模擬券商實驗（不連接任何真實下單帳戶，亦不含任何個人真實持股），微台指（TMF）依 2026 期交所原始保證金 NT$ 35,050 / 維持保證金 NT$ 26,900 實算並含斷頭強平規則；預設帳本由 Cloudflare Cron 每 10 分鐘自動喚醒雲端執行（全台股＋全美股動態掃描＋微台日夜盤），無需開著網頁。</p>
    `;
  }

  async function runScan(forceToast = false) {
    if (!hostCtx || scanBusy) return;
    scanBusy = true;
    try {
      const usSes = isUsMarketOpen(Date.now());
      const hasUsPos = Object.values(ptState.positions || {}).some(p => isUsMarket(p.code, p.market, p.kind));
      if (usSes.open || hasUsPos || forceToast) {
        try {
          const syms = US_UNIVERSE.map(u => u.tv);
          const qMap = await fetchProTvScan(syms, 9000);
          for (const u of US_UNIVERSE) {
            if (qMap[u.tv]?.close > 0) usQuotes[u.code] = qMap[u.tv];
          }
          dynamicUsCands = await fetchDynamicMarketScan('america', 35, 9000);
        } catch (e) {}
      }

      const preSes = hostCtx.sessionInfo();
      if (preSes.twOpen || forceToast) {
        try {
          dynamicTwCands = await fetchDynamicMarketScan('taiwan', 35, 9000);
        } catch (e) {}
      }

      const ctx = buildMarketContext();
      if (ctx.twOpen) {
        const extraPicks = ctx.candidates
          .filter(c => c.market === 'TW' && !hostCtx.state.cards[c.code] && c.amt1Yi >= 1.0)
          .sort((a, b) => b.amt1Yi - a.amt1Yi)
          .slice(0, 12);
        if (extraPicks.length) {
          try {
            const qMap = await fetchProTvScan(extraPicks.map(x => `TWSE:${x.code}`), 8000);
            for (const p of extraPicks) {
              const q = qMap[`TWSE:${p.code}`];
              if (q && q.close > 0) {
                extraQuotes[p.code] = q.close;
                p.price = q.close;
                p.changePct = q.change ?? p.changePct;
                p.open = q.open ?? p.open;
                p.high = q.high ?? p.high;
                p.low = q.low ?? p.low;
                p.atr = q.ATR ?? p.atr;
                p.vwap = q.VWAP ?? p.vwap;
                p.rvol = q.relative_volume_10d_calc ?? p.rvol;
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
        <h2>${TRADER_NAME}（台美股＋微台日夜盤期貨 5萬 → 10萬 挑戰）</h2><span class="aux-arrow">▲</span>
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
      } else if (act === 'mode') {
        ptState.riskProfile = ptState.riskProfile === 'aggressive' ? 'conservative' : 'aggressive';
        ptState.updatedAt = new Date().toISOString();
        saveState();
        renderPanel();
        hostCtx.toast(`已切換至：${getRiskProfile(ptState).label}`);
      } else if (act === 'scan') {
        if (isCloudManaged()) {
          syncCloudState(true);
        } else {
          runScan(true);
        }
      } else if (act === 'sync-cloud') {
        syncCloudState(true);
      } else if (act === 'apply-config') {
        const rawInit = Number(document.getElementById('pt-init-cash')?.value);
        const rawTgt = Number(document.getElementById('pt-target-equity')?.value);
        if (!Number.isFinite(rawInit) || rawInit < MIN_INITIAL_CASH || rawInit > MAX_INITIAL_CASH) {
          hostCtx.toast(`初始本金需介於 NT$ ${MIN_INITIAL_CASH.toLocaleString()} ～ ${MAX_INITIAL_CASH.toLocaleString()}`);
          return;
        }
        const initCash = normalizeInitialCash(rawInit);
        if (!Number.isFinite(rawTgt) || rawTgt <= initCash || rawTgt > MAX_TARGET_EQUITY) {
          hostCtx.toast(`目標金額必須大於初始本金 NT$ ${initCash.toLocaleString()}`);
          return;
        }
        const tgtEq = normalizeTargetEquity(rawTgt, initCash);
        if (confirm(`確定將「${TRADER_NAME}」重設為本金 NT$ ${initCash.toLocaleString()}、目標 NT$ ${tgtEq.toLocaleString()} 重新開始 5 日挑戰？`)) {
          ptState = createInitialState(hostCtx.FC.tpDateStr(), ptState?.riskProfile || 'aggressive', initCash, tgtEq);
          ptState.customConfig = true;
          replayView = null;
          saveState();
          renderPanel();
          hostCtx.toast(`已套用本金 NT$ ${initCash.toLocaleString()} → 目標 NT$ ${tgtEq.toLocaleString()}`);
        }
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
        const curInit = normalizeInitialCash(ptState?.initialCash);
        const curTgt = normalizeTargetEquity(ptState?.targetEquity, curInit);
        if (confirm(`確定將「${TRADER_NAME}」重置為本金 NT$ ${curInit.toLocaleString()}（目標 NT$ ${curTgt.toLocaleString()}）重新開始 5 日挑戰？`)) {
          const wasCustom = Boolean(ptState?.customConfig);
          ptState = createInitialState(hostCtx.FC.tpDateStr(), ptState?.riskProfile || 'aggressive', curInit, curTgt);
          ptState.customConfig = wasCustom;
          replayView = null;
          saveState();
          renderPanel();
          hostCtx.toast(`已重置為 NT$ ${curInit.toLocaleString()} 重新開始 5 日挑戰`);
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
        if (!parsed.riskProfile) parsed.riskProfile = 'aggressive';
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
    if (ctx?.CFG?.paperTraderCloudUrl && !ptState.customConfig) {
      syncCloudState(false);
    }
  }

  function onQuotesUpdated() {
    if (!hostCtx?.CFG?.enablePaperTrader || !ptState) return;
    if (!replayView) {
      if (isCloudManaged()) {
        // Cloud-managed mode (Single Source of Truth): never run divergent local trades in browser;
        // refresh live mark-to-market PnL on every tick and pull latest cloud ledger every 60s.
        if (Date.now() - lastCloudSyncMs > 60000) {
          syncCloudState(false);
        }
        renderPanel();
        return;
      }
      if (ptState.status === 'running') runScan(false);
      else renderPanel();
    }
  }

  return {
    TRADER_NAME,
    STRATEGY_VERSION,
    INITIAL_CASH,
    TARGET_EQUITY,
    CHALLENGE_DAYS,
    TMF_SPEC,
    RISK_PROFILES,
    US_UNIVERSE,
    getRiskProfile,
    isFuturesCode,
    isUsMarket,
    isUsMarketOpen,
    isEtfCode,
    getLeverage,
    getCorrGroup,
    calcDynamicStopPct,
    calcAtrPositionBudget,
    calcFuturesOpenFill,
    calcFuturesCloseFill,
    canAddPosition,
    calcBuyFill,
    calcSellFill,
    normalizeInitialCash,
    normalizeTargetEquity,
    shouldApplyCloudState,
    fmtTradeTs,
    createInitialState,
    computePortfolioStats,
    scoreFuturesCandidate,
    scoreCandidate,
    executeFuturesOpen,
    executeFuturesClose,
    executeBuy,
    executeSell,
    evaluateStep,
    runFiveDayReplay,
    init,
    onQuotesUpdated,
  };
});
