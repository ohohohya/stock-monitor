/* Private-only Virtual Senior Stock Trader ("平行宇宙的我") — 100% paper trading, zero real brokerage orders. */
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
  const SLIPPAGE = 0.001; // 0.1% realistic odd-lot slippage
  const STOP_LOSS_PCT = -3.5;
  const TRAIL_ACTIVATE_PCT = 5.0;
  const TRAIL_PULLBACK_PCT = 2.5;
  const HALF_TP_PCT = 8.5;
  const MAX_POSITIONS = 3;
  const COOLDOWN_MS = 30 * 60 * 1000;

  function isEtfCode(code, kind) {
    if (kind === 'etf') return true;
    return /^00\d{3,4}[A-Z]?$/i.test(String(code || '').trim());
  }

  function calcBuyFill(price, shares, opts = {}) {
    const p = Number(price);
    const sh = Math.floor(Number(shares));
    if (!(p > 0) || !(sh >= 1)) return null;
    const slip = opts.slippage != null ? Number(opts.slippage) : SLIPPAGE;
    const disc = opts.feeDisc != null ? Number(opts.feeDisc) : FEE_DISC;
    const fillPrice = Math.round(p * (1 + slip) * 100) / 100;
    const gross = Math.round(fillPrice * sh);
    const fee = Math.max(1, Math.floor(gross * FEE_RATE * disc));
    return { fillPrice, shares: sh, gross, fee, totalCost: gross + fee };
  }

  function calcSellFill(price, shares, kind, opts = {}) {
    const p = Number(price);
    const sh = Math.floor(Number(shares));
    if (!(p > 0) || !(sh >= 1)) return null;
    const slip = opts.slippage != null ? Number(opts.slippage) : SLIPPAGE;
    const disc = opts.feeDisc != null ? Number(opts.feeDisc) : FEE_DISC;
    const etf = isEtfCode(opts.code, kind);
    const taxRate = etf ? 0.001 : 0.003;
    const fillPrice = Math.round(p * (1 - slip) * 100) / 100;
    const gross = Math.round(fillPrice * sh);
    const fee = Math.max(1, Math.floor(gross * FEE_RATE * disc));
    const tax = Math.floor(gross * taxRate);
    return { fillPrice, shares: sh, gross, fee, tax, netProceeds: Math.max(0, gross - fee - tax) };
  }

  function createInitialState(startDate = '') {
    const nowIso = new Date().toISOString();
    return {
      version: 1,
      traderName: TRADER_NAME,
      initialCash: INITIAL_CASH,
      targetEquity: TARGET_EQUITY,
      challengeDays: CHALLENGE_DAYS,
      startDate: startDate || nowIso.slice(0, 10),
      tradingDaysUsed: [],
      status: 'running', // running | paused | completed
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
      lastScanAt: null,
      lastScanSummary: '待掃描',
      universeCount: 0,
      updatedAt: nowIso,
      source: 'browser',
    };
  }

  function computePortfolioStats(pt, priceMap = {}) {
    const cash = Number(pt?.cash ?? INITIAL_CASH);
    let marketValue = 0;
    let unrealizedPnl = 0;
    const positionsList = [];
    for (const pos of Object.values(pt?.positions || {})) {
      if (!pos || !(pos.shares > 0)) continue;
      const livePx = Number(priceMap[pos.code] ?? pos.lastPrice ?? pos.avgCost);
      const val = Math.round(livePx * pos.shares);
      const sellEst = calcSellFill(livePx, pos.shares, pos.kind, { code: pos.code, slippage: 0 });
      const netVal = sellEst ? sellEst.netProceeds : val;
      const costBasis = Math.round(pos.avgCost * pos.shares) + (pos.entryFee || 0);
      const pnl = netVal - costBasis;
      const pnlPct = costBasis > 0 ? (pnl / costBasis) * 100 : 0;
      const highPx = Math.max(Number(pos.highPrice || pos.avgCost), livePx);
      const stopPx = Math.round(pos.avgCost * (1 + STOP_LOSS_PCT / 100) * 100) / 100;
      const trailActive = ((highPx / pos.avgCost) - 1) * 100 >= TRAIL_ACTIVATE_PCT;
      const trailStopPx = trailActive ? Math.round(highPx * (1 - TRAIL_PULLBACK_PCT / 100) * 100) / 100 : null;
      marketValue += netVal;
      unrealizedPnl += pnl;
      positionsList.push({
        ...pos,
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
      positionsList,
    };
  }

  function scoreCandidate(cand, macro = {}) {
    // cand: { code, name, kind, price, changePct, judgeScore, arrangement, kdK, kdD, macdHist, bias20, streak, amt1Yi }
    if (!cand || !(cand.price >= 10)) return { score: -99, reasons: [] };
    const chg = Number(cand.changePct ?? 0);
    // Avoid locked limit-up (>= +9.4%) or limit-down (<= -9.4%)
    if (chg >= 9.4 || chg <= -9.4) return { score: -99, reasons: ['漲跌停鎖死略過'] };
    const isInverse = cand.code === '00632R';
    const isLeveraged = cand.code === '00631L' || cand.code === '00685L';
    const pUp = Number(macro.pUp ?? 0.45);
    const pDown = Number(macro.pDown ?? 0.30);

    let score = 0;
    const reasons = [];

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

  function executeBuy(pt, cand, budget, nowIso, dateStr, reason) {
    if (!pt || !cand || !(cand.price > 0) || !(budget > 0)) return null;
    const avail = Math.min(Number(pt.cash || 0), Number(budget));
    const estFillPx = cand.price * (1 + SLIPPAGE);
    let shares = Math.floor((avail - 2) / (estFillPx * (1 + FEE_RATE * FEE_DISC)));
    if (shares < 1) return null;
    let fill = calcBuyFill(cand.price, shares);
    while (fill && fill.totalCost > pt.cash && shares > 1) {
      shares -= 1;
      fill = calcBuyFill(cand.price, shares);
    }
    if (!fill || fill.totalCost > pt.cash) return null;

    pt.cash = Math.round((pt.cash - fill.totalCost) * 100) / 100;
    pt.totalFees = Math.round(((pt.totalFees || 0) + fill.fee) * 100) / 100;

    const prev = pt.positions[cand.code];
    if (prev && prev.shares > 0) {
      const totalShares = prev.shares + fill.shares;
      const newAvg = ((prev.avgCost * prev.shares) + (fill.fillPrice * fill.shares)) / totalShares;
      prev.shares = totalShares;
      prev.avgCost = Math.round(newAvg * 100) / 100;
      prev.highPrice = Math.max(prev.highPrice || newAvg, fill.fillPrice);
      prev.lastPrice = cand.price;
      prev.entryFee = (prev.entryFee || 0) + fill.fee;
    } else {
      pt.positions[cand.code] = {
        code: cand.code,
        name: cand.name || cand.code,
        kind: isEtfCode(cand.code, cand.kind) ? 'etf' : 'stock',
        shares: fill.shares,
        avgCost: fill.fillPrice,
        highPrice: fill.fillPrice,
        lastPrice: cand.price,
        entryFee: fill.fee,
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

  function executeSell(pt, code, price, sharesToSell, nowIso, dateStr, tag, reason, nowMs = Date.now()) {
    const pos = pt?.positions?.[code];
    if (!pos || !(pos.shares > 0) || !(price > 0)) return null;
    const sh = Math.min(pos.shares, Math.max(1, Math.floor(sharesToSell || pos.shares)));
    const fill = calcSellFill(price, sh, pos.kind, { code });
    if (!fill) return null;

    const ratio = sh / pos.shares;
    const allocatedBuyFee = Math.round((pos.entryFee || 0) * ratio);
    const costBasis = Math.round(pos.avgCost * sh) + allocatedBuyFee;
    const realizedPnl = fill.netProceeds - costBasis;
    const realizedPnlPct = costBasis > 0 ? Math.round((realizedPnl / costBasis) * 10000) / 100 : 0;

    pt.cash = Math.round((pt.cash + fill.netProceeds) * 100) / 100;
    pt.totalFees = Math.round(((pt.totalFees || 0) + fill.fee) * 100) / 100;
    pt.totalTax = Math.round(((pt.totalTax || 0) + fill.tax) * 100) / 100;
    pt.realizedPnl = Math.round(((pt.realizedPnl || 0) + realizedPnl) * 100) / 100;
    if (realizedPnl >= 0) pt.wins = (pt.wins || 0) + 1;
    else pt.losses = (pt.losses || 0) + 1;

    if (sh >= pos.shares) {
      delete pt.positions[code];
    } else {
      pos.shares -= sh;
      pos.entryFee = Math.max(0, (pos.entryFee || 0) - allocatedBuyFee);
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
    // ctx: { nowMs, nowIso, dateStr, twOpen, mins, candidates, priceMap, macro }
    const actions = [];
    if (!pt || pt.status !== 'running') return { traded: false, actions, reason: '未啟動' };
    if (!ctx.twOpen) {
      pt.lastScanAt = ctx.nowIso;
      pt.lastScanSummary = '台股休市中（待機監控，不執行下單）';
      return { traded: false, actions, reason: '休市' };
    }

    if (ctx.dateStr && !pt.tradingDaysUsed.includes(ctx.dateStr)) {
      pt.tradingDaysUsed.push(ctx.dateStr);
      pt.tradingDaysUsed.sort();
    }
    const dayNum = pt.tradingDaysUsed.length;
    const isFinalCloseWindow = dayNum >= (pt.challengeDays || CHALLENGE_DAYS) && ctx.mins >= 800; // >= 13:20 on day 5

    // 1. Update high watermarks & check exits (Stop-Loss / Trailing Stop / Take Profit / Final Day Close)
    for (const pos of Object.values(pt.positions)) {
      const px = Number(ctx.priceMap[pos.code]);
      if (!(px > 0)) continue;
      pos.lastPrice = px;
      if (px > (pos.highPrice || pos.avgCost)) pos.highPrice = px;

      const grossRetPct = ((px / pos.avgCost) - 1) * 100;
      const peakRetPct = (((pos.highPrice || px) / pos.avgCost) - 1) * 100;
      const pullbackPct = ((px / (pos.highPrice || px)) - 1) * 100;

      if (isFinalCloseWindow) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, ctx.dateStr, '結算', `第 ${dayNum} 交易日尾盤 13:20 自動結算清倉`, ctx.nowMs);
        if (t) actions.push(t);
        continue;
      }
      if (grossRetPct <= STOP_LOSS_PCT) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, ctx.dateStr, '停損', `觸及 ${STOP_LOSS_PCT}% 硬停損紀律（現價 ${px} vs 均價 ${pos.avgCost}），果斷砍單控險`, ctx.nowMs);
        if (t) actions.push(t);
        continue;
      }
      if (peakRetPct >= TRAIL_ACTIVATE_PCT && pullbackPct <= -TRAIL_PULLBACK_PCT) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, ctx.dateStr, '移動停利', `曾衝高 +${peakRetPct.toFixed(1)}%，自高點回吐 ${Math.abs(pullbackPct).toFixed(1)}% 觸發移動保本獲利了結`, ctx.nowMs);
        if (t) actions.push(t);
        continue;
      }
      if (!pos.halfTpDone && grossRetPct >= HALF_TP_PCT && pos.shares >= 2) {
        const half = Math.floor(pos.shares / 2);
        const t = executeSell(pt, pos.code, px, half, ctx.nowIso, ctx.dateStr, '分批停利', `單筆獲利達 +${grossRetPct.toFixed(1)}%，先獲利了結半數鎖住戰果`, ctx.nowMs);
        if (t) {
          if (pt.positions[pos.code]) pt.positions[pos.code].halfTpDone = true;
          actions.push(t);
        }
        continue;
      }
      // Late-session weak signal exit (13:15-13:28)
      const cand = ctx.candidates.find(c => c.code === pos.code);
      if (ctx.mins >= 795 && cand && cand.judgeScore != null && cand.judgeScore <= -2.5 && grossRetPct < 1.5) {
        const t = executeSell(pt, pos.code, px, pos.shares, ctx.nowIso, ctx.dateStr, '轉弱減碼', `尾盤技術面轉弱（評分 ${cand.judgeScore.toFixed(1)}），先退場避免隔夜風險`, ctx.nowMs);
        if (t) actions.push(t);
      }
    }

    if (isFinalCloseWindow) {
      pt.status = 'completed';
    }

    // 2. Check new entries (only before 13:15 and while running)
    const openCount = Object.keys(pt.positions).length;
    if (pt.status === 'running' && ctx.mins < 795 && openCount < MAX_POSITIONS && pt.cash >= 3000) {
      const scored = ctx.candidates
        .filter(c => !pt.positions[c.code] && !(pt.cooldowns?.[c.code] > ctx.nowMs))
        .map(c => ({ cand: c, ...scoreCandidate(c, ctx.macro) }))
        .filter(x => x.score >= 2.2)
        .sort((a, b) => b.score - a.score);

      const slots = MAX_POSITIONS - openCount;
      const maxPosFrac = (ctx.macro?.pUp >= 0.50) ? 0.45 : 0.35;
      for (const pick of scored.slice(0, slots)) {
        if (pt.cash < 3000) break;
        const statsNow = computePortfolioStats(pt, ctx.priceMap);
        if (statsNow.investedPct >= 88) break;
        const budget = Math.min(pt.cash, Math.round(statsNow.equity * maxPosFrac));
        if (budget < 2500) break;
        const reason = `綜合動能評分 +${pick.score}（${pick.reasons.slice(0, 3).join('、')}）`;
        const t = executeBuy(pt, pick.cand, budget, ctx.nowIso, ctx.dateStr, reason);
        if (t) actions.push(t);
      }
    }

    // 3. Record equity snapshot
    const stats = computePortfolioStats(pt, ctx.priceMap);
    const lastPt = pt.equityCurve[pt.equityCurve.length - 1];
    if (!lastPt || lastPt.date !== ctx.dateStr || Math.abs(lastPt.equity - stats.equity) >= 50 || actions.length > 0) {
      pt.equityCurve.push({ ts: ctx.nowIso, date: ctx.dateStr, equity: stats.equity, cash: stats.cash, marketValue: stats.marketValue });
      if (pt.equityCurve.length > 200) pt.equityCurve.shift();
    }
    pt.universeCount = ctx.candidates.length;
    pt.lastScanAt = ctx.nowIso;
    pt.lastScanSummary = actions.length
      ? `掃描 ${ctx.candidates.length} 檔，執行 ${actions.length} 筆交易`
      : `掃描 ${ctx.candidates.length} 檔，維持現有部位（無新觸發）`;
    pt.updatedAt = ctx.nowIso;
    return { traded: actions.length > 0, actions, stats };
  }

  function runFiveDayReplay(universeBars, opts = {}) {
    // Strict walk-forward 5-trading-day replay using real historical daily OHLC bars (NO lookahead)
    // universeBars: [{ code, name, kind, bars: [[date, o, h, l, c, v], ...] }]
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

      // Build day-open priceMap & prior-day strictly-causal signals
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
          price: todayBar[1], // Enter strictly at today's OPEN using yesterday's close signal
          changePct: prevChg,
          judgeScore: jScore,
          arrangement: (ma5 > ma10 && ma10 >= ma20) ? '多頭排列' : (ma5 < ma10 ? '空頭排列' : '均線糾結'),
          bias20,
          streak: 0,
          amt1Yi: 0,
        });
      }

      // 1. Morning entry at open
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

      // 2. Intraday high/low stop-loss & take-profit check (conservative: stop-loss checked first if low breached)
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

  function buildMarketContext() {
    const { state, SNAP, sessionInfo, FC } = hostCtx;
    const ses = sessionInfo();
    const priceMap = { ...extraQuotes };
    const candidates = [];
    const seen = new Set();

    // 1. All watchlist stocks & ETFs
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
        code: w.code,
        name: w.name,
        kind: w.kind,
        price: c.price,
        changePct: c.changePct ?? 0,
        judgeScore: c.judge?.score ?? null,
        arrangement: c.ind?.arrangement || '',
        bias20: c.ind?.bias20 ?? null,
        streak,
        amt1Yi: 0,
      });
    }

    // 2. Broader Taiwan market constituents from SNAP.sector (any liquid stock beyond 18 watchlist!)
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
          code,
          name: con.name || code,
          kind: isEtfCode(code) ? 'etf' : 'stock',
          price: px,
          changePct: Number(con.chgPct ?? 0),
          judgeScore: con.amt1Yi >= 2 ? 2.5 : (con.amt1Yi >= 0.8 ? 1.5 : 0),
          arrangement: con.amt1Yi >= 1.5 ? '多頭排列' : '均線糾結',
          bias20: null,
          streak: con.amt1Yi > 0 ? 1 : 0,
          amt1Yi: Number(con.amt1Yi || 0),
        });
      }
    }

    const dp = state.scenario?.pred?.directionProbs || [0.3, 0.35, 0.35];
    return {
      nowMs: Date.now(),
      nowIso: new Date().toISOString(),
      dateStr: ses.today || FC.tpDateStr(),
      twOpen: Boolean(ses.twOpen),
      mins: ses.mins ?? 0,
      candidates,
      priceMap,
      macro: { pDown: dp[0], pFlat: dp[1], pUp: dp[2] },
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
    const stats = computePortfolioStats(active, replayView ? {} : ctx.priceMap);
    const daysUsed = (active.tradingDaysUsed || []).length;
    const daysLeft = Math.max(0, (active.challengeDays || CHALLENGE_DAYS) - daysUsed);
    const isBgSynced = active.source === 'python_daemon';
    const statusBadge = replayView
      ? '<span class="pill" style="background:rgba(245,158,11,.2);color:var(--status-warn)">⏩ 5 日真實歷史快轉檢視中</span>'
      : active.status === 'completed'
        ? '<span class="pill" style="background:rgba(56,189,248,.2);color:var(--accent)">✓ 5 日挑戰已結算</span>'
        : active.status === 'paused'
          ? '<span class="pill dim">⏸ 已暫停自動交易</span>'
          : (ctx.twOpen
              ? `<span class="pill" style="background:rgba(34,197,94,.18);color:var(--status-ok)">● 盤中自動交易中（第 ${Math.max(1, daysUsed)}/${active.challengeDays} 日）</span>`
              : `<span class="pill" style="background:rgba(56,189,248,.16);color:var(--accent)">● 休市待機（已用 ${daysUsed}/${active.challengeDays} 交易日）</span>`);

    body.innerHTML = `
      <div class="pt-head">
        <div class="pt-title-wrap">
          <div class="pt-avatar">我</div>
          <div>
            <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px">
              <h3 style="margin:0;font-size:17px">${esc(active.traderName || TRADER_NAME)}・5 日翻倍虛擬挑戰</h3>
              <span class="pill" style="background:rgba(245,179,1,.18);color:var(--status-warn)">私人版專屬・100% 虛擬模擬</span>
              ${isBgSynced ? '<span class="pill">背景 Python 同步</span>' : ''}
            </div>
            <div class="tiny dim" style="margin-top:2px">全市場盤中零股（不限自選 18 檔）× V2 大盤濾網 × −3.5% 硬停損 / +5% 移動停利（實扣國泰 2.8 折手續費、證交稅與 0.1% 滑價）</div>
          </div>
        </div>
        ${statusBadge}
      </div>

      <div class="pt-kpis">
        <div class="pt-kpi"><div class="tiny dim">目前總淨值</div><div class="val num ${dirClass(stats.totalPnl)}">NT$ ${fmt(stats.equity, 0)}</div><div class="tiny num ${dirClass(stats.totalPnl)}">${signed(stats.totalPnl, 0)}（${signed(stats.totalPnlPct, 2)}%）</div></div>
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
             <button class="btn" data-pt="scan">⚡ 立即掃描全市場</button>
             <button class="btn" data-pt="replay" style="border-color:var(--status-warn);color:var(--status-warn)">⏩ 最近 5 個交易日真實歷史快轉試跑</button>
             <button class="btn" data-pt="export">匯出紀錄 JSON</button>
             <button class="btn" data-pt="import">匯入背景 JSON</button>
             <button class="btn" data-pt="reset">↺ 重置 5 萬</button>
             <input id="pt-file" type="file" accept="application/json" hidden>`}
      </div>

      <div class="pt-grid2">
        <div class="pt-box">
          <h4 style="margin:0 0 8px;font-size:13px">目前虛擬庫存（零股即時估價）</h4>
          <div class="tscroll"><table class="tbl"><thead><tr><th>標的</th><th>股數</th><th>均價</th><th>現價</th><th>未實現損益</th><th>風控線</th>${replayView ? '' : '<th>操作</th>'}</tr></thead>
          <tbody>${stats.positionsList.map(p => `<tr>
            <td><b>${esc(p.code)}</b> ${esc(p.name)}</td>
            <td class="num">${fmt(p.shares, 0)}</td>
            <td class="num">${fmt(p.avgCost, 2)}</td>
            <td class="num">${fmt(p.livePx, 2)}</td>
            <td class="num ${dirClass(p.pnl)}">${signed(p.pnl, 0)} (${signed(p.pnlPct, 1)}%)</td>
            <td class="tiny dim num">${p.trailStopPx ? `停利 ${fmt(p.trailStopPx, 2)}` : `停損 ${fmt(p.stopPx, 2)}`}</td>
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
            <b>${esc(t.code)} ${esc(t.name)}</b> ${fmt(t.shares, 0)} 股 @ ${fmt(t.price, 2)}（稅費 ${fmt((t.fee || 0) + (t.tax || 0), 0)} 元）
            <div class="tiny dim" style="margin-top:2px">理由：${esc(t.reason || '')}</div>
          </div>
          <div style="text-align:right;white-space:nowrap">
            ${t.realizedPnl != null ? `<div class="num ${dirClass(t.realizedPnl)}" style="font-weight:700">${signed(t.realizedPnl, 0)} 元 (${signed(t.realizedPnlPct, 1)}%)</div>` : ''}
            <div class="tiny dim">${esc(String(t.ts || '').slice(5, 16).replace('T', ' '))}</div>
          </div>
        </div>`).join('') || '<div class="small dim">尚無模擬成交紀錄。盤中 09:00–13:30 會依即時報價自動下單，或點上方「⏩ 最近 5 個交易日真實歷史快轉試跑」立即看實測結果。</div>'}
      </div>
      <p class="tiny dim" style="margin:8px 0 0;line-height:1.5">⚠ 本區塊僅為本機虛擬模擬券商實驗（不連接任何真實下單帳戶），背景自動執行請開啟 <code>G:\\ai\\TEST\\平行宇宙的我（背景自動交易）.lnk</code>；5 日翻倍（+100%）屬高難度極限測試，盈虧皆依真實行情與稅費如實呈現，非投資建議。</p>
    `;
  }

  async function runScan(forceToast = false) {
    if (!hostCtx || scanBusy) return;
    scanBusy = true;
    try {
      const ctx = buildMarketContext();
      // Optionally pull live TV quotes for top institutional sector picks outside watchlist
      const extraPicks = ctx.candidates
        .filter(c => !hostCtx.state.cards[c.code] && c.amt1Yi >= 1.0)
        .sort((a, b) => b.amt1Yi - a.amt1Yi)
        .slice(0, 12);
      if (extraPicks.length && typeof hostCtx.fetchTvScan === 'function') {
        try {
          const syms = extraPicks.map(x => `TWSE:${x.code}`);
          const qMap = await hostCtx.fetchTvScan(syms, 8000);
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
      const res = evaluateStep(ptState, ctx);
      saveState();
      renderPanel();
      if (forceToast) {
        hostCtx.toast(res.traded ? `平行宇宙的我：完成 ${res.actions.length} 筆模擬交易` : (ptState.lastScanSummary || '掃描完成'));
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
        <h2>${TRADER_NAME}（虛擬 5 萬 → 10 萬自動交易實驗）</h2><span class="aux-arrow">▲</span>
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
          executeSell(ptState, code, px, ptState.positions[code].shares, ctx.nowIso, ctx.dateStr, '手動平倉', '使用者手動觸發模擬平倉', ctx.nowMs);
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
