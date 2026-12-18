/**
 * Taiwan Stock Dashboard — Read-Only Cloudflare Worker Relay
 * Zero dependencies. Safe to paste directly into Cloudflare Workers Dashboard.
 * Whitelisted public market endpoints only; zero private holdings or arbitrary proxy.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const FINMIND_DATASETS = new Set([
  'TaiwanStockPrice',
  'USStockPrice',
  'TaiwanFuturesDaily',
  'TaiwanStockInstitutionalInvestorsBuySell',
  'TaiwanStockTotalInstitutionalInvestors',
  'TaiwanFuturesInstitutionalInvestors',
  'TaiwanStockTotalMarginPurchaseShortSale',
  'TaiwanStockDividend',
]);

function isWorkersDevHost(urlOrHost) {
  try {
    const host = typeof urlOrHost === 'string'
      ? (urlOrHost.includes('://') ? new URL(urlOrHost).hostname : urlOrHost)
      : (urlOrHost?.hostname || '');
    return String(host).toLowerCase().endsWith('.workers.dev');
  } catch (e) {
    return false;
  }
}

function stableKvKey(prefix, raw) {
  const s = String(raw || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  const slug = s.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 64);
  return `${prefix}${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}:${slug}`;
}

function dateStrInTimeZone(ms = Date.now(), timeZone = 'Asia/Taipei') {
  const tMs = Number(ms);
  if (!Number.isFinite(tMs)) return null;
  const tz = String(timeZone || 'Asia/Taipei').trim() || 'Asia/Taipei';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(tMs));
  } catch (e) {
    return tpNowParts(tMs).date;
  }
}

function jsonResp(data, status = 200, maxAge = 0, extraHeaders = {}) {
  const headers = {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': maxAge > 0 ? `public, max-age=${maxAge}` : 'no-store',
    ...extraHeaders,
  };
  return new Response(JSON.stringify(data), { status, headers });
}

function isCacheablePayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.ok === false || payload.error) return false;
  if (payload.status === 'error' || payload.status === 'unavailable') return false;
  return true;
}

function tpNowParts(ms = Date.now()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const mp = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  const hour = Number(mp.hour) % 24;
  return {
    year: Number(mp.year),
    month: Number(mp.month),
    day: Number(mp.day),
    hour,
    minute: Number(mp.minute),
    second: Number(mp.second),
    date: `${mp.year}-${mp.month}-${mp.day}`,
    stamp: `${mp.year}-${mp.month}-${mp.day} ${String(hour).padStart(2, '0')}:${mp.minute}:${mp.second}`,
  };
}

function addDaysYmd(ymdStr, delta) {
  const [y, m, d] = ymdStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

// Official TWSE holiday schedule (2025-2027, 71 dates synced with data/tw_calendar.json) for TAIFEX expiry deferral
const TW_HOLIDAYS = new Set([
  '2025-01-01','2025-01-23','2025-01-24','2025-01-27','2025-01-28','2025-01-29','2025-01-30','2025-01-31',
  '2025-02-28','2025-04-03','2025-04-04','2025-05-01','2025-05-30','2025-05-31','2025-09-28','2025-09-29',
  '2025-10-06','2025-10-10','2025-10-24','2025-10-25','2025-12-25',
  '2026-01-01','2026-02-12','2026-02-13','2026-02-15','2026-02-16','2026-02-17','2026-02-18','2026-02-19','2026-02-20',
  '2026-02-27','2026-02-28','2026-04-03','2026-04-04','2026-04-05','2026-04-06','2026-05-01','2026-06-19','2026-09-25',
  '2026-09-28','2026-10-09','2026-10-10','2026-10-25','2026-10-26','2026-12-25',
  '2027-01-01','2027-02-02','2027-02-03','2027-02-04','2027-02-05','2027-02-06','2027-02-07','2027-02-08','2027-02-09',
  '2027-02-10','2027-02-28','2027-03-01','2027-04-04','2027-04-05','2027-04-06','2027-04-30','2027-05-01','2027-06-09',
  '2027-09-15','2027-09-28','2027-10-10','2027-10-11','2027-10-25','2027-12-24','2027-12-25','2027-12-31',
]);

const TW_CALENDAR = {
  coveredYears: [2025, 2026, 2027],
  holidays: Object.fromEntries([...TW_HOLIDAYS].map(d => [d, 'TWSE休市'])),
  adHocClosures: {},
  specialTradingDays: {},
};

function isTwTradingDay(ymd, cal = TW_CALENDAR) {
  const yr = Number(String(ymd || '').slice(0, 4));
  const covered = Array.isArray(cal?.coveredYears) ? cal.coveredYears.map(Number) : [];
  if (!cal || !covered.includes(yr)) return null;
  if (cal.adHocClosures && Object.prototype.hasOwnProperty.call(cal.adHocClosures, ymd)) return false;
  if (cal.specialTradingDays && Object.prototype.hasOwnProperty.call(cal.specialTradingDays, ymd)) return true;
  if (cal.holidays && Object.prototype.hasOwnProperty.call(cal.holidays, ymd)) return false;
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6;
}

function nearContract(ms = Date.now(), cal = TW_CALENDAR) {
  const tp = tpNowParts(ms);
  let y = tp.year;
  let m = tp.month;
  const expiryYmd = (yy, mm) => {
    let dt = new Date(Date.UTC(yy, mm - 1, 1));
    let cnt = 0;
    while (true) {
      if (dt.getUTCDay() === 3 && ++cnt === 3) break;
      dt = new Date(dt.getTime() + 864e5);
    }
    let ymd = dt.toISOString().slice(0, 10);
    for (let i = 0; i < 45; i++) {
      const st = isTwTradingDay(ymd, cal);
      const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay();
      if (st === true || (st === null && dow !== 0 && dow !== 6)) break;
      ymd = addDaysYmd(ymd, 1);
    }
    return ymd;
  };
  let expYmd = expiryYmd(y, m);
  const [ey, em, ed] = expYmd.split('-').map(Number);
  const tpUtc = Date.UTC(tp.year, tp.month - 1, tp.day, tp.hour, tp.minute);
  if (tpUtc > Date.UTC(ey, em - 1, ed, 13, 30)) {
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    expYmd = expiryYmd(y, m);
  }
  const taifexCode = 'ABCDEFGHIJKL'[m - 1];
  const tvMonth = ['F', 'G', 'H', 'J', 'K', 'M', 'N', 'Q', 'U', 'V', 'X', 'Z'][m - 1];
  const covered = Array.isArray(cal?.coveredYears) ? cal.coveredYears.map(Number) : [];
  const expYear = Number(expYmd.slice(0, 4));
  const calendarConfirmed = covered.includes(y) && covered.includes(expYear);
  return {
    y,
    m,
    ym: `${y}${String(m).padStart(2, '0')}`,
    expiry: expYmd,
    lastTradingDate: expYmd,
    taifexCode,
    taifexSym: `TXF${taifexCode}${String(y).slice(-1)}`,
    tvMonth,
    calendarConfirmed,
    expiryStatus: calendarConfirmed ? 'confirmed' : 'unconfirmed',
    expiryNote: calendarConfirmed ? null : '該年份未涵蓋於官方休市行事曆，到期日待確認',
  };
}

function twNum(v) {
  if (v == null || v === '' || v === '-' || v === '--' || v === '---') return null;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function decodeXml(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 10000, retryOpts = {}) {
  const maxRetries = Math.min(1, Math.max(0, Number(retryOpts.retries || 0)));
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const ctl = new AbortController();
    const id = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...opts,
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, text/plain, */*',
          ...(opts.headers || {}),
        },
        signal: ctl.signal,
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.httpStatus = res.status;
        // Read small body snippet if useful without holding stream open
        try {
          err.responseText = await res.text();
        } catch (e) {}
        // Retry ONLY on 5xx; never retry 400/402/403/404/429
        if (attempt < maxRetries && res.status >= 500 && res.status < 600) {
          await new Promise(r => setTimeout(r, 250));
          continue;
        }
        throw err;
      }
      return res;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        err.code = 'TIMEOUT';
        if (!err.httpStatus) err.httpStatus = 504;
      }
      if (attempt < maxRetries && (!err.httpStatus || err.httpStatus >= 500)) {
        await new Promise(r => setTimeout(r, 250));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(id);
    }
  }
}



async function fetchFjTextWithFallback() {
  try {
    const text = await fetchWithTimeout('https://www.financialjuice.com/feed.ashx?xy=rss', {}, 7000).then(r => r.text());
    return { text, usedFallback: false };
  } catch (err) {
    const text = await fetchWithTimeout(
      'https://r.jina.ai/https://www.financialjuice.com/feed.ashx?xy=rss',
      { headers: { 'X-Return-Format': 'text' } },
      10000,
    ).then(r => r.text());
    return { text, usedFallback: true, primaryError: err?.message || 'fj_direct_failed' };
  }
}

async function handleFlash() {
  const fetchedAt = new Date().toISOString();
  const errors = {};
  const [jinRes, fjRes] = await Promise.allSettled([
    fetchWithTimeout(`https://www.jin10.com/flash_newest.js?_=${Date.now()}`, {
      headers: { Referer: 'https://www.jin10.com/' },
    }, 8000).then(r => r.text()),
    fetchFjTextWithFallback(),
  ]);

  const jin = [];
  if (jinRes.status === 'fulfilled') {
    const m = jinRes.value.match(/var newest = (\[[\s\S]*\]);?\s*$/);
    if (m) {
      const rows = JSON.parse(m[1]);
      for (const r of rows) {
        const content = String((r.data && (r.data.title || r.data.content)) || '').replace(/<[^>]+>/g, '').trim();
        if (!content) continue;
        jin.push({
          id: r.id,
          time: r.time,
          content,
          important: r.important === 1,
        });
        if (jin.length >= 60) break;
      }
    } else {
      errors.jin = 'parse_failed';
    }
  } else {
    errors.jin = jinRes.reason?.message || 'fetch_failed';
  }

  const fj = [];
  let fjUsedFallback = false;
  if (fjRes.status === 'fulfilled') {
    fjUsedFallback = Boolean(fjRes.value?.usedFallback);
    if (fjUsedFallback) errors.fjPrimary = fjRes.value.primaryError;
    for (const m of String(fjRes.value?.text || '').matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const item = m[1];
      const title = decodeXml(item.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '').replace(/^FinancialJuice:\s*/i, '');
      const link = decodeXml(item.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '');
      const pubDate = (item.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '').trim();
      if (!title || !link.startsWith('http') || !pubDate) continue;
      fj.push({ title, link, pubDate });
      if (fj.length >= 20) break;
    }
  } else {
    errors.fj = fjRes.reason?.message || 'fetch_failed';
  }

  const bothFailed = Boolean(errors.jin && errors.fj);
  const partialFailed = Boolean(errors.jin || errors.fj || fjUsedFallback);
  const status = bothFailed ? 'error' : (partialFailed ? 'degraded' : 'ok');
  const sourceTier = bothFailed ? 'unavailable' : (partialFailed ? 'fallback' : 'primary');
  let latestMs = null;
  for (const x of jin) {
    const ms = Date.parse(String(x.time || '').replace(' ', 'T') + '+08:00');
    if (Number.isFinite(ms) && (latestMs == null || ms > latestMs)) latestMs = ms;
  }
  for (const x of fj) {
    const ms = Date.parse(x.pubDate);
    if (Number.isFinite(ms) && (latestMs == null || ms > latestMs)) latestMs = ms;
  }
  const errMsg = bothFailed
    ? `金十(${errors.jin}); FinancialJuice(${errors.fj})`
    : (errors.jin || errors.fj || (fjUsedFallback ? errors.fjPrimary : null) || null);

  return {
    ok: !bothFailed,
    at: tpNowParts().stamp,
    fetchedAt,
    marketTimestamp: latestMs,
    dataDate: latestMs != null ? dateStrInTimeZone(latestMs, 'Asia/Taipei') : tpNowParts().date,
    marketTimeZone: 'Asia/Taipei',
    source: '金十數據 + FinancialJuice RSS',
    fallbackSource: fjUsedFallback ? 'r.jina.ai RSS' : null,
    sourceTier,
    status,
    error: errMsg,
    jin,
    fj,
    errors,
  };
}

function fmtDateYmd(raw) {
  const s = String(raw || '').trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return null;
}

function resample1mTo5m(points, dec = 2) {
  const roundDec = v => {
    const f = 10 ** dec;
    return Math.round(v * f) / f;
  };
  const buckets = new Map();
  for (const [ts, o, h, l, c, v] of points) {
    if (!Number.isFinite(ts) || c == null) continue;
    const bSec = Math.floor((ts + 28800) / 300) * 300 - 28800;
    const cur = buckets.get(bSec);
    if (!cur) {
      buckets.set(bSec, [bSec, roundDec(o), roundDec(h), roundDec(l), roundDec(c), Math.round(v || 0)]);
    } else {
      cur[2] = roundDec(Math.max(cur[2], h));
      cur[3] = roundDec(Math.min(cur[3], l));
      cur[4] = roundDec(c);
      cur[5] += Math.round(v || 0);
    }
  }
  return [...buckets.values()].sort((a, b) => a[0] - b[0]);
}

async function fetchTaifex1mSession(symbolId, isNight) {
  const res = await fetchWithTimeout('https://mis.taifex.com.tw/futures/api/getChartData1M', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://mis.taifex.com.tw',
      Referer: 'https://mis.taifex.com.tw/futures/',
    },
    body: JSON.stringify({ SymbolID: symbolId }),
  }, 8000);
  const j = await res.json();
  const rd = j?.RtData || {};
  const ticks = rd.Ticks || [];
  if (!ticks.length) return [];
  const tp = tpNowParts();
  const cDate = fmtDateYmd(rd.Quote?.CDate) || tp.date;
  let startDay = cDate;
  let nextDay = addDaysYmd(cDate, 1);
  if (isNight && tp.hour < 6 && cDate === tp.date) {
    nextDay = cDate;
    startDay = addDaysYmd(cDate, -1);
  }
  const out = [];
  for (const row of ticks) {
    const tStr = String(row[0] || '').trim().padStart(6, '0');
    if (tStr.length !== 6) continue;
    const hh = Number(tStr.slice(0, 2));
    const mm = tStr.slice(2, 4);
    const ss = tStr.slice(4, 6);
    const dStr = isNight ? (hh < 6 ? nextDay : startDay) : cDate;
    const tsMs = Date.parse(`${dStr}T${String(hh).padStart(2, '0')}:${mm}:${ss}+08:00`);
    const o = twNum(row[1]), h = twNum(row[2]), l = twNum(row[3]), c = twNum(row[4]), v = twNum(row[5]) ?? 0;
    if (Number.isFinite(tsMs) && c != null) {
      out.push([Math.round(tsMs / 1000), o ?? c, h ?? c, l ?? c, c, v]);
    }
  }
  return resample1mTo5m(out, 0);
}

async function handleKline5m(code, tv, contractParam) {
  const fetchedAt = new Date().toISOString();

  if (code === 'TX') {
    const baseSym = contractParam || nearContract().taifexSym;
    let misErr = null;
    try {
      const [dayRes, nightRes] = await Promise.allSettled([
        fetchTaifex1mSession(`${baseSym}-F`, false),
        fetchTaifex1mSession(`${baseSym}-M`, true),
      ]);
      const merged = new Map();
      if (dayRes.status === 'fulfilled') {
        for (const b of dayRes.value) merged.set(b[0], b);
      } else {
        misErr = dayRes.reason?.message || 'day_failed';
      }
      if (nightRes.status === 'fulfilled') {
        for (const b of nightRes.value) merged.set(b[0], b);
      } else if (!misErr) {
        misErr = nightRes.reason?.message || 'night_failed';
      }
      const bars = [...merged.values()].sort((a, b) => a[0] - b[0]);
      if (bars.length) {
        const lastMs = bars[bars.length - 1][0] * 1000;
        return {
          ok: true,
          code: 'TX',
          source: '期交所 MIS 即時 5分K',
          fallbackSource: null,
          sourceTier: 'primary',
          status: 'ok',
          ohlcMode: 'ohlc',
          completeness: 'complete',
          marketTimeZone: 'Asia/Taipei',
          marketTimestamp: lastMs,
          dataDate: dateStrInTimeZone(lastMs, 'Asia/Taipei'),
          fetchedAt,
          error: null,
          bars,
        };
      }
      if (!misErr) misErr = '期交所 MIS 無有效 5分K 資料';
    } catch (e) {
      misErr = e?.message || 'taifex_mis_failed';
    }
    // Fallback when TAIFEX MIS blocks Cloudflare edge IPs (HTTP 520): Cnyes live TXF 5m history
    try {
      const cRes = await fetchWithTimeout(
        'https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=TWF:TXF:FUTURES&resolution=5&quote=1',
        { headers: { Referer: 'https://www.cnyes.com/' } },
        8000,
      );
      const cj = await cRes.json();
      const d = cj?.data || {};
      const ts = d.t || [], os = d.o || [], hs = d.h || [], ls = d.l || [], cs = d.c || [], vs = d.v || [];
      const cBars = [];
      for (let i = 0; i < ts.length; i++) {
        const t = ts[i], c = cs[i];
        if (t == null || c == null || !Number.isFinite(c)) continue;
        cBars.push([
          Math.round(t),
          Math.round(os[i] ?? c),
          Math.round(hs[i] ?? c),
          Math.round(ls[i] ?? c),
          Math.round(c),
          Math.round(vs[i] ?? 0),
        ]);
      }
      cBars.sort((a, b) => a[0] - b[0]);
      const lastMs = cBars.length ? cBars[cBars.length - 1][0] * 1000 : null;
      return {
        ok: cBars.length > 0,
        code: 'TX',
        source: '鉅亨網 台指期即時 5分K',
        primarySource: '期交所 MIS 即時 5分K',
        fallbackSource: '鉅亨網 台指期即時 5分K',
        sourceTier: cBars.length ? 'fallback' : 'unavailable',
        status: cBars.length ? 'degraded' : 'unavailable',
        ohlcMode: 'ohlc',
        completeness: 'complete',
        marketTimeZone: 'Asia/Taipei',
        marketTimestamp: lastMs,
        dataDate: lastMs != null ? dateStrInTimeZone(lastMs, 'Asia/Taipei') : null,
        fetchedAt,
        error: misErr,
        bars: cBars,
      };
    } catch (cErr) {
      return {
        ok: false,
        code: 'TX',
        source: '期交所 MIS 即時 5分K',
        fallbackSource: '鉅亨網 台指期即時 5分K',
        sourceTier: 'unavailable',
        status: 'unavailable',
        ohlcMode: 'ohlc',
        completeness: 'complete',
        marketTimeZone: 'Asia/Taipei',
        marketTimestamp: null,
        dataDate: null,
        fetchedAt,
        error: `${misErr}; ${cErr?.message || 'cnyes_failed'}`,
        bars: [],
      };
    }
  }

  if (code === 'TPEX') {
    // Primary: Cnyes OTC01 true 5-minute OHLC bars (never fabricate OHLC from close-only ticks)
    let cnyesErr = null;
    try {
      const cRes = await fetchWithTimeout(
        'https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=TWS:OTC01:INDEX&resolution=5&quote=1',
        { headers: { Referer: 'https://www.cnyes.com/' } },
        8000,
      );
      const cj = await cRes.json();
      const d = cj?.data || {};
      const ts = d.t || [], os = d.o || [], hs = d.h || [], ls = d.l || [], cs = d.c || [], vs = d.v || [];
      const ohlcBars = [];
      for (let i = 0; i < ts.length; i++) {
        const t = ts[i], o = os[i], h = hs[i], l = ls[i], c = cs[i];
        if (t == null || o == null || h == null || l == null || c == null) continue;
        if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
        ohlcBars.push([
          Math.round(t),
          Math.round(o * 100) / 100,
          Math.round(h * 100) / 100,
          Math.round(l * 100) / 100,
          Math.round(c * 100) / 100,
          Math.round(vs[i] ?? 0),
        ]);
      }
      ohlcBars.sort((a, b) => a[0] - b[0]);
      if (ohlcBars.length) {
        const lastMs = ohlcBars[ohlcBars.length - 1][0] * 1000;
        return {
          ok: true,
          code: 'TPEX',
          source: '鉅亨網 櫃買指數真實 5分K',
          fallbackSource: null,
          sourceTier: 'primary',
          status: 'ok',
          ohlcMode: 'ohlc',
          completeness: 'complete',
          marketTimeZone: 'Asia/Taipei',
          marketTimestamp: lastMs,
          dataDate: dateStrInTimeZone(lastMs, 'Asia/Taipei'),
          fetchedAt,
          error: null,
          bars: ohlcBars,
        };
      }
      cnyesErr = '鉅亨網 OTC01 無有效 OHLC 資料';
    } catch (e) {
      cnyesErr = e?.message || 'cnyes_otc_failed';
    }

    try {
      const res = await fetchWithTimeout('https://mis.twse.com.tw/stock/api/getChartOhlcStatis.jsp?ex=otc&ch=o00.tw&fqy=1', {
        headers: { Referer: 'https://mis.twse.com.tw/stock/index.jsp' },
      }, 8000);
      const j = await res.json();
      const arr = j?.ohlcArray || [];
      const buckets = new Map();
      for (const r of arr) {
        const tMs = Number(r.t);
        const c = twNum(r.c);
        const s = twNum(r.s) ?? 0;
        if (!Number.isFinite(tMs) || c == null) continue;
        const tsSec = Math.round(tMs / 1000);
        const bSec = Math.floor((tsSec + 28800) / 300) * 300 - 28800;
        const prev = buckets.get(bSec);
        const rc = Math.round(c * 100) / 100;
        if (!prev) buckets.set(bSec, [bSec, null, null, null, rc, Math.round(s)]);
        else { prev[4] = rc; prev[5] += Math.round(s); }
      }
      const bars = [...buckets.values()].sort((a, b) => a[0] - b[0]);
      const lastMs = bars.length ? bars[bars.length - 1][0] * 1000 : null;
      return {
        ok: bars.length > 0,
        code: 'TPEX',
        source: '證交所 MIS 櫃買分時（僅收盤價，非完整 OHLC）',
        primarySource: '鉅亨網 櫃買指數真實 5分K',
        fallbackSource: '證交所 MIS（僅收盤價）',
        sourceTier: bars.length ? 'fallback' : 'unavailable',
        status: bars.length ? 'degraded' : 'unavailable',
        ohlcMode: 'close-only',
        completeness: 'close-only',
        marketTimeZone: 'Asia/Taipei',
        marketTimestamp: lastMs,
        dataDate: lastMs != null ? dateStrInTimeZone(lastMs, 'Asia/Taipei') : null,
        fetchedAt,
        error: cnyesErr,
        bars,
      };
    } catch (misErr) {
      return {
        ok: false,
        code: 'TPEX',
        source: '鉅亨網 櫃買指數真實 5分K',
        fallbackSource: '證交所 MIS（僅收盤價）',
        sourceTier: 'unavailable',
        status: 'unavailable',
        ohlcMode: 'close-only',
        completeness: 'close-only',
        marketTimeZone: 'Asia/Taipei',
        marketTimestamp: null,
        dataDate: null,
        fetchedAt,
        error: `${cnyesErr}; ${misErr?.message || 'mis_otc_failed'}`,
        bars: [],
      };
    }
  }

  const ymap = { TAIEX: '^TWII', USDTWD: 'TWD=X' };
  let ys = ymap[code];
  if (!ys) {
    if (tv.startsWith('TPEX:')) ys = `${code}.TWO`;
    else if (/^\d/.test(code)) ys = `${code}.TW`;
    else ys = code;
  }
  const defaultTz = (ys.endsWith('.TW') || ys.endsWith('.TWO') || ys === '^TWII' || ys === 'TWD=X')
    ? 'Asia/Taipei'
    : 'America/New_York';
  const dec = code === 'USDTWD' ? 3 : 2;
  const res = await fetchWithTimeout(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ys)}?interval=5m&range=5d`,
    {},
    8000,
    { retries: 1 },
  );
  const j = await res.json();
  const r0 = j?.chart?.result?.[0];
  if (!r0) {
    return {
      ok: false,
      code,
      source: 'Yahoo Finance 即時 5分K',
      fallbackSource: null,
      sourceTier: 'unavailable',
      status: 'unavailable',
      marketTimeZone: defaultTz,
      marketTimestamp: null,
      dataDate: null,
      fetchedAt,
      error: '無 5分K 資料',
      bars: [],
    };
  }
  const tz = r0.meta?.exchangeTimezoneName || defaultTz;
  const ts = r0.timestamp || [];
  const q = r0.indicators?.quote?.[0] || {};
  const opens = q.open || [], highs = q.high || [], lows = q.low || [], closes = q.close || [], vols = q.volume || [];
  const factor = 10 ** dec;
  const roundDec = v => Math.round(v * factor) / factor;
  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i], c = closes[i];
    if (t == null || c == null || !Number.isFinite(c)) continue;
    const o = opens[i] != null && Number.isFinite(opens[i]) ? opens[i] : c;
    const h = highs[i] != null && Number.isFinite(highs[i]) ? highs[i] : Math.max(o, c);
    const l = lows[i] != null && Number.isFinite(lows[i]) ? lows[i] : Math.min(o, c);
    const v = vols[i] != null && Number.isFinite(vols[i]) ? vols[i] : 0;
    bars.push([Math.round(t), roundDec(o), roundDec(h), roundDec(l), roundDec(c), Math.round(v)]);
  }
  const lastMs = bars.length ? bars[bars.length - 1][0] * 1000 : null;
  return {
    ok: bars.length > 0,
    code,
    source: 'Yahoo Finance 即時 5分K',
    fallbackSource: null,
    sourceTier: bars.length ? 'primary' : 'unavailable',
    status: bars.length ? 'ok' : 'unavailable',
    ohlcMode: 'ohlc',
    completeness: 'complete',
    marketTimeZone: tz,
    marketTimestamp: lastMs,
    dataDate: lastMs != null ? dateStrInTimeZone(lastMs, tz) : null,
    fetchedAt,
    error: bars.length ? null : '無有效 5分K K棒',
    bars,
  };
}

async function fetchYahooDaily(ys, dec) {
  const defaultTz = (ys.endsWith('.TW') || ys.endsWith('.TWO') || ys === '^TWII' || ys === 'TWD=X')
    ? 'Asia/Taipei'
    : 'America/New_York';
  const res = await fetchWithTimeout(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ys)}?interval=1d&range=6mo`,
    {},
    8000,
    { retries: 1 },
  );
  const j = await res.json();
  const r0 = j?.chart?.result?.[0];
  if (!r0) return { bars: [], marketTimeZone: defaultTz, marketTimestamp: null, dataDate: null };
  const tz = r0.meta?.exchangeTimezoneName || defaultTz;
  const ts = r0.timestamp || [];
  const q = r0.indicators?.quote?.[0] || {};
  const opens = q.open || [], highs = q.high || [], lows = q.low || [], closes = q.close || [], vols = q.volume || [];
  const factor = 10 ** dec;
  const roundDec = v => Math.round(v * factor) / factor;
  const byDate = new Map();
  let lastMs = null;
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i], c = closes[i];
    if (t == null || c == null || !Number.isFinite(c)) continue;
    const ms = Math.round(t * 1000);
    const ds = dateStrInTimeZone(ms, tz);
    if (!ds) continue;
    const o = opens[i] != null && Number.isFinite(opens[i]) ? opens[i] : c;
    const h = highs[i] != null && Number.isFinite(highs[i]) ? highs[i] : Math.max(o, c);
    const l = lows[i] != null && Number.isFinite(lows[i]) ? lows[i] : Math.min(o, c);
    const v = vols[i] != null && Number.isFinite(vols[i]) ? vols[i] : 0;
    byDate.set(ds, [ds, roundDec(o), roundDec(h), roundDec(l), roundDec(c), Math.round(v)]);
    if (lastMs == null || ms > lastMs) lastMs = ms;
  }
  const bars = [...byDate.values()].sort((a, b) => a[0].localeCompare(b[0])).slice(-140);
  return {
    bars,
    marketTimeZone: tz,
    marketTimestamp: lastMs,
    dataDate: bars.length ? bars[bars.length - 1][0] : null,
  };
}

async function handleDailyBars(code, tv) {
  const fetchedAt = new Date().toISOString();
  const ymap = { TAIEX: '^TWII', USDTWD: 'TWD=X' };
  let ys = ymap[code];
  if (!ys) {
    if (tv.startsWith('TPEX:')) ys = `${code}.TWO`;
    else if (/^\d/.test(code)) ys = `${code}.TW`;
    else ys = code;
  }
  const dec = code === 'USDTWD' ? 3 : 2;
  let resObj = await fetchYahooDaily(ys, dec);
  let usedTwoFallback = false;
  if (!resObj.bars.length && ys === `${code}.TW`) {
    resObj = await fetchYahooDaily(`${code}.TWO`, dec);
    usedTwoFallback = resObj.bars.length > 0;
  }
  const bars = resObj.bars || [];
  return {
    ok: bars.length > 0,
    code,
    source: 'Yahoo Finance 日K',
    fallbackSource: usedTwoFallback ? `${code}.TWO` : null,
    sourceTier: bars.length ? (usedTwoFallback ? 'fallback' : 'primary') : 'unavailable',
    status: bars.length ? (usedTwoFallback ? 'degraded' : 'ok') : 'unavailable',
    marketTimeZone: resObj.marketTimeZone,
    marketTimestamp: resObj.marketTimestamp,
    dataDate: resObj.dataDate,
    fetchedAt,
    error: bars.length ? null : '無日K資料',
    bars,
  };
}

async function handleEtfNav() {
  const fetchedAt = new Date().toISOString();
  const res = await fetchWithTimeout('https://mis.twse.com.tw/stock/data/all_etf.txt', {}, 8000, { retries: 1 });
  const data = await res.json();
  const map = {};
  let latestMs = null;
  let latestDate = null;
  for (const grp of data?.a1 || []) {
    for (const msg of grp?.msgArray || []) {
      const code = String(msg.a || '').trim();
      const nav = twNum(msg.f);
      if (!code || nav == null || !(nav > 0)) continue;
      const unitsRaw = twNum(msg.c);
      const uChgRaw = twNum(msg.d);
      const dStr = fmtDateYmd(msg.i) || String(msg.i || '').trim();
      const tStr = String(msg.j || '').trim();
      if (dStr && /^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
        if (!latestDate || dStr > latestDate) latestDate = dStr;
        if (/^\d{2}:\d{2}(?::\d{2})?$/.test(tStr)) {
          const fullT = tStr.length === 5 ? `${tStr}:00` : tStr;
          const tsMs = Date.parse(`${dStr}T${fullT}+08:00`);
          if (Number.isFinite(tsMs) && (latestMs == null || tsMs > latestMs)) latestMs = tsMs;
        }
      }
      map[code] = {
        nav,
        premiumFile: twNum(msg.g),
        tradePrice: twNum(msg.e),
        prevNav: twNum(msg.h),
        units: unitsRaw != null && unitsRaw > 0 ? Math.round(unitsRaw) : null,
        unitsChange: uChgRaw != null ? Math.round(uChgRaw) : null,
        date: dStr,
        time: tStr,
      };
    }
  }
  const count = Object.keys(map).length;
  return {
    ok: count > 0,
    source: '證交所 MIS 即時預估淨值',
    fallbackSource: null,
    sourceTier: count > 0 ? 'primary' : 'unavailable',
    status: count > 0 ? 'ok' : 'unavailable',
    marketTimeZone: 'Asia/Taipei',
    marketTimestamp: latestMs,
    dataDate: latestDate,
    fetchedAt,
    error: count > 0 ? null : 'ETF 預估淨值無資料',
    map,
  };
}

async function handleTxDay(contractParam) {
  const fetchedAt = new Date().toISOString();
  const nc = nearContract();
  const baseSym = /^[A-Z0-9]{4,8}$/.test(contractParam) ? contractParam : nc.taifexSym;
  const targetSym = `${baseSym}-F`;
  let misErr = null;
  try {
    const res = await fetchWithTimeout('https://mis.taifex.com.tw/futures/api/getQuoteList', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://mis.taifex.com.tw',
        Referer: 'https://mis.taifex.com.tw/futures/',
      },
      body: JSON.stringify({
        MarketType: '0',
        SymbolType: 'F',
        KindID: '1',
        CID: 'TXF',
        ExpireMonth: '',
        RowSize: '全部',
        PageNo: '',
        SortColumn: '',
        AscDesc: 'A',
      }),
    }, 8000);
    const j = await res.json();
    const rows = j?.RtData?.QuoteList || [];
    let row = rows.find(r => r.SymbolID === targetSym && twNum(r.CLastPrice) != null);
    if (!row) row = rows.find(r => String(r.SymbolID || '').startsWith('TXF') && String(r.SymbolID || '').endsWith('-F') && twNum(r.CLastPrice) != null);
    if (row) {
      const close = twNum(row.CLastPrice);
      const refP = twNum(row.CRefPrice);
      const chgAbs = refP != null ? Math.round((close - refP) * 100) / 100 : twNum(row.CDiff);
      const chgPct = refP && chgAbs != null ? Math.round((chgAbs / refP) * 1000000) / 10000 : twNum(row.CDiffRate);
      const rawD = fmtDateYmd(row.CDate);
      const rawT = String(row.CTime || '').trim().padStart(6, '0');
      if (rawD && rawT.length === 6) {
        const tsMs = Date.parse(`${rawD}T${rawT.slice(0, 2)}:${rawT.slice(2, 4)}:${rawT.slice(4, 6)}+08:00`);
        const vol = twNum(row.CTotalVolume);
        return {
          ok: true,
          found: true,
          close: Math.round(close * 100) / 100,
          open: twNum(row.COpenPrice) ?? Math.round(close * 100) / 100,
          high: twNum(row.CHighPrice) ?? Math.round(close * 100) / 100,
          low: twNum(row.CLowPrice) ?? Math.round(close * 100) / 100,
          volume: vol != null ? Math.round(vol) : null,
          change: chgPct,
          change_abs: chgAbs,
          ref_price: refP,
          update_time: Math.round(tsMs / 1000),
          date: rawD,
          time: `${rawT.slice(0, 2)}:${rawT.slice(2, 4)}:${rawT.slice(4, 6)}`,
          symbol: row.SymbolID,
          contract: nc.ym,
          expiry: nc.expiry,
          source: '期交所日盤（MIS）',
          fallbackSource: null,
          sourceTier: 'primary',
          status: 'ok',
          marketTimeZone: 'Asia/Taipei',
          marketTimestamp: Number.isFinite(tsMs) ? tsMs : null,
          dataDate: rawD,
          fetchedAt,
          error: null,
        };
      }
    }
    misErr = 'MIS 無符合日盤合約報價';
  } catch (err) {
    misErr = err?.message || 'taifex_mis_failed';
  }
  let oaErr = null;
  try {
    const res = await fetchWithTimeout('https://openapi.taifex.com.tw/v1/DailyMarketReportFut', {}, 10000);
    const rows = await res.json();
    const row = (Array.isArray(rows) ? rows : []).find(r =>
      String(r.Contract || '').trim() === 'TX'
      && String(r['ContractMonth(Week)'] || '').trim() === nc.ym
      && String(r.TradingSession || '').trim() === '一般'
      && twNum(r.Last) != null
    );
    if (row) {
      const close = twNum(row.Last);
      const rawD = fmtDateYmd(row.Date);
      const chgAbs = twNum(row.Change);
      const refP = chgAbs != null ? Math.round((close - chgAbs) * 100) / 100 : twNum(row.SettlementPrice);
      const chgPct = twNum(String(row['%'] || '').replace('%', ''));
      const tsMs = rawD ? Date.parse(`${rawD}T13:45:00+08:00`) : null;
      return {
        ok: true,
        found: true,
        close: Math.round(close * 100) / 100,
        open: twNum(row.Open) ?? close,
        high: twNum(row.High) ?? close,
        low: twNum(row.Low) ?? close,
        volume: twNum(row.Volume) != null ? Math.round(twNum(row.Volume)) : null,
        change: chgPct,
        change_abs: chgAbs,
        ref_price: refP,
        update_time: tsMs != null ? Math.round(tsMs / 1000) : null,
        date: rawD,
        time: '13:45:00',
        symbol: targetSym,
        contract: nc.ym,
        expiry: nc.expiry,
        source: '期交所日盤（OpenAPI）',
        primarySource: '期交所日盤（MIS）',
        fallbackSource: '期交所 OpenAPI',
        sourceTier: 'fallback',
        status: 'degraded',
        marketTimeZone: 'Asia/Taipei',
        marketTimestamp: Number.isFinite(tsMs) ? tsMs : null,
        dataDate: rawD,
        fetchedAt,
        error: misErr,
      };
    }
    oaErr = 'OpenAPI 無日盤資料';
  } catch (e) {
    oaErr = e?.message || 'taifex_openapi_failed';
  }
  return {
    ok: false,
    found: false,
    source: '期交所日盤（MIS）',
    fallbackSource: '期交所 OpenAPI',
    sourceTier: 'unavailable',
    status: 'unavailable',
    marketTimeZone: 'Asia/Taipei',
    marketTimestamp: null,
    dataDate: null,
    fetchedAt,
    error: [misErr, oaErr].filter(Boolean).join('; '),
  };
}

async function fetchTaifexForeignOiCsv() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const fmtSlash = (d) => `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
  // TAIFEX futContractsDateDown rejects non-trading queryEndDate (weekends/holidays); walk back up to 7 days.
  for (let back = 0; back <= 7; back++) {
    const endD = new Date(now.getTime() - back * 86400 * 1000);
    const wd = endD.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const startD = new Date(endD.getTime() - 7 * 86400 * 1000);
    const body = new URLSearchParams({
      queryStartDate: fmtSlash(startD),
      queryEndDate: fmtSlash(endD),
      commodityId: 'TXF',
    }).toString();
    try {
      const res = await fetchWithTimeout(
        'https://www.taifex.com.tw/cht/3/futContractsDateDown',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        },
        12000,
        { retries: 1 },
      );
      const buf = await res.arrayBuffer();
      const text = new TextDecoder('big5', { fatal: false }).decode(buf);
      if (text.trimStart().startsWith('<')) continue;
      let best = null;
      for (const line of text.split(/\r?\n/).slice(1)) {
        const cols = line.split(',').map((c) => c.trim());
        if (cols.length >= 14 && cols[1] === '臺股期貨' && cols[2].includes('外資')) {
          const date = cols[0].replace(/\//g, '-');
          const net = twNum(cols[13]);
          if (/^\d{4}-\d{2}-\d{2}$/.test(date) && net != null) {
            if (!best || date > best.date) best = { date, net: Math.round(net) };
          }
        }
      }
      if (best) return best;
    } catch {
      continue;
    }
  }
  return null;
}

async function handleForeignOi() {
  const fetchedAt = new Date().toISOString();
  let csvHit = null;
  let oaHit = null;
  let csvErr = null;
  let oaErr = null;
  await Promise.all([
    fetchTaifexForeignOiCsv().then((r) => { csvHit = r; }).catch((e) => { csvErr = String(e?.message || e); }),
    fetchWithTimeout(
      'https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate',
      {},
      12000,
      { retries: 1 },
    ).then((res) => res.json()).then((rows) => {
      for (const r of Array.isArray(rows) ? rows : []) {
        if (String(r.ContractCode || '').trim() === '臺股期貨' && String(r.Item || '').includes('外資')) {
          const date = fmtDateYmd(r.Date);
          const net = twNum(r['OpenInterest(Net)']);
          if (date && net != null) { oaHit = { date, net: Math.round(net) }; break; }
        }
      }
    }).catch((e) => { oaErr = String(e?.message || e); }),
  ]);
  const chosen = (csvHit && oaHit)
    ? (csvHit.date >= oaHit.date ? { ...csvHit, source: '期交所官網未平倉 CSV', fallbackSource: '期交所 OpenAPI 未平倉', sourceTier: 'primary' }
      : { ...oaHit, source: '期交所 OpenAPI 未平倉', fallbackSource: '期交所官網未平倉 CSV', sourceTier: 'primary' })
    : (csvHit ? { ...csvHit, source: '期交所官網未平倉 CSV', fallbackSource: null, sourceTier: 'primary' }
      : (oaHit ? { ...oaHit, source: '期交所 OpenAPI 未平倉', fallbackSource: null, sourceTier: 'fallback' } : null));
  if (chosen) {
    return {
      ok: true,
      date: chosen.date,
      net: chosen.net,
      source: chosen.source,
      fallbackSource: chosen.fallbackSource,
      sourceTier: chosen.sourceTier,
      status: 'ok',
      marketTimeZone: 'Asia/Taipei',
      marketTimestamp: null,
      dataDate: chosen.date,
      fetchedAt,
      error: null,
    };
  }
  return {
    ok: false,
    found: false,
    source: '期交所官網未平倉 CSV / OpenAPI',
    fallbackSource: null,
    sourceTier: 'unavailable',
    status: 'unavailable',
    marketTimeZone: 'Asia/Taipei',
    marketTimestamp: null,
    dataDate: null,
    fetchedAt,
    error: [csvErr, oaErr].filter(Boolean).join('; ') || '無外資未平倉資料',
  };
}

function rocDateToIso(s) {
  const clean = String(s || '').trim().replace(/\//g, '');
  const m = clean.match(/^(\d{2,3})(\d{2})(\d{2})$/);
  if (!m) return fmtDateYmd(clean);
  return `${Number(m[1]) + 1911}-${m[2]}-${m[3]}`;
}

async function handleTpexSector(ds) {
  const fetchedAt = new Date().toISOString();
  const tpexHdr = { headers: { Referer: 'https://www.tpex.org.tw/' } };
  // Try TPEX OpenAPI first (fast ~1s on Cloudflare edge; covers latest trading day)
  const [oaInstRes, oaQuoRes] = await Promise.allSettled([
    fetchWithTimeout('https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading', tpexHdr, 10000).then(r => r.json()),
    fetchWithTimeout('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes', tpexHdr, 10000).then(r => r.json()),
  ]);
  const oaInst = oaInstRes.status === 'fulfilled' && Array.isArray(oaInstRes.value) ? oaInstRes.value : [];
  const oaQuo = oaQuoRes.status === 'fulfilled' && Array.isArray(oaQuoRes.value) ? oaQuoRes.value : [];
  const shares = {}, lots = {}, close = {}, ohlcv = {};
  for (const r of oaInst) {
    if (rocDateToIso(r.Date) !== ds) continue;
    const code = String(r.SecuritiesCompanyCode || '').trim();
    if (!code) continue;
    const f = twNum(r['ForeignInvestorsInclude MainlandAreaInvestors-Difference'] ?? r['ForeignInvestorsIncludeMainlandAreaInvestors-Difference']) || 0;
    const t = twNum(r['SecuritiesInvestmentTrustCompanies-Difference']) || 0;
    const d = twNum(r['Dealers-Difference']) || 0;
    shares[code] = [f, t, d];
    lots[code] = [Math.round(f / 1000), Math.round(t / 1000), Math.round(d / 1000)];
  }
  for (const r of oaQuo) {
    if (rocDateToIso(r.Date) !== ds) continue;
    const code = String(r.SecuritiesCompanyCode || '').trim();
    const c = twNum(r.Close);
    if (!code || c == null) continue;
    close[code] = c;
    const o = twNum(r.Open) ?? c, h = twNum(r.High) ?? Math.max(o, c), l = twNum(r.Low) ?? Math.min(o, c), v = twNum(r.TradingShares);
    ohlcv[code] = [o, h, l, c, v != null ? Math.round(v) : null];
  }
  if (Object.keys(shares).length > 0 && Object.keys(close).length > 0) {
    return {
      date: ds,
      ok: true,
      source: 'tpex-openapi',
      fallbackSource: null,
      sourceTier: 'primary',
      status: 'ok',
      marketTimeZone: 'Asia/Taipei',
      marketTimestamp: null,
      dataDate: ds,
      fetchedAt,
      error: null,
      shares,
      lots,
      close,
      ohlcv,
    };
  }
  // Fallback: TPEX historical web JSON (for non-latest dates, short 5s timeout)
  const ymd = ds.replace(/-/g, '');
  const slash = ds.replace(/-/g, '/');
  const [instRes, quoRes] = await Promise.allSettled([
    fetchWithTimeout(`https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${slash}&id=&response=json`, tpexHdr, 5000).then(r => r.json()),
    fetchWithTimeout(`https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${slash}&id=&response=json`, tpexHdr, 5000).then(r => r.json()),
  ]);
  const instJson = instRes.status === 'fulfilled' ? instRes.value : null;
  const quoJson = quoRes.status === 'fulfilled' ? quoRes.value : null;
  if (instJson && String(instJson.date || '') === ymd && quoJson && String(quoJson.date || '') === ymd) {
    const wShares = {}, wLots = {}, wClose = {}, wOhlcv = {};
    for (const r of instJson.tables?.[0]?.data || []) {
      if (!Array.isArray(r) || r.length < 24) continue;
      const code = String(r[0] || '').trim();
      if (!code) continue;
      const f = twNum(r[10]) || 0, t = twNum(r[13]) || 0, d = twNum(r[22]) || 0;
      wShares[code] = [f, t, d];
      wLots[code] = [Math.round(f / 1000), Math.round(t / 1000), Math.round(d / 1000)];
    }
    for (const r of quoJson.tables?.[0]?.data || []) {
      if (!Array.isArray(r) || r.length < 9) continue;
      const code = String(r[0] || '').trim();
      const c = twNum(r[2]);
      if (!code || c == null) continue;
      wClose[code] = c;
      const o = twNum(r[4]) ?? c, h = twNum(r[5]) ?? Math.max(o, c), l = twNum(r[6]) ?? Math.min(o, c), v = twNum(r[8]);
      wOhlcv[code] = [o, h, l, c, v != null ? Math.round(v) : null];
    }
    if (Object.keys(wShares).length > 0 && Object.keys(wClose).length > 0) {
      return {
        date: ds,
        ok: true,
        source: 'tpex-www',
        primarySource: 'tpex-openapi',
        fallbackSource: 'tpex-www',
        sourceTier: 'fallback',
        status: 'degraded',
        marketTimeZone: 'Asia/Taipei',
        marketTimestamp: null,
        dataDate: ds,
        fetchedAt,
        error: 'OpenAPI 無該日資料，已切換至 tpex-www',
        shares: wShares,
        lots: wLots,
        close: wClose,
        ohlcv: wOhlcv,
      };
    }
  }
  return {
    date: ds,
    ok: false,
    source: 'tpex-none',
    fallbackSource: 'tpex-www',
    sourceTier: 'unavailable',
    status: 'unavailable',
    marketTimeZone: 'Asia/Taipei',
    marketTimestamp: null,
    dataDate: ds,
    fetchedAt,
    error: '櫃買法人與收盤資料皆不可用',
    shares: {},
    lots: {},
    close: {},
    ohlcv: {},
  };
}

async function handleYahooQuote(sym) {
  const fetchedAt = new Date().toISOString();
  const res = await fetchWithTimeout(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=5m`,
    {},
    8000,
    { retries: 1 },
  );
  const j = await res.json();
  const meta = j?.chart?.result?.[0]?.meta;
  const tz = meta?.exchangeTimezoneName
    || ((sym.endsWith('.TW') || sym.endsWith('.TWO') || sym === '^TWII' || sym === 'TWD=X') ? 'Asia/Taipei' : 'America/New_York');
  if (!meta || meta.regularMarketPrice == null) {
    return {
      ok: false,
      sym,
      price: null,
      source: 'Yahoo Finance',
      fallbackSource: null,
      sourceTier: 'unavailable',
      status: 'unavailable',
      marketTimeZone: tz,
      marketTimestamp: null,
      dataDate: null,
      fetchedAt,
      error: '無報價資料',
    };
  }
  const mMs = meta.regularMarketTime ? meta.regularMarketTime * 1000 : null;
  return {
    ok: true,
    sym,
    price: meta.regularMarketPrice,
    time: mMs,
    source: 'Yahoo Finance',
    fallbackSource: null,
    sourceTier: 'primary',
    status: 'ok',
    marketTimeZone: tz,
    marketTimestamp: mMs,
    dataDate: mMs != null ? dateStrInTimeZone(mMs, tz) : null,
    fetchedAt,
    error: null,
  };
}

async function handleCnn() {
  const fetchedAt = new Date().toISOString();
  const cnnHdr = {
    Origin: 'https://www.cnn.com',
    Referer: 'https://www.cnn.com/markets/fear-and-greed',
    Accept: 'application/json, text/plain, */*',
  };
  let rawText = null;
  let usedFallback = false;
  let primaryErr = null;
  try {
    rawText = await fetchWithTimeout('https://production.dataviz.cnn.io/index/fearandgreed/graphdata', { headers: cnnHdr }, 8000).then(r => r.text());
  } catch (e) {
    usedFallback = true;
    primaryErr = e?.message || 'cnn_direct_failed';
    rawText = await fetchWithTimeout(
      'https://r.jina.ai/https://production.dataviz.cnn.io/index/fearandgreed/graphdata',
      { headers: { 'X-Return-Format': 'text' } },
      10000,
    ).then(r => r.text());
  }
  const j = JSON.parse(rawText);
  const fg = j?.fear_and_greed;
  if (!fg || fg.score == null) {
    return {
      ok: false,
      found: false,
      source: 'CNN Fear & Greed',
      fallbackSource: usedFallback ? 'r.jina.ai' : null,
      sourceTier: 'unavailable',
      status: 'unavailable',
      marketTimeZone: 'America/New_York',
      marketTimestamp: null,
      dataDate: null,
      fetchedAt,
      error: '無有效指數',
    };
  }
  const mMs = fg.timestamp && Number.isFinite(Date.parse(fg.timestamp)) ? Date.parse(fg.timestamp) : null;
  return {
    ok: true,
    found: true,
    score: Math.round(fg.score * 100) / 100,
    rating: fg.rating || '',
    timestamp: fg.timestamp || null,
    previousClose: fg.previous_close ?? null,
    source: 'CNN Fear & Greed',
    fallbackSource: usedFallback ? 'r.jina.ai' : null,
    sourceTier: usedFallback ? 'fallback' : 'primary',
    status: usedFallback ? 'degraded' : 'ok',
    marketTimeZone: 'America/New_York',
    marketTimestamp: mMs,
    dataDate: mMs != null ? dateStrInTimeZone(mMs, 'America/New_York') : null,
    fetchedAt,
    error: primaryErr,
  };
}

async function fetchPopoTextWithFallback(code) {
  const url = `https://popostock.cc/etf/${encodeURIComponent(code)}`;
  try {
    return await fetchWithTimeout(url, {}, 7000).then(r => r.text());
  } catch (e) {
    return await fetchWithTimeout(
      `https://r.jina.ai/${url}`,
      { headers: { 'X-Return-Format': 'html' } },
      10000,
    ).then(r => r.text());
  }
}

function parsePopoActiveHtml(html, holdings) {
  if (!html || !html.includes('加減碼明細')) return null;
  const weightMp = new Map((holdings || []).map(h => [String(h.code), h.weightPct]));
  let date = null, prevDate = null;
  const mDate = html.match(/比對\s*(\d{4}-\d{2}-\d{2})\s*與\s*(\d{4}-\d{2}-\d{2})/);
  if (mDate) {
    prevDate = mDate[1];
    date = mDate[2];
  } else {
    const mSingle = html.match(/資料日\s*(\d{4}-\d{2}-\d{2})/);
    if (mSingle) date = mSingle[1];
  }
  let summary = '';
  const mSum = html.match(/\d{1,2}\/\d{1,2}\s*與前一次揭露相比[\s\S]{0,600}?(?=<\/p>|<div)/);
  if (mSum) summary = mSum[0].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const changes = [];
  const tblM = html.match(/加減碼明細[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/);
  if (tblM) {
    for (const tr of tblM[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
      const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1]);
      if (tds.length < 4) continue;
      const action = tds[0].replace(/<[^>]+>/g, '').trim();
      const cCode = (tds[1].match(/<small[^>]*>([^<]+)<\/small>/)?.[1] || '').trim();
      const cName = tds[1].replace(/<small[\s\S]*?<\/small>/g, '').replace(/<[^>]+>/g, '').trim();
      const lotsChgStr = tds[2].replace(/<[^>]+>/g, '').replace(/[,\s張+]/g, '').replace(/−/g, '-');
      const lotsAfterStr = tds[3].replace(/<[^>]+>/g, '').replace(/[,\s張]/g, '');
      const lotsChange = twNum(lotsChgStr);
      const lotsAfter = twNum(lotsAfterStr);
      if (!cCode || lotsChange == null) continue;
      changes.push({
        action,
        code: cCode,
        name: cName || cCode,
        lotsChange: Math.round(lotsChange),
        lotsAfter: lotsAfter != null ? Math.round(lotsAfter) : 0,
        weightPct: weightMp.get(cCode) ?? null,
      });
    }
  }
  if (!date && !changes.length) return null;
  return { date, prevDate, changes, summary };
}

async function handleEtfDetail(url) {
  const raw = (url.searchParams.get('codes') || '0050,0052,00631L,00632R,00642U,00685L,00935,00981A,00403A').trim();
  const codes = [...new Set(raw.split(',').map(s => s.trim().toUpperCase()).filter(c => /^[A-Z0-9]{4,8}$/.test(c)))].slice(0, 15);
  const tpToday = tpNowParts().date;
  const map = {};
  await Promise.allSettled(codes.map(async code => {
    const j = await fetchWithTimeout(`https://etfinfo.tw/api/etf/${encodeURIComponent(code)}`, {}, 8000).then(r => r.json());
    const info = j?.info || {}, lm = j?.latestMarket || {}, hObj = j?.holdings || {};
    const rawH = Array.isArray(hObj.holdings) ? hObj.holdings : (Array.isArray(hObj.stocks) ? hObj.stocks : []);
    const holdings = rawH.slice(0, 30).map(h => ({
      code: String(h.code || '').trim(),
      name: String(h.name || '').trim(),
      weightPct: twNum(h.weight),
      shares: twNum(h.shares) != null ? Math.round(twNum(h.shares)) : null,
      unit: h.unit || '股',
    }));
    const sortedWeights = rawH.map(h => twNum(h.weight) || 0).sort((a, b) => b - a);
    const top10 = sortedWeights.length ? Math.round(sortedWeights.slice(0, 10).reduce((a, b) => a + b, 0) * 100) / 100 : null;
    const tsmc = rawH.find(h => String(h.code || '').trim() === '2330');
    const industries = (hObj.industries || []).map(x => ({ name: x.name, weightPct: twNum(x.weight) })).filter(x => x.weightPct != null);
    const dividends = (j?.dividends || [])
      .filter(d => d.exDate && d.amount != null)
      .map(d => ({ exDate: d.exDate, amount: twNum(d.amount), payDate: d.paymentDate || null }))
      .sort((a, b) => String(b.exDate).localeCompare(String(a.exDate)))
      .slice(0, 12);
    const futDiv = dividends.filter(d => d.exDate >= tpToday).sort((a, b) => a.exDate.localeCompare(b.exDate))[0];
    let active = null;
    if (code.endsWith('A')) {
      try {
        const popoHtml = await fetchPopoTextWithFallback(code);
        active = parsePopoActiveHtml(popoHtml, holdings);
      } catch (e) {}
    }
    map[code] = {
      code,
      issuer: info.issuer || null,
      listingDate: info.launchDate || null,
      benchmark: info.trackingIndex && info.trackingIndex !== '不適用' ? info.trackingIndex : null,
      managementFeePct: twNum(info.managementFee),
      custodyFeePct: twNum(info.custodyFee),
      distributionFrequency: info.dividendFrequency === 'quarterly' ? '季配' : (info.dividendFrequency === 'semiannual' ? '半年配' : (info.dividendFrequency === 'monthly' ? '月配' : (info.dividendFrequency === 'annual' ? '年配' : null))),
      holdingsDate: hObj.snapshotDate || lm.date || null,
      holdingsCount: rawH.length || holdings.length,
      top10WeightPct: top10,
      tsmcWeightPct: tsmc ? twNum(tsmc.weight) : null,
      holdings,
      industries,
      aumYi: twNum(lm.aum) != null ? Math.round(twNum(lm.aum) / 1e7) / 10 : null,
      beneficiariesWan: twNum(lm.beneficiaries) != null ? Math.round(twNum(lm.beneficiaries) / 1e3) / 10 : null,
      dividends,
      nextExDate: futDiv?.exDate || null,
      ...(active ? { active } : {}),
    };
  }));
  const okCount = Object.keys(map).length;
  return {
    ok: okCount > 0,
    source: 'etfinfo.tw + popostock',
    fallbackSource: null,
    sourceTier: okCount > 0 ? 'primary' : 'unavailable',
    status: okCount > 0 ? 'ok' : 'unavailable',
    marketTimeZone: 'Asia/Taipei',
    marketTimestamp: null,
    dataDate: tpToday,
    fetchedAt: new Date().toISOString(),
    error: okCount > 0 ? null : 'ETF 詳情取得失敗',
    map,
  };
}

async function handleWatchNews(url) {
  const raw = (url.searchParams.get('codes') || '').trim();
  const codes = [...new Set(raw.split(',').map(s => s.trim().toUpperCase()).filter(c => /^[A-Z0-9._-]{2,10}$/.test(c)))].slice(0, 18);
  const map = {};
  await Promise.allSettled(codes.map(async code => {
    const j = await fetchWithTimeout(
      `https://ess.api.cnyes.com/ess/api/v1/news/keyword?q=${encodeURIComponent(code)}&limit=3`,
      { headers: { Referer: 'https://news.cnyes.com/' } },
      8000,
    ).then(r => r.json());
    const items = (j?.data?.items || []).filter(it => it?.title && it?.newsId).slice(0, 3).map(it => ({
      title: String(it.title).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim(),
      link: `https://news.cnyes.com/news/id/${it.newsId}`,
      date: it.publishAt ? tpNowParts(it.publishAt * 1000).stamp : '',
      source: '鉅亨網',
    }));
    if (items.length) map[code] = items;
  }));
  const count = Object.keys(map).length;
  return {
    ok: count > 0,
    source: '鉅亨網關鍵字新聞',
    fallbackSource: null,
    sourceTier: count > 0 ? 'primary' : 'unavailable',
    status: count > 0 ? 'ok' : 'unavailable',
    marketTimeZone: 'Asia/Taipei',
    marketTimestamp: null,
    dataDate: tpNowParts().date,
    fetchedAt: new Date().toISOString(),
    error: count > 0 ? null : '無新聞資料',
    map,
  };
}

function createWorkerApp() {
  const memCache = new Map();
  const inFlight = new Map();
  let finmindCooldownUntil = 0;
  let translateCooldownUntil = 0;
  let translateBackoffMs = 60000;

  function pruneMemCache(maxEntries = 500) {
    const now = Date.now();
    for (const [k, v] of memCache.entries()) {
      if (!v || v.exp <= now) memCache.delete(k);
    }
    while (memCache.size > maxEntries) {
      const firstKey = memCache.keys().next().value;
      if (firstKey == null) break;
      memCache.delete(firstKey);
    }
  }

  function resetState() {
    memCache.clear();
    inFlight.clear();
    finmindCooldownUntil = 0;
    translateCooldownUntil = 0;
    translateBackoffMs = 60000;
  }

  async function readCooldown(type, env) {
    const now = Date.now();
    const memUntil = type === 'finmind' ? finmindCooldownUntil : translateCooldownUntil;
    if (now < memUntil) {
      return { active: true, until: memUntil, backoffMs: type === 'translate' ? translateBackoffMs : 600000 };
    }
    const kv = env && env.CACHE_KV ? env.CACHE_KV : null;
    if (kv && typeof kv.get === 'function') {
      try {
        const kvCd = await kv.get(`cd:${type}`, 'json');
        if (kvCd && Number(kvCd.until) > now) {
          if (type === 'finmind') {
            finmindCooldownUntil = Number(kvCd.until);
          } else {
            translateCooldownUntil = Number(kvCd.until);
            if (Number(kvCd.backoffMs) > 0) translateBackoffMs = Number(kvCd.backoffMs);
          }
          return {
            active: true,
            until: Number(kvCd.until),
            backoffMs: Number(kvCd.backoffMs) || 60000,
            fromKv: true,
          };
        }
      } catch (e) {}
    }
    return { active: false, until: 0, backoffMs: type === 'translate' ? translateBackoffMs : 600000 };
  }

  function writeCooldown(type, until, backoffMs, env, ctx) {
    if (type === 'finmind') {
      finmindCooldownUntil = until;
    } else {
      translateCooldownUntil = until;
      translateBackoffMs = backoffMs;
    }
    const kv = env && env.CACHE_KV ? env.CACHE_KV : null;
    if (kv && typeof kv.put === 'function') {
      const ttl = Math.max(60, Math.ceil((until - Date.now()) / 1000));
      const p = Promise.resolve(kv.put(`cd:${type}`, JSON.stringify({ until, backoffMs }), { expirationTtl: ttl })).catch(() => {});
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
    }
  }

  async function cachedHandler(request, env, ctx, ttlSec, loader, opts = {}) {
    const reqUrl = new URL(request.url);
    const edgeCache = env?.__EDGE_CACHE || (typeof caches !== 'undefined' && caches?.default ? caches.default : null);
    const canUseEdgeCache = Boolean(edgeCache) && !isWorkersDevHost(reqUrl);
    const cacheKeyUrl = opts.cacheKey || request.url;
    const cacheKey = new Request(cacheKeyUrl, { method: 'GET' });
    const kv = env && env.CACHE_KV ? env.CACHE_KV : null;
    const kvKey = kv && typeof kv.get === 'function' && opts.kvKey && ttlSec >= 60 ? opts.kvKey : null;

    if (ttlSec > 0) {
      // L1: Isolate in-memory cache (fast, isolate-local only)
      const memHit = memCache.get(cacheKeyUrl);
      if (memHit && memHit.exp > Date.now()) {
        const h = new Headers(memHit.headers);
        h.set('X-Cache', 'HIT');
        h.set('X-Cache-Layer', 'isolate-mem');
        h.set('X-Cache-Scope', 'isolate-local');
        return new Response(memHit.body, { status: memHit.status, headers: h });
      }
      if (memHit) memCache.delete(cacheKeyUrl);

      // L2: Cloudflare Cache API (PoP-local, Custom Domain / Route only; no-op on *.workers.dev)
      if (canUseEdgeCache) {
        try {
          const edgeHit = await edgeCache.match(cacheKey);
          if (edgeHit) {
            const body = await edgeHit.text();
            const h = new Headers(edgeHit.headers);
            for (const [k, v] of Object.entries(CORS_HEADERS)) h.set(k, v);
            const ageSec = Number(edgeHit.headers.get('Age') || 0);
            const remSec = Math.max(1, ttlSec - (Number.isFinite(ageSec) && ageSec > 0 ? ageSec : 0));
            const storeHdrs = Object.fromEntries(h.entries());
            memCache.set(cacheKeyUrl, {
              exp: Date.now() + remSec * 1000,
              body,
              status: edgeHit.status || 200,
              headers: storeHdrs,
            });
            pruneMemCache(500);
            h.set('X-Cache', 'HIT');
            h.set('X-Cache-Layer', 'edge-cache');
            h.set('X-Cache-Scope', 'pop-local');
            return new Response(body, {
              status: edgeHit.status || 200,
              headers: h,
            });
          }
        } catch (e) {}
      }

      // L3: Workers KV (global eventual consistency for low-write long-TTL items)
      if (kvKey) {
        try {
          const kvHit = await kv.get(kvKey, 'json');
          if (kvHit && Number(kvHit.exp) > Date.now() && kvHit.payload) {
            const body = JSON.stringify(kvHit.payload);
            const remSec = Math.max(1, Math.ceil((Number(kvHit.exp) - Date.now()) / 1000));
            const hdrs = {
              ...CORS_HEADERS,
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': `public, max-age=${remSec}`,
            };
            memCache.set(cacheKeyUrl, {
              exp: Number(kvHit.exp),
              body,
              status: 200,
              headers: hdrs,
            });
            pruneMemCache(500);
            const res = new Response(body, {
              status: 200,
              headers: {
                ...hdrs,
                'X-Cache': 'HIT',
                'X-Cache-Layer': 'kv',
                'X-Cache-Scope': 'global-eventual',
              },
            });
            if (canUseEdgeCache && ctx && typeof ctx.waitUntil === 'function') {
              ctx.waitUntil(Promise.resolve(edgeCache.put(cacheKey, res.clone())).catch(() => {}));
            }
            return res;
          }
        } catch (e) {}
      }
    }

    let job = inFlight.get(cacheKeyUrl);
    let isLeader = false;
    if (!job) {
      isLeader = true;
      job = (async () => {
        const rawPayload = await loader();
        const cacheable = ttlSec > 0 && isCacheablePayload(rawPayload);
        const cacheScope = !cacheable
          ? 'none'
          : (kvKey ? 'global-eventual' : (canUseEdgeCache ? 'pop-local' : 'isolate-local'));
        const payload = {
          ...rawPayload,
          cacheTtlSec: cacheable ? ttlSec : 0,
          cachePersistent: Boolean(cacheable && kvKey),
          cacheScope,
        };
        return { payload, cacheable, cacheScope };
      })();
      inFlight.set(cacheKeyUrl, job);
    }

    let result;
    try {
      result = await job;
    } finally {
      if (isLeader) inFlight.delete(cacheKeyUrl);
    }

    const { payload, cacheable, cacheScope } = result;
    const res = jsonResp(payload, 200, cacheable ? ttlSec : 0, {
      'X-Cache': 'MISS',
      'X-Cache-Layer': 'upstream',
      'X-Cache-Scope': cacheScope,
    });
    if (isLeader && cacheable) {
      const expMs = Date.now() + ttlSec * 1000;
      const bodyStr = await res.clone().text();
      memCache.set(cacheKeyUrl, {
        exp: expMs,
        body: bodyStr,
        status: 200,
        headers: Object.fromEntries(res.headers.entries()),
      });
      pruneMemCache(500);
      if (canUseEdgeCache && ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(Promise.resolve(edgeCache.put(cacheKey, res.clone())).catch(() => {}));
      }
      if (kvKey && typeof kv.put === 'function') {
        const kvPromise = Promise.resolve(
          kv.put(kvKey, JSON.stringify({ exp: expMs, payload }), { expirationTtl: Math.max(60, ttlSec) }),
        ).catch(() => {});
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(kvPromise);
      }
    }
    return res;
  }

  async function handleFinMind({ dataset, dataId, startDate, endDate }, env, ctx) {
    const fetchedAt = new Date().toISOString();
    const marketTimeZone = dataset === 'USStockPrice' ? 'America/New_York' : 'Asia/Taipei';
    const cd = await readCooldown('finmind', env);
    if (cd.active) {
      return {
        ok: false,
        status: 'error',
        sourceTier: 'unavailable',
        httpStatus: 429,
        source: 'FinMind API v4',
        fallbackSource: null,
        marketTimeZone,
        marketTimestamp: null,
        dataDate: null,
        fetchedAt,
        cooldownUntil: new Date(cd.until).toISOString(),
        cooldownScope: cd.fromKv ? 'global-kv' : 'isolate-local',
        error: 'FinMind 冷卻中（先前 HTTP 402/429 限流）',
        data: [],
      };
    }
    const sp = new URLSearchParams({ dataset, start_date: startDate });
    if (dataId) sp.set('data_id', dataId);
    if (endDate) sp.set('end_date', endDate);
    try {
      const res = await fetchWithTimeout(
        `https://api.finmindtrade.com/api/v4/data?${sp.toString()}`,
        {},
        12000,
        { retries: 1 },
      );
      const j = await res.json();
      const jStatus = Number(j?.status ?? 200);
      if (jStatus === 402 || jStatus === 429) {
        const until = Date.now() + 600000;
        writeCooldown('finmind', until, 600000, env, ctx);
        return {
          ok: false,
          status: 'error',
          sourceTier: 'unavailable',
          httpStatus: jStatus,
          source: 'FinMind API v4',
          fallbackSource: null,
          marketTimeZone,
          marketTimestamp: null,
          dataDate: null,
          fetchedAt,
          cooldownUntil: new Date(until).toISOString(),
          error: j?.msg || `FinMind HTTP ${jStatus}`,
          data: [],
        };
      }
      if (jStatus !== 200 || !Array.isArray(j?.data)) {
        return {
          ok: false,
          status: 'error',
          sourceTier: 'unavailable',
          httpStatus: jStatus || 502,
          source: 'FinMind API v4',
          fallbackSource: null,
          marketTimeZone,
          marketTimestamp: null,
          dataDate: null,
          fetchedAt,
          error: j?.msg || 'FinMind 回應格式異常',
          data: [],
        };
      }
      let dataDate = null;
      for (const row of j.data) {
        const d = fmtDateYmd(row?.date);
        if (d && (!dataDate || d > dataDate)) dataDate = d;
      }
      return {
        ok: true,
        status: 'ok',
        sourceTier: 'primary',
        httpStatus: 200,
        source: 'FinMind API v4',
        fallbackSource: null,
        marketTimeZone,
        marketTimestamp: null,
        dataDate,
        fetchedAt,
        error: null,
        data: j.data,
      };
    } catch (err) {
      const httpStatus = err?.httpStatus || (err?.code === 'TIMEOUT' ? 504 : 502);
      let cdUntilIso = null;
      if (httpStatus === 402 || httpStatus === 429) {
        const until = Date.now() + 600000;
        writeCooldown('finmind', until, 600000, env, ctx);
        cdUntilIso = new Date(until).toISOString();
      }
      return {
        ok: false,
        status: 'error',
        sourceTier: 'unavailable',
        httpStatus,
        source: 'FinMind API v4',
        fallbackSource: null,
        marketTimeZone,
        marketTimestamp: null,
        dataDate: null,
        fetchedAt,
        ...(cdUntilIso ? { cooldownUntil: cdUntilIso } : {}),
        error: err?.message || 'FinMind 連線失敗',
        data: [],
      };
    }
  }

  async function handleTranslate(q, env, ctx) {
    const fetchedAt = new Date().toISOString();
    const cd = await readCooldown('translate', env);
    if (cd.active) {
      return {
        ok: false,
        status: 'error',
        sourceTier: 'unavailable',
        httpStatus: 429,
        source: 'MyMemory Translate',
        fallbackSource: null,
        marketTimeZone: 'Asia/Taipei',
        marketTimestamp: null,
        dataDate: null,
        fetchedAt,
        cooldownUntil: new Date(cd.until).toISOString(),
        cooldownScope: cd.fromKv ? 'global-kv' : 'isolate-local',
        error: 'MyMemory 翻譯退避冷卻中',
        translatedText: null,
      };
    }
    const setBackoff = () => {
      const until = Date.now() + translateBackoffMs;
      const nextBackoff = Math.min(300000, translateBackoffMs * 2);
      writeCooldown('translate', until, nextBackoff, env, ctx);
      return until;
    };
    try {
      const res = await fetchWithTimeout(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=en%7Czh-TW`,
        {},
        10000,
        { retries: 0 },
      );
      const j = await res.json();
      const t = String(j?.responseData?.translatedText || '').trim();
      if (!t || /MYMEMORY WARNING/i.test(t) || !/[\u4e00-\u9fff]/.test(t)) {
        const isQuota = /MYMEMORY WARNING/i.test(t) || Number(j?.responseStatus) === 429;
        const until = isQuota ? setBackoff() : null;
        return {
          ok: false,
          status: 'error',
          sourceTier: 'unavailable',
          httpStatus: isQuota ? 429 : 502,
          source: 'MyMemory Translate',
          fallbackSource: null,
          marketTimeZone: 'Asia/Taipei',
          marketTimestamp: null,
          dataDate: null,
          fetchedAt,
          ...(until ? { cooldownUntil: new Date(until).toISOString() } : {}),
          error: isQuota ? 'MyMemory 限流警示' : 'MyMemory 未回傳有效繁中翻譯',
          translatedText: null,
        };
      }
      translateBackoffMs = 60000;
      return {
        ok: true,
        status: 'ok',
        sourceTier: 'primary',
        httpStatus: 200,
        source: 'MyMemory Translate',
        fallbackSource: null,
        marketTimeZone: 'Asia/Taipei',
        marketTimestamp: null,
        dataDate: tpNowParts().date,
        fetchedAt,
        error: null,
        translatedText: t,
      };
    } catch (err) {
      const httpStatus = err?.httpStatus || (err?.code === 'TIMEOUT' ? 504 : 502);
      const until = (httpStatus === 429 || err?.code === 'TIMEOUT') ? setBackoff() : null;
      return {
        ok: false,
        status: 'error',
        sourceTier: 'unavailable',
        httpStatus,
        source: 'MyMemory Translate',
        fallbackSource: null,
        marketTimeZone: 'Asia/Taipei',
        marketTimestamp: null,
        dataDate: null,
        fetchedAt,
        ...(until ? { cooldownUntil: new Date(until).toISOString() } : {}),
        error: err?.message || 'MyMemory 連線失敗',
        translatedText: null,
      };
    }
  }

  async function fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'GET') {
      return jsonResp({ error: 'Method Not Allowed' }, 405);
    }
    const url = new URL(request.url);
    try {
      switch (url.pathname) {
        case '/health':
          return jsonResp({ ok: true, time: new Date().toISOString() }, 200, 0);
        case '/api/flash':
          return await cachedHandler(request, env, ctx, 30, () => handleFlash());
        case '/api/kline5m': {
          const code = (url.searchParams.get('code') || '').trim();
          const tv = (url.searchParams.get('tv') || '').trim();
          const contractParam = (url.searchParams.get('contract') || '').trim().toUpperCase();
          if (!/^[A-Za-z0-9._^-]{1,20}$/.test(code)) {
            return jsonResp({ error: 'Invalid code parameter', bars: [] }, 400);
          }
          if (contractParam && !/^[A-Z0-9]{4,8}$/.test(contractParam)) {
            return jsonResp({ error: 'Invalid contract parameter', bars: [] }, 400);
          }
          return await cachedHandler(request, env, ctx, 15, () => handleKline5m(code, tv, contractParam));
        }
        case '/api/daily-bars': {
          const code = (url.searchParams.get('code') || '').trim().toUpperCase();
          const tv = (url.searchParams.get('tv') || '').trim().toUpperCase();
          if (!/^[A-Z0-9._^-]{1,12}$/.test(code)) {
            return jsonResp({ error: 'Invalid code parameter', bars: [] }, 400);
          }
          return await cachedHandler(request, env, ctx, 600, () => handleDailyBars(code, tv));
        }
        case '/api/etf-nav':
          return await cachedHandler(request, env, ctx, 20, () => handleEtfNav());
        case '/api/tx-day': {
          const contractParam = (url.searchParams.get('contract') || '').trim().toUpperCase();
          return await cachedHandler(request, env, ctx, 15, () => handleTxDay(contractParam));
        }
        case '/api/foreign-oi':
          return await cachedHandler(request, env, ctx, 120, () => handleForeignOi());
        case '/api/tpex-sector': {
          const ds = (url.searchParams.get('date') || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) {
            return jsonResp({ error: 'Invalid date parameter (expected YYYY-MM-DD)' }, 400);
          }
          return await cachedHandler(request, env, ctx, 120, () => handleTpexSector(ds));
        }
        case '/api/yahoo-quote': {
          const sym = (url.searchParams.get('sym') || '').trim();
          if (!/^[A-Za-z0-9.^=-]{1,16}$/.test(sym)) {
            return jsonResp({ error: 'Invalid sym parameter' }, 400);
          }
          return await cachedHandler(request, env, ctx, 15, () => handleYahooQuote(sym));
        }
        case '/api/cnn':
          return await cachedHandler(request, env, ctx, 120, () => handleCnn());
        case '/api/etf-detail':
          return await cachedHandler(request, env, ctx, 300, () => handleEtfDetail(url));
        case '/api/watch-news':
          return await cachedHandler(request, env, ctx, 180, () => handleWatchNews(url));
        case '/api/finmind': {
          const dataset = (url.searchParams.get('dataset') || '').trim();
          const dataId = (url.searchParams.get('data_id') || '').trim();
          const startDate = (url.searchParams.get('start_date') || '').trim();
          const endDate = (url.searchParams.get('end_date') || '').trim();
          if (!FINMIND_DATASETS.has(dataset)) {
            return jsonResp({ error: 'Dataset not allowed' }, 400);
          }
          if (dataId && !/^[A-Za-z0-9._^-]{1,16}$/.test(dataId)) {
            return jsonResp({ error: 'Invalid data_id parameter' }, 400);
          }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
            return jsonResp({ error: 'Invalid start_date parameter (expected YYYY-MM-DD)' }, 400);
          }
          if (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
            return jsonResp({ error: 'Invalid end_date parameter (expected YYYY-MM-DD)' }, 400);
          }
          const canon = new URLSearchParams({ dataset, start_date: startDate });
          if (dataId) canon.set('data_id', dataId);
          if (endDate) canon.set('end_date', endDate);
          const canonStr = canon.toString();
          const cacheKey = `${url.origin}/api/finmind?${canonStr}`;
          const kvKey = stableKvKey('fm:', canonStr);
          return await cachedHandler(
            request,
            env,
            ctx,
            1800,
            () => handleFinMind({ dataset, dataId, startDate, endDate }, env, ctx),
            { cacheKey, kvKey },
          );
        }
        case '/api/translate': {
          const q = String(url.searchParams.get('q') || '').replace(/\s+/g, ' ').trim();
          if (!q || q.length > 450) {
            return jsonResp({ error: 'Invalid q parameter (1..450 chars required)' }, 400);
          }
          const cacheKey = `${url.origin}/api/translate?q=${encodeURIComponent(q)}`;
          const kvKey = stableKvKey('tr:', q);
          return await cachedHandler(
            request,
            env,
            ctx,
            86400,
            () => handleTranslate(q, env, ctx),
            { cacheKey, kvKey },
          );
        }
        default:
          return jsonResp({ error: 'Not Found', path: url.pathname }, 404);
      }
    } catch (err) {
      return jsonResp({ error: err?.message || 'Upstream error' }, 502);
    }
  }

  return { fetch, resetState };
}

const defaultApp = createWorkerApp();
function resetWorkerState() {
  defaultApp.resetState();
}

export {
  nearContract,
  isTwTradingDay,
  TW_CALENDAR,
  resetWorkerState,
  dateStrInTimeZone,
  isWorkersDevHost,
  createWorkerApp,
};

export default {
  fetch(request, env, ctx) {
    return defaultApp.fetch(request, env, ctx);
  },
};
