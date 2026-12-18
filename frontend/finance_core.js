/**
 * Taiwan Stock Dashboard — Pure Financial Core (P0 Scope)
 * Shared by browser frontend (window.FinanceCore) and Node.js unit tests (module.exports).
 * Scope: Official TW trading calendar, quote freshness & anti-regression, strict indicators & MA60 fix.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.FinanceCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TP_FMT = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });

  function tpParts(ms = Date.now()) {
    const p = Object.fromEntries(TP_FMT.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return {
      year: Number(p.year),
      month: Number(p.month),
      day: Number(p.day),
      hour: Number(p.hour) % 24,
      minute: Number(p.minute),
      second: Number(p.second),
      weekday: p.weekday,
    };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function fmtYmdUtc(dt) {
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  function addDaysYmd(ymd, deltaDays) {
    const [y, m, d] = String(ymd).split('-').map(Number);
    return fmtYmdUtc(new Date(Date.UTC(y, m - 1, d + deltaDays)));
  }

  function dowOfYmd(ymd) {
    const [y, m, d] = String(ymd).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  }

  function tpDateStr(ms = Date.now()) {
    const tMs = ms instanceof Date ? ms.getTime() : Number(ms);
    const p = tpParts(tMs);
    return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
  }

  function calendarCoversYear(year, cal) {
    if (!cal || typeof cal !== 'object') return false;
    const years = Array.isArray(cal.coveredYears) ? cal.coveredYears.map(Number) : [];
    return years.includes(Number(year));
  }

  function isTradingDay(ymd, cal) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
    const year = Number(ymd.slice(0, 4));
    if (!calendarCoversYear(year, cal)) return null;
    const adHoc = cal.adHocClosures || {};
    if (Object.prototype.hasOwnProperty.call(adHoc, ymd)) return false;
    const special = cal.specialTradingDays || {};
    if (Object.prototype.hasOwnProperty.call(special, ymd)) return true;
    const holidays = cal.holidays || {};
    if (Object.prototype.hasOwnProperty.call(holidays, ymd)) return false;
    const dow = dowOfYmd(ymd);
    return dow >= 1 && dow <= 5;
  }

  function getClosureReason(ymd, cal) {
    if (!cal) return null;
    if (cal.adHocClosures && cal.adHocClosures[ymd]) return cal.adHocClosures[ymd];
    if (cal.holidays && cal.holidays[ymd]) return cal.holidays[ymd];
    return null;
  }

  function nextTradingDay(ymd, cal, includeSelf = false) {
    let cur = includeSelf ? ymd : addDaysYmd(ymd, 1);
    for (let i = 0; i < 45; i++) {
      const st = isTradingDay(cur, cal);
      if (st === true) return cur;
      if (st === null) {
        const dow = dowOfYmd(cur);
        if (dow >= 1 && dow <= 5) return cur;
      }
      cur = addDaysYmd(cur, 1);
    }
    return cur;
  }

  function prevTradingDay(ymd, cal, includeSelf = false) {
    let cur = includeSelf ? ymd : addDaysYmd(ymd, -1);
    for (let i = 0; i < 45; i++) {
      const st = isTradingDay(cur, cal);
      if (st === true) return cur;
      if (st === null) {
        const dow = dowOfYmd(cur);
        if (dow >= 1 && dow <= 5) return cur;
      }
      cur = addDaysYmd(cur, -1);
    }
    return cur;
  }

  function sessionInfo(ms = Date.now(), cal = null) {
    const tMs = ms instanceof Date ? ms.getTime() : Number(ms);
    const p = tpParts(tMs);
    const today = `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
    const mins = p.hour * 60 + p.minute;
    const dow = dowOfYmd(today);
    const weekday = dow >= 1 && dow <= 5;
    const tp = new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);

    const todayStatus = isTradingDay(today, cal);
    const yest = addDaysYmd(today, -1);
    const yestStatus = isTradingDay(yest, cal);

    if (todayStatus === null || (mins < 300 && yestStatus === null)) {
      return {
        tp,
        dow,
        mins,
        weekday,
        today,
        calendarStatus: 'unconfirmed',
        calendarReason: '缺少官方休市日曆資料',
        isTradingDay: null,
        twOpen: false,
        futDay: false,
        night: false,
        stockNight: false,
        spotTradingDate: null,
        futDayTradingDate: null,
        nightTradingDate: null,
        label: '交易日狀態待確認',
      };
    }

    const isTodayTrade = todayStatus === true;
    const isYestTrade = yestStatus === true;
    const twOpen = isTodayTrade && mins >= 540 && mins <= 810;
    const futDay = isTodayTrade && mins >= 525 && mins <= 825;
    const night = (isTodayTrade && mins >= 900) || (isYestTrade && mins < 300);
    const stockNight = (isTodayTrade && mins >= 1045) || (isYestTrade && mins < 300);

    const prevTrade = prevTradingDay(today, cal, isTodayTrade);
    const spotTradingDate = isTodayTrade ? (mins >= 540 ? today : prevTrade) : prevTrade;
    const futDayTradingDate = isTodayTrade ? (mins >= 525 ? today : prevTrade) : prevTrade;
    const nightAnchorDay = isTodayTrade && mins >= 900 ? today : (isYestTrade && mins < 300 ? yest : null);
    const nightTradingDate = nightAnchorDay ? nextTradingDay(nightAnchorDay, cal, false) : null;

    let label = '已收盤';
    let closureReason = null;
    if (twOpen) {
      label = '台股盤中';
    } else if (futDay) {
      label = '台指期日盤';
    } else if (night) {
      label = '期貨夜盤';
    } else if (!isTodayTrade) {
      closureReason = getClosureReason(today, cal);
      label = closureReason ? `休市（${closureReason}）` : (dow === 0 || dow === 6 ? '週末休市' : '市場休市');
    } else if (mins < 525) {
      label = '開盤前';
    }

    return {
      tp,
      dow,
      mins,
      weekday,
      today,
      calendarStatus: 'confirmed',
      calendarReason: closureReason,
      isTradingDay: isTodayTrade,
      twOpen,
      futDay,
      night,
      stockNight,
      spotTradingDate,
      futDayTradingDate,
      nightTradingDate,
      label,
    };
  }

  function thirdWednesdayYmd(year, month) {
    let d = new Date(Date.UTC(year, month - 1, 1));
    let cnt = 0;
    while (true) {
      if (d.getUTCDay() === 3 && ++cnt === 3) {
        return fmtYmdUtc(d);
      }
      d = new Date(d.getTime() + 864e5);
    }
  }

  function contractExpiryYmd(year, month, cal = null) {
    const raw = thirdWednesdayYmd(year, month);
    return nextTradingDay(raw, cal, true);
  }

  function nearContract(ms = Date.now(), cal = null) {
    const tMs = ms instanceof Date ? ms.getTime() : Number(ms);
    const p = tpParts(tMs);
    const today = `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
    let y = p.year;
    let m = p.month;
    let expYmd = contractExpiryYmd(y, m, cal);
    const [ey, em, ed] = expYmd.split('-').map(Number);
    const curMinStamp = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    const expCutoff = Date.UTC(ey, em - 1, ed, 13, 30);
    if (curMinStamp > expCutoff) {
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
      expYmd = contractExpiryYmd(y, m, cal);
    }
    const calendarConfirmed = calendarCoversYear(y, cal) && calendarCoversYear(Number(expYmd.slice(0, 4)), cal);
    return {
      y,
      m,
      ym: `${y}${pad2(m)}`,
      expiry: expYmd,
      lastTradingDate: expYmd,
      today,
      taifexCode: 'ABCDEFGHIJKL'[m - 1],
      tvMonth: ['F', 'G', 'H', 'J', 'K', 'M', 'N', 'Q', 'U', 'V', 'X', 'Z'][m - 1],
      calendarConfirmed,
      expiryStatus: calendarConfirmed ? 'confirmed' : 'unconfirmed',
      expiryNote: calendarConfirmed ? null : '該年份未涵蓋於官方休市行事曆，到期日待確認',
    };
  }

  function classifyFreshness(opts) {
    const {
      kind = 'stock',
      price = null,
      marketTimestamp = null,
      fetchedAt = Date.now(),
      tradingDate = null,
      session = null,
      lastTradingDate = null,
      error = null,
      sessionType = 'auto',
    } = opts || {};

    if (price == null || !Number.isFinite(Number(price))) {
      return { freshnessStatus: 'UNAVAILABLE', ageSec: null, reason: error || '無有效價格' };
    }

    const ses = session || sessionInfo(fetchedAt, null);
    const refTradeDay = lastTradingDate || ses.spotTradingDate || ses.today;
    const hasMktTs = marketTimestamp != null && Number.isFinite(Number(marketTimestamp));
    const ageSec = hasMktTs ? Math.max(0, Math.round((Number(fetchedAt) - Number(marketTimestamp)) / 1000)) : null;

    if (error) {
      return { freshnessStatus: 'STALE', ageSec, reason: `更新失敗保留舊價：${error}` };
    }

    const isTwSpot = kind === 'stock' || kind === 'etf' || kind === 'index';
    const isFut = kind === 'futures';
    const isUsOrFx = kind === 'us' || kind === 'fx';

    if (ses.calendarStatus === 'unconfirmed' && !isUsOrFx) {
      return {
        freshnessStatus: hasMktTs && tradingDate ? 'RECENT' : 'STALE',
        ageSec,
        reason: '交易日狀態待確認，無法判定是否屬即時盤中',
      };
    }

    const futActive = sessionType === 'day' ? ses.futDay : (sessionType === 'night' ? ses.night : (ses.futDay || ses.night));
    const inActiveSession =
      (isTwSpot && ses.twOpen) ||
      (isFut && futActive) ||
      isUsOrFx;

    if (inActiveSession) {
      if (!hasMktTs || !tradingDate) {
        return { freshnessStatus: 'STALE', ageSec: null, reason: '盤中缺少來源成交時間戳' };
      }
      const maxLiveSec = isUsOrFx ? 300 : 180;
      const maxRecentSec = isUsOrFx ? 1200 : 900;
      const expectedDate = isFut && ses.night ? (ses.spotTradingDate || ses.today) : ses.today;
      const dateOk = isUsOrFx
        ? ageSec <= 86400
        : (tradingDate === ses.today || (isFut && ses.night && ageSec <= 1800 && tradingDate >= expectedDate));
      if (!dateOk) {
        return { freshnessStatus: 'STALE', ageSec, reason: `盤中報價日期 ${tradingDate} 非當前交易日` };
      }
      if (ageSec <= maxLiveSec) {
        return { freshnessStatus: 'LIVE', ageSec, reason: '盤中即時行情' };
      }
      if (ageSec <= maxRecentSec) {
        return { freshnessStatus: 'RECENT', ageSec, reason: `延遲 ${Math.round(ageSec / 60)} 分` };
      }
      return { freshnessStatus: 'STALE', ageSec, reason: `盤中行情已逾 ${Math.round(ageSec / 60)} 分未更新` };
    }

    if (!tradingDate) {
      return { freshnessStatus: 'STALE', ageSec, reason: '缺少行情交易日期' };
    }
    if (refTradeDay && tradingDate >= refTradeDay) {
      return { freshnessStatus: 'RECENT', ageSec, reason: '非盤中時段正常收盤基準' };
    }
    return {
      freshnessStatus: 'STALE',
      ageSec,
      reason: `報價停在 ${tradingDate}，落後應有交易日 ${refTradeDay}`,
    };
  }

  function shouldAcceptQuote(existing, incoming) {
    if (!incoming || incoming.price == null || !Number.isFinite(Number(incoming.price))) return false;
    if (!existing || existing.price == null) return true;
    const inTs = incoming.marketTimestamp != null && Number.isFinite(Number(incoming.marketTimestamp))
      ? Number(incoming.marketTimestamp)
      : null;
    const exTs = existing.marketTimestamp != null && Number.isFinite(Number(existing.marketTimestamp))
      ? Number(existing.marketTimestamp)
      : null;
    if (inTs != null && exTs != null) {
      return inTs >= exTs;
    }
    if (inTs == null && exTs != null) {
      return false;
    }
    if (incoming.tradingDate && existing.tradingDate) {
      return incoming.tradingDate >= existing.tradingDate;
    }
    return true;
  }

  function validNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function sma(vals, p) {
    if (!Array.isArray(vals) || !Number.isInteger(p) || p <= 0) return [];
    const out = [];
    for (let i = 0; i < vals.length; i++) {
      if (i < p - 1) {
        out.push(null);
        continue;
      }
      let sum = 0;
      let ok = true;
      for (let j = i - p + 1; j <= i; j++) {
        if (!validNum(vals[j])) {
          ok = false;
          break;
        }
        sum += vals[j];
      }
      out.push(ok ? sum / p : null);
    }
    return out;
  }

  function ema(vals, p) {
    if (!Array.isArray(vals) || !Number.isInteger(p) || p <= 0) return [];
    const k = 2 / (p + 1);
    const out = [];
    let prev = null;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (!validNum(v)) {
        out.push(null);
        continue;
      }
      prev = prev === null ? v : v * k + prev * (1 - k);
      out.push(prev);
    }
    return out;
  }

  function computeBollinger(closes, period = 20, mult = 2) {
    const out = [];
    for (let i = 0; i < closes.length; i++) {
      if (i < period - 1) {
        out.push(null);
        continue;
      }
      const win = closes.slice(i - period + 1, i + 1);
      if (win.some(v => !validNum(v))) {
        out.push(null);
        continue;
      }
      const mean = win.reduce((a, b) => a + b, 0) / period;
      const variance = win.reduce((a, b) => a + (b - mean) ** 2, 0) / period;
      const sd = Math.sqrt(variance);
      const upper = mean + mult * sd;
      const lower = mean - mult * sd;
      const pctB = sd > 0 ? (closes[i] - lower) / (upper - lower) : null;
      out.push({ middle: mean, upper, lower, sd, pctB });
    }
    return out;
  }

  function hasValidOhlcBar(b) {
    return Array.isArray(b) && validNum(b[1]) && validNum(b[2]) && validNum(b[3]) && validNum(b[4]) && b[2] >= b[3];
  }

  function indicators(bars, opts = {}) {
    if (!Array.isArray(bars) || !bars.length) {
      return { ma5: [], ma10: [], ma20: [], ma60: [], dif: [], dea: [], hist: [], k: [], d: [], closes: [], bollinger: [], closeOnly: !!opts.closeOnly };
    }
    const closeOnly = !!opts.closeOnly;
    const closes = bars.map(b => (validNum(b?.[4]) ? b[4] : null));
    const kArr = [];
    const dArr = [];
    let kP = 50;
    let dP = 50;
    for (let i = 0; i < bars.length; i++) {
      if (closeOnly || i < 8 || !hasValidOhlcBar(bars[i])) {
        kArr.push(null);
        dArr.push(null);
        continue;
      }
      let hh = -Infinity;
      let ll = Infinity;
      let winOk = true;
      for (let j = i - 8; j <= i; j++) {
        if (!hasValidOhlcBar(bars[j])) {
          winOk = false;
          break;
        }
        hh = Math.max(hh, bars[j][2]);
        ll = Math.min(ll, bars[j][3]);
      }
      if (!winOk) {
        kArr.push(null);
        dArr.push(null);
        continue;
      }
      const rsv = hh === ll ? 50 : ((closes[i] - ll) / (hh - ll)) * 100;
      kP = (2 / 3) * kP + (1 / 3) * rsv;
      dP = (2 / 3) * dP + (1 / 3) * kP;
      kArr.push(kP);
      dArr.push(dP);
    }

    const e12 = ema(closes, 12);
    const e26 = ema(closes, 26);
    const dif = closes.map((_, i) => (validNum(e12[i]) && validNum(e26[i]) ? e12[i] - e26[i] : null));
    const dea = ema(dif, 9);
    const hist = dif.map((v, i) => (validNum(v) && validNum(dea[i]) ? v - dea[i] : null));
    const bollinger = computeBollinger(closes, 20, 2);

    return {
      ma5: sma(closes, 5),
      ma10: sma(closes, 10),
      ma20: sma(closes, 20),
      ma60: sma(closes, 60),
      dif,
      dea,
      hist,
      k: kArr,
      d: dArr,
      closes,
      bollinger,
      closeOnly,
    };
  }

  const lastOf = a => (a && a.length ? a[a.length - 1] : null);
  const prevOf = a => (a && a.length > 1 ? a[a.length - 2] : null);

  function judge(bars, ind) {
    if (!Array.isArray(bars) || !bars.length || !ind) return null;
    const close = lastOf(ind.closes);
    if (!validNum(close)) return null;
    const ma5 = lastOf(ind.ma5);
    const ma10 = lastOf(ind.ma10);
    const ma20 = lastOf(ind.ma20);
    const ma60 = lastOf(ind.ma60);
    const prevMa5 = prevOf(ind.ma5);
    const k = lastOf(ind.k);
    const d = lastOf(ind.d);
    const pk = prevOf(ind.k);
    const pd = prevOf(ind.d);
    const hist = lastOf(ind.hist);
    const ph = prevOf(ind.hist);

    let arrangement = '均線糾結';
    if (ma5 != null && ma10 != null && ma20 != null) {
      if (ma5 > ma10 && ma10 > ma20) arrangement = '多頭排列';
      else if (ma5 < ma10 && ma10 < ma20) arrangement = '空頭排列';
      else if (close < ma20 && ma5 < ma10) arrangement = '空頭排列';
      else if (close > ma20 && ma5 > ma10) arrangement = '多頭排列';
    }

    const bias20 = ma20 != null && ma20 !== 0 ? ((close - ma20) / ma20) * 100 : null;
    const reasons = [];
    let score = 0;
    if (ma20 != null && bias20 != null) {
      if (close > ma20) {
        score += 1;
        reasons.push(`收盤在 MA20 之上（乖離 ${bias20.toFixed(1)}%）`);
      } else {
        score -= 1;
        reasons.push(`收盤在 MA20 之下（乖離 ${bias20.toFixed(1)}%）`);
      }
    }
    if (arrangement === '多頭排列') {
      score += 1;
      reasons.push(`均線多頭排列（MA5 ${ma5.toFixed(1)}、MA10 ${ma10.toFixed(1)}、MA20 ${ma20.toFixed(1)}）`);
    } else if (arrangement === '空頭排列') {
      score -= 1;
      reasons.push(`均線空頭排列（MA5 ${ma5.toFixed(1)}、MA10 ${ma10.toFixed(1)}、MA20 ${ma20.toFixed(1)}）`);
    } else {
      reasons.push('MA5/10/20 糾結，無明確排列');
    }

    if (hist != null) {
      if (hist > 0) {
        score += 1;
        reasons.push('MACD 柱為正');
      } else if (hist < 0) {
        score -= 1;
        reasons.push('MACD 柱為負');
      }
    }
    if (k != null && d != null) {
      if (k > d) {
        score += 0.5;
        reasons.push(`KD 的 K(${k.toFixed(0)}) 在 D(${d.toFixed(0)}) 之上`);
      } else {
        score -= 0.5;
        reasons.push(`KD 的 K(${k.toFixed(0)}) 在 D(${d.toFixed(0)}) 之下`);
      }
      score += k >= 50 ? 0.5 : -0.5;
    }

    const rating = score >= 2 ? '偏多' : score <= -2 ? '偏空' : '中性';
    const bull = [];
    const bear = [];
    if (k != null && d != null && pk != null && pd != null) {
      if (k < 40 && pk <= pd && k > d) bull.push(`KD 低檔黃金交叉（K ${k.toFixed(0)} 上穿 D ${d.toFixed(0)}）`);
      if (k > 60 && pk >= pd && k < d) bear.push(`KD 高檔死亡交叉（K ${k.toFixed(0)} 下穿 D ${d.toFixed(0)}）`);
    }
    if (hist != null && ph != null) {
      if (ph < 0 && hist > 0) bull.push('MACD 柱由負轉正');
      else if (ph < 0 && hist < 0 && hist > ph) bull.push('MACD 負柱縮小');
      if (ph > 0 && hist < 0) bear.push('MACD 柱由正轉負');
      else if (ph > 0 && hist > 0 && hist < ph) bear.push('MACD 正柱縮小');
    }
    if (ma5 != null && prevMa5 != null) {
      const pc = prevOf(ind.closes);
      if (pc != null && pc <= prevMa5 && close > ma5) bull.push('站回 MA5');
      if (pc != null && pc >= prevMa5 && close < ma5) bear.push('跌破 MA5');
    }

    const signal = bull.length >= 2 && bear.length >= 2 ? 'both' : bull.length >= 2 ? 'bull' : bear.length >= 2 ? 'bear' : 'none';
    const signalText = { bull: '多頭反轉', bear: '空頭反轉', both: '多空並存', none: '無顯著反轉信號' }[signal];

    const lastBb = lastOf(ind.bollinger);
    const pctB = lastBb ? lastBb.pctB : null;

    let hi60 = null;
    let lo60 = null;
    if (!ind.closeOnly) {
      const valid60 = bars.slice(-60).filter(hasValidOhlcBar);
      if (valid60.length) {
        hi60 = Math.max(...valid60.map(b => b[2]));
        lo60 = Math.min(...valid60.map(b => b[3]));
      }
    }

    return {
      arrangement,
      bias20,
      rating,
      score,
      signal,
      signalText,
      reasons: [...reasons, ...bull.map(s => '多頭：' + s), ...bear.map(s => '空頭：' + s)],
      ma5,
      ma10,
      ma20,
      ma60,
      k,
      d,
      hist,
      pctB,
      hi60,
      lo60,
    };
  }

  function judgeFromTv(q) {
    if (!q || !validNum(q.close)) return null;
    const close = q.close;
    const ma5 = validNum(q.SMA5) ? q.SMA5 : null;
    const ma10 = validNum(q.SMA10) ? q.SMA10 : null;
    const ma20 = validNum(q.SMA20) ? q.SMA20 : null;
    // Never substitute a shorter moving average for MA60.
    const ma60 = null;
    const k = validNum(q['Stoch.K']) ? q['Stoch.K'] : null;
    const d = validNum(q['Stoch.D']) ? q['Stoch.D'] : null;
    const hist = validNum(q['MACD.macd']) && validNum(q['MACD.signal']) ? q['MACD.macd'] - q['MACD.signal'] : null;
    if (ma20 == null && k == null && hist == null) return null;

    let arrangement = '均線糾結';
    if (ma5 != null && ma10 != null && ma20 != null) {
      if (ma5 > ma10 && ma10 > ma20) arrangement = '多頭排列';
      else if (ma5 < ma10 && ma10 < ma20) arrangement = '空頭排列';
      else if (close < ma20 && ma5 < ma10) arrangement = '空頭排列';
      else if (close > ma20 && ma5 > ma10) arrangement = '多頭排列';
    }
    const bias20 = ma20 != null && ma20 !== 0 ? ((close - ma20) / ma20) * 100 : null;
    const reasons = [];
    let score = 0;
    if (ma20 != null && bias20 != null) {
      if (close > ma20) {
        score += 1;
        reasons.push(`收盤在 MA20 之上（乖離 ${bias20.toFixed(1)}%）`);
      } else {
        score -= 1;
        reasons.push(`收盤在 MA20 之下（乖離 ${bias20.toFixed(1)}%）`);
      }
    }
    if (arrangement === '多頭排列') {
      score += 1;
      reasons.push('均線多頭排列');
    } else if (arrangement === '空頭排列') {
      score -= 1;
      reasons.push('均線空頭排列');
    }
    if (hist != null) {
      if (hist > 0) {
        score += 1;
        reasons.push('MACD 柱為正');
      } else if (hist < 0) {
        score -= 1;
        reasons.push('MACD 柱為負');
      }
    }
    if (k != null && d != null) {
      if (k > d) {
        score += 0.5;
        reasons.push(`KD K(${k.toFixed(0)}) > D(${d.toFixed(0)})`);
      } else {
        score -= 0.5;
        reasons.push(`KD K(${k.toFixed(0)}) < D(${d.toFixed(0)})`);
      }
      score += k >= 50 ? 0.5 : -0.5;
    }
    const rating = score >= 2 ? '偏多' : score <= -2 ? '偏空' : '中性';
    const pctB = validNum(q['BB.upper']) && validNum(q['BB.lower']) && q['BB.upper'] > q['BB.lower']
      ? (close - q['BB.lower']) / (q['BB.upper'] - q['BB.lower'])
      : null;
    reasons.push('來源 TradingView 即時指標（缺少 60 根歷史日K前 MA60 標示暫缺）');
    return {
      arrangement,
      bias20,
      rating,
      score,
      signal: 'none',
      signalText: '無顯著反轉信號',
      reasons,
      ma5,
      ma10,
      ma20,
      ma60,
      k,
      d,
      hist,
      pctB,
      hi60: validNum(q['High.3M']) ? q['High.3M'] : (validNum(q.high) ? q.high : null),
      lo60: validNum(q['Low.3M']) ? q['Low.3M'] : (validNum(q.low) ? q.low : null),
    };
  }

  function mergeDailyAndLiveBar(dailyBars, q, kind, qDateStr) {
    const bars = Array.isArray(dailyBars) ? dailyBars.map(b => [...b]) : [];
    if (!q || !validNum(q.close)) return bars;
    const lastBar = bars.length ? bars[bars.length - 1] : null;
    if (lastBar && qDateStr && qDateStr > lastBar[0] && kind !== 'fx') {
      const o = validNum(q.open) ? q.open : q.close;
      const h = validNum(q.high) ? Math.max(q.high, o, q.close) : Math.max(o, q.close);
      const l = validNum(q.low) ? Math.min(q.low, o, q.close) : Math.min(o, q.close);
      bars.push([qDateStr, o, h, l, q.close, validNum(q.volume) ? q.volume : null]);
    } else if (lastBar && qDateStr === lastBar[0]) {
      lastBar[1] = validNum(q.open) ? q.open : lastBar[1];
      lastBar[2] = Math.max(validNum(lastBar[2]) ? lastBar[2] : q.close, validNum(q.high) ? q.high : q.close);
      lastBar[3] = Math.min(validNum(lastBar[3]) ? lastBar[3] : q.close, validNum(q.low) ? q.low : q.close);
      lastBar[4] = q.close;
      if (validNum(q.volume)) lastBar[5] = q.volume;
    } else if (lastBar && kind === 'fx') {
      lastBar[4] = q.close;
      lastBar[2] = Math.max(validNum(lastBar[2]) ? lastBar[2] : q.close, validNum(q.high) ? q.high : q.close);
      lastBar[3] = Math.min(validNum(lastBar[3]) ? lastBar[3] : q.close, validNum(q.low) ? q.low : q.close);
    }
    return bars;
  }

  function klineIndicators(bars, opts = {}) {
    const closeOnly = !!opts.closeOnly;
    const closes = bars.map(b => (validNum(b?.c) ? b.c : null));
    const vols = bars.map(b => (validNum(b?.v) ? b.v : null));
    const ma = {
      5: sma(closes, 5),
      10: sma(closes, 10),
      20: sma(closes, 20),
      60: sma(closes, 60),
      120: sma(closes, 120),
    };
    const vma = { 5: sma(vols, 5), 20: sma(vols, 20) };
    const k = [];
    const d = [];
    let kp = 50;
    let dp = 50;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (closeOnly || i < 8 || !validNum(b?.h) || !validNum(b?.l) || !validNum(b?.c)) {
        k.push(null);
        d.push(null);
        continue;
      }
      let hh = -Infinity;
      let ll = Infinity;
      let ok = true;
      for (let j = i - 8; j <= i; j++) {
        const bj = bars[j];
        if (!validNum(bj?.h) || !validNum(bj?.l)) {
          ok = false;
          break;
        }
        hh = Math.max(hh, bj.h);
        ll = Math.min(ll, bj.l);
      }
      if (!ok) {
        k.push(null);
        d.push(null);
        continue;
      }
      const rsv = hh === ll ? 50 : ((closes[i] - ll) / (hh - ll)) * 100;
      kp = (2 / 3) * kp + (1 / 3) * rsv;
      dp = (2 / 3) * dp + (1 / 3) * kp;
      k.push(kp);
      d.push(dp);
    }
    const e12 = ema(closes, 12);
    const e26 = ema(closes, 26);
    const dif = closes.map((_, i) => (validNum(e12[i]) && validNum(e26[i]) ? e12[i] - e26[i] : null));
    const dea = ema(dif, 9);
    const hist = dif.map((v, i) => (validNum(v) && validNum(dea[i]) ? v - dea[i] : null));
    return { ma, vma, k, d, dif, dea, hist, closeOnly };
  }

  return {
    tpParts,
    tpDateStr,
    addDaysYmd,
    calendarCoversYear,
    isTradingDay,
    getClosureReason,
    nextTradingDay,
    prevTradingDay,
    sessionInfo,
    contractExpiryYmd,
    nearContract,
    classifyFreshness,
    shouldAcceptQuote,
    sma,
    ema,
    computeBollinger,
    indicators,
    judge,
    judgeFromTv,
    mergeDailyAndLiveBar,
    klineIndicators,
  };
});
