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

  const NY_FMT = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });

  function nyParts(ms = Date.now()) {
    const p = Object.fromEntries(NY_FMT.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return {
      year: Number(p.year),
      month: Number(p.month),
      day: Number(p.day),
      hour: Number(p.hour) % 24,
      minute: Number(p.minute),
      second: Number(p.second),
      weekday: p.weekday,
      dow: dowMap[p.weekday] ?? 0,
    };
  }

  function isUsOrFxWeekendClosed(ms, kind) {
    const ny = nyParts(ms);
    const nyMins = ny.hour * 60 + ny.minute;
    if (kind === 'fx') {
      if (ny.dow === 6) return true;
      if (ny.dow === 5 && nyMins >= 1020) return true; // Fri >= 17:00 ET
      if (ny.dow === 0 && nyMins < 1020) return true;  // Sun < 17:00 ET
      return false;
    }
    if (kind === 'us') {
      if (ny.dow === 6 || ny.dow === 0) return true;
      if (ny.dow === 5 && nyMins >= 1200) return true; // Fri >= 20:00 ET
      if (ny.dow === 1 && nyMins < 240) return true;   // Mon < 04:00 ET
      return false;
    }
    return false;
  }

  function usRefTradingDate(ms) {
    const ny = nyParts(ms);
    const nyToday = `${ny.year}-${pad2(ny.month)}-${pad2(ny.day)}`;
    if (ny.dow === 6) return addDaysYmd(nyToday, -1);
    if (ny.dow === 0) return addDaysYmd(nyToday, -2);
    if (ny.dow === 1 && (ny.hour * 60 + ny.minute) < 240) return addDaysYmd(nyToday, -3);
    return nyToday;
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

  function dateStrInTimeZone(ms = Date.now(), timeZone = 'Asia/Taipei') {
    const tMs = ms instanceof Date ? ms.getTime() : Number(ms);
    if (!Number.isFinite(tMs)) return null;
    const tz = String(timeZone || 'Asia/Taipei').trim() || 'Asia/Taipei';
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      return fmt.format(new Date(tMs));
    } catch (e) {
      return tpDateStr(tMs);
    }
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
    const usFxWeekendClosed = isUsOrFx && isUsOrFxWeekendClosed(fetchedAt, kind);
    const inActiveSession =
      (isTwSpot && ses.twOpen) ||
      (isFut && futActive) ||
      (isUsOrFx && !usFxWeekendClosed);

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
    const effectiveRefDay = usFxWeekendClosed ? usRefTradingDate(fetchedAt) : refTradeDay;
    if (effectiveRefDay && tradingDate >= effectiveRefDay) {
      return {
        freshnessStatus: 'RECENT',
        ageSec,
        reason: usFxWeekendClosed ? '週末休市時段正常收盤基準' : '非盤中時段正常收盤基準',
      };
    }
    return {
      freshnessStatus: 'STALE',
      ageSec,
      reason: `報價停在 ${tradingDate}，落後應有交易日 ${effectiveRefDay}`,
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

  /* ---------- P1-A: ETF NAV & Premium Helpers ---------- */
  function normalizeYmd(dateStr) {
    const s = String(dateStr || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    return null;
  }

  function parseTwDateTimeMs(dateStr, timeStr) {
    const ymd = normalizeYmd(dateStr);
    if (!ymd) return null;
    const t = String(timeStr || '').trim();
    const m = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    const hh = pad2(Number(m[1]));
    const mm = m[2];
    const ss = m[3] || '00';
    const ms = Date.parse(`${ymd}T${hh}:${mm}:${ss}+08:00`);
    return Number.isFinite(ms) ? ms : null;
  }

  function computeEtfPremium(opts) {
    const {
      price = null,
      priceTimestamp = null,
      priceDate = null,
      priceSource = null,
      mixedSource = false,
      etfNav = null,
      fetchedAt = Date.now(),
      session = null,
      lastTradingDate = null,
      fromRelay = false,
    } = opts || {};

    const navNum = etfNav && validNum(etfNav.nav) ? Number(etfNav.nav) : null;
    const navDate = normalizeYmd(etfNav?.date);
    const navTime = etfNav?.time != null ? String(etfNav.time).trim() : '';
    const navTimestamp = parseTwDateTimeMs(navDate, navTime);
    const misMktPrice = etfNav && validNum(etfNav.marketPrice) && Number(etfNav.marketPrice) > 0
      ? Number(etfNav.marketPrice)
      : null;
    const sameSourceMis = misMktPrice != null && navNum != null && navNum > 0;
    const pNum = sameSourceMis ? misMktPrice : (validNum(price) ? Number(price) : null);
    const effPriceTimestamp = sameSourceMis ? navTimestamp : priceTimestamp;
    const effPriceDate = sameSourceMis
      ? navDate
      : (normalizeYmd(priceDate) || (validNum(priceTimestamp) ? tpDateStr(priceTimestamp) : null));
    const priceSourceUsed = sameSourceMis ? 'MIS' : (priceSource || 'external');
    const source = etfNav?.source || (fromRelay ? '證交所 MIS（中繼）' : '證交所 MIS（快照）');

    if (pNum == null || !(pNum > 0)) {
      return {
        premiumPct: null, rawPremiumPct: null, nav: navNum, navDate, navTime, navTimestamp,
        priceDate: effPriceDate, priceTimestamp: effPriceTimestamp, usedPrice: null,
        sameSourceMis: false, priceSourceUsed,
        navStatus: 'UNAVAILABLE', statusLabel: '暫缺',
        timeSyncStatus: 'MISSING_TIME', canShowLivePremium: false, isDisplayable: false,
        reason: '缺少有效市價', source,
      };
    }
    if (navNum == null || !(navNum > 0)) {
      return {
        premiumPct: null, rawPremiumPct: null, nav: null, navDate, navTime, navTimestamp,
        priceDate: effPriceDate, priceTimestamp: effPriceTimestamp, usedPrice: pNum,
        sameSourceMis: false, priceSourceUsed,
        navStatus: 'UNAVAILABLE', statusLabel: '暫缺',
        timeSyncStatus: 'MISSING_TIME', canShowLivePremium: false, isDisplayable: false,
        reason: '缺少有效預估淨值', source,
      };
    }

    const ses = session || sessionInfo(fetchedAt, null);
    const refDay = normalizeYmd(lastTradingDate) || ses.spotTradingDate || ses.today;
    const navAgeSec = navTimestamp != null ? Math.max(0, Math.round((Number(fetchedAt) - navTimestamp) / 1000)) : null;

    let navStatus = 'SNAPSHOT';
    let navReason = '非盤中時段收盤基準淨值';
    if (!navDate) {
      navStatus = 'STALE';
      navReason = '淨值缺少有效基準日期';
    } else if (ses.twOpen) {
      if (navDate !== ses.today) {
        navStatus = 'STALE';
        navReason = `盤中淨值日期 ${navDate} 非今日 ${ses.today}`;
      } else if (navTimestamp == null) {
        navStatus = 'STALE';
        navReason = '盤中淨值缺少時間戳';
      } else if (navAgeSec <= 180 && fromRelay) {
        navStatus = 'LIVE';
        navReason = sameSourceMis ? '盤中同源同秒 MIS 市價／預估淨值' : '盤中即時預估淨值';
      } else if (navAgeSec <= 900) {
        navStatus = 'DELAYED';
        navReason = `盤中預估淨值延遲 ${Math.round(navAgeSec / 60)} 分`;
      } else {
        navStatus = 'STALE';
        navReason = `盤中淨值已逾 ${Math.round(navAgeSec / 60)} 分未更新`;
      }
    } else {
      if (refDay && navDate < refDay) {
        navStatus = 'STALE';
        navReason = `淨值停在 ${navDate}，落後最近交易日 ${refDay}`;
      } else {
        navStatus = 'SNAPSHOT';
        navReason = fromRelay ? '盤後證交所 MIS 淨值快照' : '建置快照基準淨值';
      }
    }

    const isMixedTvSource = !sameSourceMis && (priceSource === 'tv' || mixedSource === true || navStatus === 'LIVE');
    const maxSkewMs = isMixedTvSource ? 120000 : 900000;

    let timeSyncStatus = 'SYNCED';
    let syncReason = sameSourceMis ? 'MIS 同源同秒市價與淨值' : '市價與淨值日期一致';
    if (!navDate || !effPriceDate) {
      timeSyncStatus = 'MISSING_TIME';
      syncReason = '市價或淨值缺少交易日期';
    } else if (effPriceDate !== navDate) {
      timeSyncStatus = 'DATE_MISMATCH';
      syncReason = `市價日期 ${effPriceDate} 與淨值日期 ${navDate} 不一致`;
    } else if (!sameSourceMis && ses.twOpen && validNum(effPriceTimestamp) && validNum(navTimestamp) && Math.abs(Number(effPriceTimestamp) - navTimestamp) > maxSkewMs) {
      const diffSec = Math.round(Math.abs(Number(effPriceTimestamp) - navTimestamp) / 1000);
      timeSyncStatus = 'TIME_SKEW';
      syncReason = diffSec < 180
        ? `盤中跨源市價與淨值時間差達 ${diffSec} 秒（超過 120 秒門檻）`
        : `盤中市價與淨值時間差達 ${Math.round(diffSec / 60)} 分`;
    }

    const rawPremiumPct = ((pNum - navNum) / navNum) * 100;
    const isDisplayable = navStatus !== 'UNAVAILABLE' && navStatus !== 'STALE' && timeSyncStatus === 'SYNCED';
    const canShowLivePremium = navStatus === 'LIVE' && timeSyncStatus === 'SYNCED';
    const statusLabel = { LIVE: '即時', DELAYED: '延遲', SNAPSHOT: '快照', STALE: '過期', UNAVAILABLE: '暫缺' }[navStatus];

    return {
      premiumPct: isDisplayable ? rawPremiumPct : null,
      rawPremiumPct,
      nav: navNum,
      navDate,
      navTime,
      navTimestamp,
      priceDate: effPriceDate,
      priceTimestamp: effPriceTimestamp,
      usedPrice: pNum,
      sameSourceMis,
      priceSourceUsed,
      navAgeSec,
      navStatus,
      statusLabel,
      timeSyncStatus,
      canShowLivePremium,
      isDisplayable,
      reason: timeSyncStatus !== 'SYNCED' ? syncReason : navReason,
      source,
    };
  }

  /* ---------- P1-B: Portfolio & ETF Look-Through Exposure ---------- */
  function computePortfolioExposure(opts) {
    const {
      holdings = [],
      cash = 0,
      priceMap = {},
      nameMap = {},
      etfDetails = {},
      kindMap = {},
    } = opts || {};

    const toNum = v => {
      if (v === '' || v == null) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    const normalizeConstituent = (rawCode, rawName) => {
      const c = String(rawCode || '').trim().toUpperCase();
      if (/^\d{6}CDF$/.test(c)) {
        return { code: '2330', name: nameMap['2330'] || '台積電' };
      }
      return { code: String(rawCode || '').trim(), name: rawName || nameMap[rawCode] || rawCode };
    };

    const inferDeltaMultiplier = (code, dispName, isHedge, fund) => {
      if (isHedge) return -1;
      const list = Array.isArray(fund?.holdings) ? fund.holdings : [];
      if (list.length) {
        const wSum = list.reduce((s, part) => {
          const w = toNum(part?.weightPct ?? part?.weight ?? part?.weight_pct);
          return s + (w != null && w > 0 ? w : 0);
        }, 0);
        if (wSum > 105) return wSum / 100;
      }
      const cu = String(code || '').toUpperCase();
      const nm = String(dispName || '');
      if (/^00\d+L$/.test(cu) || nm.includes('正2')) return 2;
      if (/^00\d+R$/.test(cu) || nm.includes('反1')) return -1;
      return 1;
    };

    const rows = (Array.isArray(holdings) ? holdings : []).map((h, i) => {
      const code = String(h?.code || '').trim();
      const dispName = h?.name || nameMap[code] || code;
      const hedge = Boolean(h?.hedge);
      const price = validNum(priceMap[code]) ? Number(priceMap[code]) : toNum(h?.price);
      const shares = toNum(h?.shares) || 0;
      const cost = toNum(h?.cost);
      const value = price != null ? price * shares : null;
      const costAmt = cost != null ? cost * shares : null;
      const pnl = value != null && costAmt != null ? value - costAmt : null;
      const pnlPct = pnl != null && costAmt ? (pnl / costAmt) * 100 : null;
      const deltaMultiplier = inferDeltaMultiplier(code, dispName, hedge, etfDetails[code]);
      const effectiveExposure = value != null ? value * deltaMultiplier : null;
      return {
        ...h,
        i,
        code,
        dispName,
        price,
        shares,
        cost,
        value,
        costAmt,
        pnl,
        pnlPct,
        hedge,
        deltaMultiplier,
        effectiveExposure,
      };
    });

    const longRows = rows.filter(r => !r.hedge);
    const hedgeRows = rows.filter(r => r.hedge);
    const longMarketValue = longRows.reduce((s, r) => s + (r.value || 0), 0);
    const hedgeMarketValue = hedgeRows.reduce((s, r) => s + (r.value || 0), 0);
    const totalMarketValue = longMarketValue + hedgeMarketValue;
    const cashValue = toNum(cash) || 0;
    const totalAsset = totalMarketValue + cashValue;
    const totalCost = rows.reduce((s, r) => s + (r.costAmt || 0), 0);
    const pricedCost = rows.reduce((s, r) => s + (r.pnl != null && r.costAmt != null ? r.costAmt : 0), 0);
    const totalPnl = rows.some(r => r.pnl != null) ? rows.reduce((s, r) => s + (r.pnl || 0), 0) : null;
    const totalPnlPct = totalPnl != null && pricedCost > 0 ? (totalPnl / pricedCost) * 100 : null;
    const grossLongDeltaValue = longRows.reduce((s, r) => s + (r.effectiveExposure != null && r.effectiveExposure > 0 ? r.effectiveExposure : 0), 0);
    const hedgeDeltaValue = rows.reduce((s, r) => s + (r.effectiveExposure != null && r.effectiveExposure < 0 ? r.effectiveExposure : 0), 0);
    const netDeltaExposure = rows.reduce((s, r) => s + (r.effectiveExposure || 0), 0);

    const lookMap = new Map();
    let coveredLongValue = 0;
    let unclassifiedExposureValue = 0;
    const etfCoverages = [];

    for (const h of longRows) {
      if (!(h.value > 0)) continue;
      const fund = etfDetails[h.code];
      const holdingsList = Array.isArray(fund?.holdings) ? fund.holdings : [];
      if (holdingsList.length) {
        let wSum = 0;
        for (const part of holdingsList) {
          const rawPCode = String(part?.code || part?.stock_id || '').trim();
          const w = toNum(part?.weightPct ?? part?.weight ?? part?.weight_pct);
          if (!rawPCode || w == null || !(w > 0)) continue;
          const norm = normalizeConstituent(rawPCode, part?.name);
          const pCode = norm.code;
          wSum += w;
          const addVal = h.value * (w / 100);
          const cur = lookMap.get(pCode) || {
            code: pCode,
            name: norm.name,
            value: 0,
            sources: [],
          };
          cur.value += addVal;
          if (!cur.sources.includes(h.code)) cur.sources.push(h.code);
          lookMap.set(pCode, cur);
        }
        const coveredRatio = Math.min(100, wSum) / 100;
        coveredLongValue += h.value * coveredRatio;
        if (wSum < 100) {
          unclassifiedExposureValue += h.value * ((100 - wSum) / 100);
        }
        etfCoverages.push({
          code: h.code,
          name: h.dispName,
          value: h.value,
          effectiveExposure: h.effectiveExposure,
          deltaMultiplier: h.deltaMultiplier,
          weightSumPct: wSum,
          componentCount: holdingsList.length,
          partial: wSum < 99.5,
          missing: false,
          holdingsDate: fund?.holdingsDate || null,
        });
      } else if (kindMap[h.code] === 'etf') {
        unclassifiedExposureValue += h.value;
        etfCoverages.push({
          code: h.code,
          name: h.dispName,
          value: h.value,
          effectiveExposure: h.effectiveExposure,
          deltaMultiplier: h.deltaMultiplier,
          weightSumPct: 0,
          componentCount: 0,
          partial: true,
          missing: true,
          holdingsDate: fund?.holdingsDate || null,
        });
      } else {
        const cur = lookMap.get(h.code) || {
          code: h.code,
          name: h.dispName,
          value: 0,
          sources: [],
        };
        cur.value += h.value;
        if (!cur.sources.includes('直接持股')) cur.sources.push('直接持股');
        lookMap.set(h.code, cur);
        coveredLongValue += h.value;
      }
    }

    const exposures = [...lookMap.values()]
      .sort((a, b) => b.value - a.value)
      .map(x => ({
        ...x,
        pctOfLong: longMarketValue > 0 ? (x.value / longMarketValue) * 100 : 0,
        pctOfGrossDelta: grossLongDeltaValue > 0 ? (x.value / grossLongDeltaValue) * 100 : 0,
        pctOfAsset: totalAsset > 0 ? (x.value / totalAsset) * 100 : 0,
      }));

    return {
      rows,
      longRows,
      hedgeRows,
      longMarketValue,
      hedgeMarketValue,
      totalMarketValue,
      grossLongDeltaValue,
      hedgeDeltaValue,
      netDeltaExposure,
      cashValue,
      totalAsset,
      longExposurePctOfAsset: totalAsset > 0 ? (longMarketValue / totalAsset) * 100 : 0,
      totalExposurePctOfAsset: totalAsset > 0 ? (totalMarketValue / totalAsset) * 100 : 0,
      grossDeltaPctOfAsset: totalAsset > 0 ? (grossLongDeltaValue / totalAsset) * 100 : 0,
      netDeltaPctOfAsset: totalAsset > 0 ? (netDeltaExposure / totalAsset) * 100 : 0,
      totalCost,
      pricedCost,
      totalPnl,
      totalPnlPct,
      coveredLongValue,
      unclassifiedExposureValue,
      penetrationCoveragePct: longMarketValue > 0 ? (coveredLongValue / longMarketValue) * 100 : null,
      unclassifiedExposurePct: longMarketValue > 0 ? (unclassifiedExposureValue / longMarketValue) * 100 : null,
      exposures,
      etfCoverages,
    };
  }

  /* ---------- P2-A / P2-B: Source Timestamp Normalization & 5-State Source Spec ---------- */
  function normalizeDataDate(value, timeZone = 'Asia/Taipei') {
    if (value == null || value === '') return null;
    const tz = String(timeZone || 'Asia/Taipei').trim() || 'Asia/Taipei';
    if (typeof value === 'number' && Number.isFinite(value)) {
      const ms = value >= 1e12 ? value : (value >= 1e9 ? value * 1000 : null);
      return ms != null ? dateStrInTimeZone(ms, tz) : null;
    }
    const s = String(value).trim();
    if (!s) return null;
    if (/^\d{10,13}$/.test(s)) {
      const n = Number(s);
      const ms = s.length >= 12 ? n : n * 1000;
      return dateStrInTimeZone(ms, tz);
    }
    const fullTs = normalizeTimestampMs(s);
    if (fullTs != null) {
      return dateStrInTimeZone(fullTs, tz);
    }
    const dateOnly = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (dateOnly) {
      return `${dateOnly[1]}-${pad2(Number(dateOnly[2]))}-${pad2(Number(dateOnly[3]))}`;
    }
    if (/^\d{8}$/.test(s)) {
      return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    }
    const roc = s.match(/^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/);
    if (roc) {
      return `${Number(roc[1]) + 1911}-${pad2(Number(roc[2]))}-${pad2(Number(roc[3]))}`;
    }
    return null;
  }

  function normalizeTimestampMs(value) {
    if (value == null || value === '') return null;
    if (value instanceof Date) {
      const ms = value.getTime();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      if (value >= 1e12) return Math.round(value);
      if (value >= 1e9) return Math.round(value * 1000);
      return null;
    }
    const s = String(value).trim();
    if (!s) return null;
    if (/^\d{10,13}$/.test(s)) {
      const n = Number(s);
      return s.length >= 12 ? n : n * 1000;
    }
    // Date-only values have no reliable intraday time; never fabricate a clock timestamp.
    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(s) || /^\d{8}$/.test(s)) {
      return null;
    }
    // ISO string with explicit timezone offset or Z
    if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
      const ms = Date.parse(s);
      return Number.isFinite(ms) ? ms : null;
    }
    // Naive Taiwan local datetime -> interpret as +08:00
    const twDt = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/);
    if (twDt) {
      const iso = `${twDt[1]}-${pad2(Number(twDt[2]))}-${pad2(Number(twDt[3]))}T${pad2(Number(twDt[4]))}:${twDt[5]}:${twDt[6] || '00'}+08:00`;
      const ms = Date.parse(iso);
      return Number.isFinite(ms) ? ms : null;
    }
    return null;
  }

  function createSourceRecord(prev, incoming) {
    const old = prev || {};
    const inc = incoming || {};
    const rawStatus = inc.status;
    let status = 'unavailable';
    if (rawStatus === true || rawStatus === 'ok') status = 'ok';
    else if (rawStatus === false || rawStatus === 'error') status = 'error';
    else if (rawStatus === 'degraded' || rawStatus === 'stale' || rawStatus === 'unavailable') status = rawStatus;

    const marketTimeZone = String(inc.marketTimeZone || inc.exchangeTimeZone || old.marketTimeZone || 'Asia/Taipei').trim() || 'Asia/Taipei';
    const fetchedMs = normalizeTimestampMs(inc.fetchedAt) ?? Date.now();
    const fetchedAt = new Date(fetchedMs).toISOString();
    const mktMs = inc.marketTimestamp !== undefined ? normalizeTimestampMs(inc.marketTimestamp) : (old.marketTimestamp ?? null);
    const dataDate = inc.dataDate !== undefined
      ? (normalizeDataDate(inc.dataDate, marketTimeZone) || (mktMs != null ? dateStrInTimeZone(mktMs, marketTimeZone) : null))
      : (old.dataDate ?? null);
    const label = inc.label || old.label || inc.source || old.source || '';
    const source = inc.source || inc.primarySource || old.source || label;
    const fallbackSource = inc.fallbackSource !== undefined ? inc.fallbackSource : (old.fallbackSource ?? null);
    // Primary success time ONLY advances when primary is ok
    const lastSuccessAt = status === 'ok'
      ? (inc.lastSuccessAt !== undefined ? inc.lastSuccessAt : fetchedAt)
      : (old.lastSuccessAt ?? null);
    const hasEffectiveFallback = status === 'degraded' && inc.effectiveData !== false && Boolean(fallbackSource);
    const fallbackSuccessAt = hasEffectiveFallback
      ? (inc.fallbackSuccessAt !== undefined ? inc.fallbackSuccessAt : fetchedAt)
      : (old.fallbackSuccessAt ?? null);
    const lastEffectiveSuccessAt = status === 'ok'
      ? lastSuccessAt
      : (hasEffectiveFallback ? fallbackSuccessAt : (old.lastEffectiveSuccessAt ?? lastSuccessAt ?? null));
    const effectiveSource = status === 'ok'
      ? source
      : (status === 'degraded' && inc.effectiveData !== false ? (fallbackSource || source) : null);
    const detail = inc.detail != null ? String(inc.detail) : '';
    const error = status === 'error'
      ? (inc.error || detail || '來源錯誤')
      : (status === 'stale' || status === 'unavailable' || status === 'degraded' ? (inc.error || null) : null);

    const tp = tpParts(fetchedMs);
    return {
      source,
      label,
      status,
      ok: status === 'ok',
      marketTimeZone,
      marketTimestamp: mktMs,
      fetchedAt,
      dataDate,
      lastSuccessAt,
      fallbackSuccessAt,
      lastEffectiveSuccessAt,
      effectiveSource,
      fallbackSource,
      httpStatus: inc.httpStatus ?? null,
      detail,
      error,
      at: `${tp.year}-${pad2(tp.month)}-${pad2(tp.day)} ${pad2(tp.hour)}:${pad2(tp.minute)}:${pad2(tp.second)}`,
    };
  }

  function shouldAcceptMarketUpdate(existing, incoming) {
    if (!incoming || !validNum(incoming.price)) return false;
    if (!existing || !validNum(existing.price)) return true;
    const tz = String(incoming.marketTimeZone || incoming.exchangeTimeZone || existing.marketTimeZone || existing.exchangeTimeZone || 'Asia/Taipei').trim() || 'Asia/Taipei';
    const inTs = normalizeTimestampMs(incoming.marketTimestamp ?? incoming.update_time);
    const exTs = normalizeTimestampMs(existing.marketTimestamp ?? existing.update_time);
    if (inTs != null && exTs != null) {
      return inTs >= exTs;
    }
    if (inTs == null && exTs != null) {
      return false;
    }
    const inDate = normalizeDataDate(incoming.dataDate ?? incoming.tradingDate, tz);
    const exDate = normalizeDataDate(existing.dataDate ?? existing.tradingDate, tz);
    if (inDate && exDate) {
      return inDate >= exDate;
    }
    return true;
  }

  /**
   * P3-C2: Compute T-1 volume / mean(T-21..T-2) volume using only completed trading days.
   */
  function computeVolRatioPrev(opts = {}) {
    const rawBars = Array.isArray(opts.dailyBars) ? opts.dailyBars : [];
    const todayYmd = opts.todayYmd ? String(opts.todayYmd).slice(0, 10) : null;
    const isSessionClosed = !!opts.isSessionClosed;

    const byDate = new Map();
    for (const b of rawBars) {
      if (!Array.isArray(b) || !b[0]) continue;
      const ds = String(b[0]).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) continue;
      if (todayYmd) {
        if (isSessionClosed) {
          if (ds > todayYmd) continue;
        } else if (ds >= todayYmd) {
          continue;
        }
      }
      byDate.set(ds, [ds, Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4]), b[5] == null ? null : Number(b[5])]);
    }
    const completed = [...byDate.values()].sort((a, b) => a[0].localeCompare(b[0]));
    if (completed.length < 21) {
      return {
        value: null,
        availability: 'UNAVAILABLE_INSUFFICIENT_BARS',
        numeratorDate: completed.length ? completed[completed.length - 1][0] : null,
        denominatorRange: null,
        reason: `已完成日線僅 ${completed.length} 筆（至少需 21 筆）`,
      };
    }

    const numBar = completed[completed.length - 1];
    const baseSlice = completed.slice(-21, -1);
    const numVol = numBar[5];
    const baseVols = baseSlice.map((b) => b[5]).filter((v) => v != null && Number.isFinite(v) && v >= 0);
    if (numVol == null || !Number.isFinite(numVol) || numVol <= 0 || baseVols.length !== 20) {
      return {
        value: null,
        availability: 'UNAVAILABLE_MISSING_VOLUME',
        numeratorDate: numBar[0],
        denominatorRange: [baseSlice[0][0], baseSlice[19][0]],
        reason: '已完成交易日成交量缺失或為零',
      };
    }
    const avg20 = baseVols.reduce((a, b) => a + b, 0) / 20;
    if (!(avg20 > 0)) {
      return {
        value: null,
        availability: 'UNAVAILABLE_ZERO_AVG20',
        numeratorDate: numBar[0],
        denominatorRange: [baseSlice[0][0], baseSlice[19][0]],
        reason: '前20日均量為零',
      };
    }
    return {
      value: numVol / avg20,
      availability: 'AVAILABLE',
      numeratorDate: numBar[0],
      denominatorRange: [baseSlice[0][0], baseSlice[19][0]],
      reason: '使用上一已完成交易日成交量 ÷ 前20個已完成交易日均量',
    };
  }

  /**
   * P3-C3: Compute TSMC ADR premium vs completed unadjusted 2330.TW close before cutoffMs.
   */
  function computeAdrGap(opts = {}) {
    const tsm = opts.tsm || null;
    const fx = opts.fx || null;
    const tsmc2330 = opts.tsmc2330 || null;
    const cutoffMs = normalizeTimestampMs(opts.cutoffMs ?? Date.now());
    const maxAgeDays = Number.isFinite(Number(opts.maxAgeDays)) ? Number(opts.maxAgeDays) : 10;
    const maxAgeMs = maxAgeDays * 86400000;

    const tsmPx = tsm && Number.isFinite(Number(tsm.price)) && Number(tsm.price) > 0 ? Number(tsm.price) : null;
    const fxPx = fx && Number.isFinite(Number(fx.price)) && Number(fx.price) > 0 ? Number(fx.price) : null;
    const twPx = tsmc2330 && Number.isFinite(Number(tsmc2330.completedClose)) && Number(tsmc2330.completedClose) > 0
      ? Number(tsmc2330.completedClose)
      : null;

    const tsmTs = tsm ? normalizeTimestampMs(tsm.marketTimestampMs ?? tsm.marketTimestamp ?? tsm.update_time) : null;
    const fxTs = fx ? normalizeTimestampMs(fx.marketTimestampMs ?? fx.marketTimestamp ?? fx.update_time) : null;
    const twTs = tsmc2330 ? normalizeTimestampMs(tsmc2330.marketTimestampMs ?? tsmc2330.marketTimestamp) : null;

    const sourceDates = {
      tsm: tsm?.date || (tsmTs != null ? dateStrInTimeZone(tsmTs, 'America/New_York') : null),
      fx: fx?.date || (fxTs != null ? dateStrInTimeZone(fxTs, 'UTC') : null),
      tsmc2330: tsmc2330?.date || (twTs != null ? dateStrInTimeZone(twTs, 'Asia/Taipei') : null),
    };

    if (tsmPx == null || fxPx == null || twPx == null || tsmTs == null || fxTs == null || twTs == null || cutoffMs == null) {
      return {
        value: null,
        availability: 'UNAVAILABLE_MISSING',
        sourceDates,
        ageDays: null,
        reason: '缺少已收盤 TSM / USDTWD / 2330.TW 未調整收盤價或時間戳',
      };
    }

    if (tsmTs >= cutoffMs || fxTs >= cutoffMs || twTs >= cutoffMs) {
      return {
        value: null,
        availability: 'UNAVAILABLE_AFTER_CUTOFF',
        sourceDates,
        ageDays: null,
        reason: '資料時間戳不早於預測截止點，禁止前視洩漏',
      };
    }

    const ageMs = Math.max(cutoffMs - tsmTs, cutoffMs - fxTs, cutoffMs - twTs);
    const ageDays = Math.round((ageMs / 86400000) * 100) / 100;
    if (ageMs > maxAgeMs) {
      return {
        value: null,
        availability: 'UNAVAILABLE_STALE',
        sourceDates,
        ageDays,
        reason: `來源收盤距今 ${ageDays} 日超過 ${maxAgeDays} 日上限（如春節長假停牌）`,
      };
    }

    const adrGap = ((tsmPx * fxPx / 5) / twPx - 1) * 100;
    return {
      value: adrGap,
      availability: 'AVAILABLE',
      sourceDates,
      ageDays,
      reason: '使用截止點前最後已收盤 TSM × USDTWD ÷ 5 相對 2330.TW 已完成未調整收盤價',
    };
  }

  function _defaultTpStamp(ms) {
    const p = tpParts(ms);
    return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
  }

  /**
   * P3-C4: Calendar-aware scenario prediction lock & post-close verification.
   */
  function evaluateScenarioLockState(opts = {}) {
    const nowMs = opts.nowMs ?? Date.now();
    const cal = opts.cal || null;
    const enableScenarioLock = !!opts.enableScenarioLock;
    const taiexBars = Array.isArray(opts.taiexBars) ? opts.taiexBars : [];
    const pred = opts.pred || null;
    const stampFn = typeof opts.stampFn === 'function' ? opts.stampFn : _defaultTpStamp;
    const nextLocks = Array.isArray(opts.locks) ? opts.locks.map((x) => ({ ...x })) : [];

    const ses = sessionInfo(nowMs, cal);
    const calendarConfirmed = ses.calendarStatus === 'confirmed' && ses.isTradingDay !== null;
    const isTradingDayToday = calendarConfirmed && ses.isTradingDay === true;

    let targetDate = null;
    let lockBlockedReason = null;
    if (!calendarConfirmed) {
      lockBlockedReason = ses.calendarReason || '缺少官方休市日曆資料（交易日狀態待確認）';
    } else if (isTradingDayToday) {
      targetDate = ses.mins < 810 ? ses.today : nextTradingDay(ses.today, cal, false);
    } else {
      targetDate = nextTradingDay(ses.today, cal, false);
      lockBlockedReason = `${ses.label || '非交易日'}，不可鎖定無效預測`;
    }

    const inLockWindow = !!(isTradingDayToday && ses.mins >= 510 && ses.mins <= 539);
    if (isTradingDayToday && !inLockWindow) {
      lockBlockedReason = '非交易日 08:30–08:59 鎖定窗口（禁止盤中或盤後補造）';
    }

    const allowAutoLock = opts?.allowAutoLock !== false;
    let changed = false;
    if (enableScenarioLock && allowAutoLock && inLockWindow && pred && Array.isArray(pred.probs) && pred.probs.length === 3) {
      if (!nextLocks.some((x) => x.date === ses.today)) {
        nextLocks.push({
          date: ses.today,
          targetDate: ses.today,
          lockedAt: stampFn(nowMs),
          probs: pred.probs.map((p) => Math.round(p * 1000) / 10),
          completeness: pred.completeness ?? null,
          actual: null,
          verifiedAt: null,
        });
        changed = true;
      }
    }

    if (enableScenarioLock && calendarConfirmed) {
      const bars = taiexBars
        .filter((b) => Array.isArray(b) && b[0] && b[4] != null)
        .slice()
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      for (const row of nextLocks) {
        if (row.actual != null) continue;
        const verifyDate = row.targetDate || row.date;
        if (!verifyDate) continue;
        if (verifyDate > ses.today) continue;
        if (verifyDate === ses.today && !(isTradingDayToday && ses.mins >= 815)) continue;
        const idx = bars.findIndex((b) => String(b[0]).slice(0, 10) === verifyDate);
        if (idx > 20) {
          const prevC = Number(bars[idx - 1][4]);
          const curC = Number(bars[idx][4]);
          if (!(prevC > 0) || !Number.isFinite(curC)) continue;
          const volRaw = bars[idx][5];
          const hasVol = volRaw != null && Number.isFinite(Number(volRaw)) && Number(volRaw) > 0;
          const avg20 = bars.slice(idx - 20, idx).reduce((s, b) => s + (Number(b[5]) || 0), 0) / 20;
          const ret = (curC / prevC - 1) * 100;
          if (ret >= 0.5 && !hasVol && avg20 > 0) {
            continue;
          }
          let act = 1;
          if (ret <= -0.5) act = 0;
          else if (ret >= 0.5 && (!avg20 || Number(volRaw) >= 0.9 * avg20)) act = 2;
          row.actual = act;
          row.verifiedAt = stampFn(nowMs);
          changed = true;
        }
      }
    }

    const todayLock = enableScenarioLock ? (nextLocks.find((x) => x.date === ses.today) || null) : null;
    return {
      locks: nextLocks,
      changed,
      inLockWindow,
      isTradingDayToday,
      calendarConfirmed,
      targetDate,
      todayLock,
      lockBlockedReason,
      session: ses,
    };
  }

  function logisticUnitCdf(z) {
    const t = Math.max(-35, Math.min(35, z * Math.PI / Math.sqrt(3)));
    return 1 / (1 + Math.exp(-t));
  }

  function deriveScenarioFeaturesV2(baseValues = {}, ctx = {}) {
    const out = { ...baseValues };
    const finiteOrNull = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
    const txn = finiteOrNull(out.txNight);
    const txs = finiteOrNull(out.txSpreadSpot);
    const sox = finiteOrNull(out.soxRet);
    const adr = finiteOrNull(out.adrGap);
    const rv = finiteOrNull(out.realVol20);
    const vr = finiteOrNull(out.volRatioPrev);
    const rvSafe = rv != null ? Math.max(0.5, rv) : null;

    out.absTxNight = txn != null ? Math.abs(txn) : null;
    out.absTxSpreadSpot = txs != null ? Math.abs(txs) : null;
    out.absSoxRet = sox != null ? Math.abs(sox) : null;
    out.absAdrGap = adr != null ? Math.abs(adr) : null;
    out.txNightOverVol = (txn != null && rvSafe != null) ? (txn / rvSafe) : null;
    out.absTxNightOverVol = (txn != null && rvSafe != null) ? (Math.abs(txn) / rvSafe) : null;
    out.upGapVolInt = (txn != null && vr != null) ? (Math.max(0, txn) * vr) : null;

    const targetDate = ctx.targetDate || null;
    const prevTwDate = ctx.prevTwDate || null;
    if (targetDate && prevTwDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) && /^\d{4}-\d{2}-\d{2}$/.test(prevTwDate)) {
      const tdMs = Date.parse(targetDate + 'T00:00:00Z');
      const pdMs = Date.parse(prevTwDate + 'T00:00:00Z');
      const td = new Date(tdMs);
      const yr = td.getUTCFullYear();
      const mo = td.getUTCMonth() + 1;
      const tw3 = thirdWednesdayYmd(yr, mo);
      const diffDays = (Date.parse(tw3 + 'T00:00:00Z') - tdMs) / 86400000;
      out.gapDays = (tdMs - pdMs) / 86400000;
      out.isMon = td.getUTCDay() === 1 ? 1 : 0;
      out.settleDay = targetDate === tw3 ? 1 : 0;
      out.settleWeek = (diffDays >= 0 && diffDays <= 2) ? 1 : 0;
    } else {
      out.gapDays = finiteOrNull(out.gapDays);
      out.isMon = finiteOrNull(out.isMon);
      out.settleDay = finiteOrNull(out.settleDay);
      out.settleWeek = finiteOrNull(out.settleWeek);
    }

    const bars = Array.isArray(ctx.taiexCompletedBars) ? ctx.taiexCompletedBars : null;
    if (bars && bars.length >= 26) {
      const slice = bars.slice(-26);
      const c26 = slice.map((b) => Number(b[4]));
      const v26 = slice.map((b) => Number(b[5] || 0));
      const r25 = [];
      for (let i = 1; i < c26.length; i++) {
        r25.push(c26[i - 1] > 0 ? (c26[i] / c26[i - 1] - 1) * 100 : 0);
      }
      const a20Prev = v26.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
      const v5Mean = v26.slice(-5).reduce((a, b) => a + b, 0) / 5;
      out.vol5Ratio = a20Prev > 0 ? (v5Mean / a20Prev) : null;
      const r5Last = r25.slice(-5);
      const rv5 = Math.sqrt(r5Last.reduce((a, x) => a + x * x, 0) / 5);
      out.rvRatio = rvSafe != null ? (rv5 / rvSafe) : null;
    } else {
      out.vol5Ratio = finiteOrNull(out.vol5Ratio);
      out.rvRatio = finiteOrNull(out.rvRatio);
    }
    out.logVolRatioPrev = (vr != null && vr > 0) ? Math.log(vr) : null;

    const nvr = finiteOrNull(ctx.nightVolRatio != null ? ctx.nightVolRatio : out.nightVolRatio);
    out.nightVolRatio = nvr;
    out.upGapNightVol = (txn != null && nvr != null) ? (Math.max(0, txn) * nvr) : null;
    return out;
  }

  function predictScenarioV2(values, modelV2, extraShrink = 0) {
    const muKeys = modelV2.muKeys;
    const sigKeys = modelV2.sigKeys;
    const h2Keys = modelV2.h2Keys;

    const encode = (keys, mu, sd, active) => keys.map((k, j) => {
      if (!active[j]) return 0;
      const v = values[k];
      if (v == null || !Number.isFinite(Number(v))) return 0;
      const s = (sd[j] && sd[j] > 1e-12) ? sd[j] : 1;
      return Math.max(-5, Math.min(5, (Number(v) - mu[j]) / s));
    });

    const x = encode(muKeys, modelV2.mu, modelV2.sd, modelV2.active);
    const z = encode(sigKeys, modelV2.smu, modelV2.ssd, modelV2.sact);
    const xh2 = encode(h2Keys, modelV2.h2mu, modelV2.h2sd, modelV2.h2act);

    const bmu = modelV2.bmu;
    let m = bmu[bmu.length - 1];
    for (let j = 0; j < muKeys.length; j++) m += x[j] * bmu[j];

    const bsg = modelV2.bsg;
    let logSig = bsg[bsg.length - 1];
    for (let j = 0; j < sigKeys.length; j++) logSig += z[j] * bsg[j];
    const s = Math.max(0.05, Math.exp(logSig) * modelV2.sc);

    const p0 = Math.min(1, Math.max(1e-4, logisticUnitCdf((-0.5 - m) / s)));
    const p2raw = Math.min(1, Math.max(1e-4, 1 - logisticUnitCdf((0.5 - m) / s)));

    let sH2 = modelV2.h2b;
    for (let j = 0; j < h2Keys.length; j++) sH2 += xh2[j] * modelV2.h2w[j];
    sH2 = Math.max(-35, Math.min(35, sH2));
    const ph = 1 / (1 + Math.exp(-sH2));

    const pAdv = p2raw * ph;
    const pRng = Math.max(1e-4, 1 - p0 - pAdv);
    const rawTot = p0 + pRng + pAdv;
    const raw = [p0 / rawTot, pRng / rawTot, pAdv / rawTot];
    const pFlatRaw = Math.max(1e-4, 1 - p0 - p2raw);
    const dirTot = p0 + pFlatRaw + p2raw;
    const directionProbs = [p0 / dirTot, pFlatRaw / dirTot, p2raw / dirTot];

    let probs = raw;
    if (extraShrink > 0) {
      const alpha = Math.min(0.35, extraShrink);
      const blended = raw.map((p, k) => (1 - alpha) * p + alpha * modelV2.baseRates[k]);
      const bs = blended.reduce((a, b) => a + b, 0);
      probs = blended.map((p) => p / bs);
    }

    const imp = muKeys.map((_, j) => Math.abs(bmu[j]) + 0.02);
    const totImp = imp.reduce((a, b) => a + b, 0) || 1;
    let presImp = 0;
    let presCnt = 0;
    const missingMuKeys = [];
    const contributions = muKeys.map((key, j) => {
      const val = values[key];
      const fMeta = values.__meta?.[key] || null;
      if (val == null || !Number.isFinite(Number(val))) {
        missingMuKeys.push(key);
        return { key, value: null, z: null, effect: null, meta: fMeta };
      }
      presImp += imp[j];
      presCnt += 1;
      return {
        key,
        value: Number(val),
        z: Math.round(x[j] * 100) / 100,
        effect: Math.round(x[j] * bmu[j] * 1000) / 1000,
        meta: fMeta,
      };
    });

    const missingSigKeys = [];
    for (let j = 0; j < sigKeys.length; j++) {
      if (!modelV2.sact?.[j]) continue;
      const k = sigKeys[j];
      const v = values[k];
      if (v == null || !Number.isFinite(Number(v))) missingSigKeys.push(k);
    }
    const missingH2Keys = [];
    for (let j = 0; j < h2Keys.length; j++) {
      if (!modelV2.h2act?.[j]) continue;
      const k = h2Keys[j];
      const v = values[k];
      if (v == null || !Number.isFinite(Number(v))) missingH2Keys.push(k);
    }
    const missingKeys = [...new Set([...missingMuKeys, ...missingSigKeys, ...missingH2Keys])];

    return {
      probs,
      directionProbs,
      mu: m,
      sigma: s,
      ph,
      completeness: Math.round((presImp / totImp) * 100) / 100,
      presentCount: presCnt,
      totalCount: muKeys.length,
      missingKeys,
      missingMuKeys,
      missingSigKeys,
      missingH2Keys,
      contributions,
    };
  }

  const SENTIMENT_COMPOUND_RULES = [
    // Negation / inversion & strong macro/financial rules (weight +-2 to -3)
    [/(放棄|延後|暫緩|不會|不太可能|排除).*(降息|寬鬆)|(rule out|delay|pause|skip|no|abandon).*(rate cut|easing)/i, -3, '降息預期降溫'],
    [/(維持利率不變|按兵不動|未升息|暫停升息|結束升息|holds? rates? steady|rates? unchanged|pause.*rate hike)/i, 3, '利率持穩'],
    [/(殖利率|收益率|美債).*(飆升|大漲|走高|攀升|創高)|(treasury|bond)?\s*yields?\s*(surge|jump|spike|climb|rise)/i, -3, '殖利率走高'],
    [/(殖利率|收益率|美債).*(回落|大跌|走低|下滑)|(treasury|bond)?\s*yields?\s*(drop|fall|slide|ease|retreat)/i, 2, '殖利率回落'],
    [/出口管制|export control|實體清單|entity list|制裁|sanctions?/i, -2, '貿易/制裁'],
    [/加徵關稅|提高關稅|課徵關稅|關稅.*(加|升|提高|威脅|重課)|tariffs?.*(raise|hike|increase|impose|threat)/i, -2, '關稅風險'],
    [/取消關稅|關稅.*(取消|下調|豁免|暫緩)|放寬.*出口管制|(lift|cut|exempt|ease).*(tariff|export control)/i, 2, '貿易緩和'],
    [/地緣.*(衝突|緊張|升級)|開戰|空襲|導彈|飛彈|軍事打擊|擊斃|封鎖.*海峽|荷莫茲.*(封|關)|網路攻擊|網攻|駭客攻擊|kinetic strike|airstrike|missile|cyberattack|terrorist|killed.*cartel|retaliat/i, -2, '地緣/資安'],
    [/停火|和平協議|達成停戰|ceasefire|peace (deal|agreement)|truce/i, 2, '地緣降溫'],
    [/升息|加息|鷹派|rate hike|hawkish/i, -2, '利率偏鷹'],
    [/降息|寬鬆|降準|鴿派|rate cut|dovish|quantitative easing|\bQE\b/i, 2, '利率/流動性'],
    [/通膨.*(高於|超出|升溫|反彈|加速)|CPI.*(高於|超出|升溫)|inflation.*(hotter|above|acceler|rebound|rise)/i, -2, '通膨升溫'],
    [/通膨.*(低於|降溫|放緩|回落)|CPI.*(低於|降溫|放緩)|inflation.*(cool|slow|below|ease|moderat)/i, 2, '通膨降溫'],
    [/(營收|財報|獲利|EPS).*(優於預期|超預期|創新高|大增|成長|強勁)|(earnings|revenue|profit|sales)\s*(beat|top|surpass|surge|record)/i, 2, '財報/營收'],
    [/(營收|財報|獲利|EPS|展望).*(不如預期|低於預期|下修|衰退|虧損|警示)|miss(es|ed)?\s*(estimates|expectations)|cuts?\s*(guidance|outlook|forecast)/i, -2, '財報/展望'],
    [/油價.*(大漲|飆升|暴漲)|oil (prices? )?(surge|spike|jump)/i, -2, '油價成本'],
    [/油價.*(大跌|重挫|回落)|oil (prices? )?(plunge|drop|fall|slide)/i, 1, '油價回落'],
  ];

  const SENTIMENT_BROAD_RULES = [
    // Bullish (+1)
    [/(台股|加權|美股|那斯達克|費半|半導體|晶片|AI|輝達|台積電).*(大漲|飆漲|收漲|收高|走高|反彈|創高|新高|突破)/i, 1, '市場走強'],
    [/(大漲|飆漲|漲停|收漲|收高|反彈|創新高|買超|加碼|上調目標價|看多|利好|強勁需求)/i, 1, '動能偏多'],
    [/(加速.*研發|擴大投資|擴產|訂單滿載|深化.*計算|數據基礎設施|新晶片|算力.*(需求|擴張)|獲批|批准.*提名|通過.*法案|簽約|合作)/i, 1, 'AI/政策利多'],
    [/\b(rally|rallies|surge|surges|jump|jumps|soar|soars|advance|advances|record high|upgrade|upgrades|bullish|strong demand|accelerate r&d|expand|approves?|approved|partnership|boosts?)\b/i, 1, '市場/政策利多'],
    // Bearish (-1)
    [/(台股|加權|美股|那斯達克|費半|半導體|晶片|AI|輝達|台積電).*(大跌|重挫|收跌|收低|走低|回落|跌破|崩跌)/i, -1, '市場走弱'],
    [/(大跌|重挫|跌停|收跌|收低|崩跌|賣超|減碼|砍單|裁員|虧損|違約|停產|延遲|下調目標價|降評|衰退|滯脹|破產|調查|訴訟|罰款|監管打壓|跌破)/i, -1, '風險/走弱'],
    [/\b(plunge|plunges|slump|slumps|tumble|tumbles|sell-off|selloff|drop|drops|fall|falls|decline|declines|downgrade|downgrades|bearish|layoff|layoffs|recession|default|lawsuit|probe|warning|slowdown|ban|bans|restrict|restrictions?|attack|strike|conflict)\b/i, -1, '風險/走弱'],
  ];

  const CEREMONIAL_NEUTRAL_RE = /祝賀|致電|會見|會晤|出席|致辭|晚宴|合影|訪問|雙邊關係|congratulates?|phone call|bilateral ties|meets?|met with|attends?|ceremony|visit/i;

  function ruleSentiment(title, origTitle = '') {
    const text = [title, origTitle].filter(Boolean).join(' ').trim();
    if (!text) return { sentiment: 'neutral', reason: '一般快訊' };
    let bull = 0;
    let bear = 0;
    let bullReason = null;
    let bearReason = null;
    for (const [re, w, reason] of SENTIMENT_COMPOUND_RULES) {
      if (re.test(text)) {
        if (w > 0) {
          bull += w;
          if (!bullReason) bullReason = reason;
        } else {
          bear += -w;
          if (!bearReason) bearReason = reason;
        }
      }
    }
    for (const [re, w, reason] of SENTIMENT_BROAD_RULES) {
      if (re.test(text)) {
        if (w > 0) {
          bull += w;
          if (!bullReason) bullReason = reason;
        } else {
          bear += -w;
          if (!bearReason) bearReason = reason;
        }
      }
    }
    if (bull > bear) return { sentiment: 'bullish', reason: bullReason || '偏多訊號' };
    if (bear > bull) return { sentiment: 'bearish', reason: bearReason || '偏空訊號' };
    if (bull > 0 && bear > 0) return { sentiment: 'neutral', reason: '多空交錯' };
    if (/金價.*(大漲|創新高)|黃金.*(大漲|創新高)|gold.*(record|high|surge)/i.test(text)) {
      return { sentiment: 'neutral', reason: '避險需求' };
    }
    if (CEREMONIAL_NEUTRAL_RE.test(text)) return { sentiment: 'neutral', reason: '外交/人事' };
    return { sentiment: 'neutral', reason: '一般快訊' };
  }

  function summarizeScenarioSignal(pred, values = {}) {
    const dp = Array.isArray(pred?.directionProbs) && pred.directionProbs.length === 3
      ? pred.directionProbs
      : (Array.isArray(pred?.probs) && pred.probs.length === 3 ? pred.probs : [1 / 3, 1 / 3, 1 / 3]);
    const [pDown, pFlat, pUp] = dp;
    const ph = pred?.ph != null && Number.isFinite(Number(pred.ph)) ? Number(pred.ph) : null;
    const rv20 = values?.realVol20 != null && Number.isFinite(Number(values.realVol20)) ? Number(values.realVol20) : null;
    let label = '區間震盪為主';
    let tone = 'neu';
    if (pUp >= 0.65 && (ph == null || ph >= 0.65)) {
      label = '明確偏多（量能配合）';
      tone = 'bull';
    } else if (pUp >= 0.50 && (pUp - pDown) >= 0.20) {
      label = (ph != null && ph < 0.70) ? '偏多・待補量' : '偏多訊號';
      tone = 'bull';
    } else if (pDown >= 0.60) {
      label = '明確偏空';
      tone = 'bear';
    } else if (pDown >= 0.45 && (pDown - pUp) >= 0.20) {
      label = '偏空警戒';
      tone = 'bear';
    } else if (Math.abs(pUp - pDown) < 0.15 || (rv20 != null && rv20 >= 3.0 && Math.max(pUp, pDown) < 0.50)) {
      label = '高波動分歧（建議降槓桿）';
      tone = 'neu';
    }
    return {
      label,
      tone,
      downPct: Math.round(pDown * 1000) / 10,
      flatPct: Math.round(pFlat * 1000) / 10,
      upPct: Math.round(pUp * 1000) / 10,
      phPct: ph != null ? Math.round(ph * 1000) / 10 : null,
    };
  }

  return {
    tpParts,
    tpDateStr,
    dateStrInTimeZone,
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
    parseTwDateTimeMs,
    computeEtfPremium,
    computePortfolioExposure,
    normalizeDataDate,
    normalizeTimestampMs,
    createSourceRecord,
    shouldAcceptMarketUpdate,
    computeVolRatioPrev,
    computeAdrGap,
    evaluateScenarioLockState,
    deriveScenarioFeaturesV2,
    predictScenarioV2,
    summarizeScenarioSignal,
    ruleSentiment,
  };
});
