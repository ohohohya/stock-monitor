"""Fetch latest public/official snapshot data with short timeouts."""
from __future__ import annotations

import concurrent.futures
import datetime as dt
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
TZ_TP = dt.timezone(dt.timedelta(hours=8))
TV_COLS = ["close", "open", "high", "low", "volume", "change", "change_abs", "update_time"]
DEFAULT_NIGHT_MAP = {
    "2330": {"fut": "CDF", "label": "台積電期貨"},
    "2303": {"fut": "CCF", "label": "聯電期貨"},
    "0050": {"fut": "NYF", "label": "元大台灣50ETF期貨"},
    "00679B": {"fut": "RZF", "label": "元大美債20年ETF期貨"},
}


def parse_twse_holiday_schedule(rows: list[list]) -> dict[str, str]:
    """Extract non-trading dates (holidays, make-up holidays, clearing-only days) from TWSE holidaySchedule."""
    holidays: dict[str, str] = {}
    for row in rows or []:
        if not isinstance(row, list) or len(row) < 2:
            continue
        ds = str(row[0] or "").strip()
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", ds):
            continue
        name = str(row[1] or "").strip()
        desc = str(row[2] or "").strip() if len(row) > 2 else ""
        if any(k in name for k in ("開始交易", "最後交易日")):
            continue
        if any(k in (name + " " + desc) for k in ("放假", "補假", "無交易", "休市", "僅辦理結算交割")):
            holidays[ds] = name or desc.splitlines()[0]
    return holidays


def fetch_tw_trading_calendar(years: list[int] | None = None, cache_file: Path | None = None) -> dict:
    """Fetch official TWSE holiday schedule for [year-1, year, year+1], with disk cache fallback."""
    now_iso = dt.datetime.now(TZ_TP).isoformat()
    today_yr = dt.datetime.now(TZ_TP).year
    req_years = years or [today_yr - 1, today_yr, today_yr + 1]
    holidays: dict[str, str] = {}
    covered: list[int] = []
    errors: list[str] = []
    for yr in req_years:
        url = f"https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?date={yr}0101&response=json"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=8) as r:
                j = json.loads(r.read().decode("utf-8"))
            if str(j.get("stat", "")).lower() != "ok":
                errors.append(f"{yr}: stat={j.get('stat')}")
                continue
            holidays.update(parse_twse_holiday_schedule(j.get("data") or []))
            covered.append(int(yr))
        except Exception as e:
            errors.append(f"{yr}: {e}")

    prev_cal = None
    if cache_file and cache_file.exists():
        try:
            prev_cal = json.loads(cache_file.read_text(encoding="utf-8"))
        except Exception:
            prev_cal = None

    ad_hoc = dict((prev_cal or {}).get("adHocClosures") or {})
    special = dict((prev_cal or {}).get("specialTradingDays") or {})

    if len(covered) == len(req_years):
        cal = {
            "source": "TWSE 官方休市行事曆",
            "status": "success",
            "fetchedAt": now_iso,
            "lastSuccessfulFetch": now_iso,
            "coveredYears": sorted(set(covered)),
            "holidays": dict(sorted(holidays.items())),
            "adHocClosures": ad_hoc,
            "specialTradingDays": special,
            "error": None,
        }
        if cache_file:
            cache_file.parent.mkdir(parents=True, exist_ok=True)
            cache_file.write_text(json.dumps(cal, ensure_ascii=False, indent=2), encoding="utf-8")
        return cal

    if covered:
        merged_h = dict((prev_cal or {}).get("holidays") or {})
        merged_h.update(holidays)
        merged_years = sorted(set((prev_cal or {}).get("coveredYears") or []) | set(covered))
        return {
            "source": "TWSE 官方休市行事曆（部分年份＋快取）",
            "status": "degraded",
            "fetchedAt": now_iso,
            "lastSuccessfulFetch": (prev_cal or {}).get("lastSuccessfulFetch"),
            "coveredYears": merged_years,
            "holidays": dict(sorted(merged_h.items())),
            "adHocClosures": ad_hoc,
            "specialTradingDays": special,
            "error": "; ".join(errors),
        }

    if prev_cal:
        return {
            **prev_cal,
            "status": "degraded",
            "fetchedAt": now_iso,
            "error": "; ".join(errors) or "TWSE holidaySchedule unreachable",
        }
    return {
        "source": "TWSE 官方休市行事曆",
        "status": "error",
        "fetchedAt": now_iso,
        "lastSuccessfulFetch": None,
        "coveredYears": [],
        "holidays": {},
        "adHocClosures": {},
        "specialTradingDays": {},
        "error": "; ".join(errors) or "TWSE holidaySchedule unavailable",
    }


def is_trading_day(date_str: str, cal: dict | None = None) -> bool | None:
    if not date_str or not re.match(r"^\d{4}-\d{2}-\d{2}$", date_str):
        return None
    if not cal or int(date_str[:4]) not in [int(y) for y in (cal.get("coveredYears") or [])]:
        return None
    if date_str in (cal.get("adHocClosures") or {}):
        return False
    if date_str in (cal.get("specialTradingDays") or {}):
        return True
    if date_str in (cal.get("holidays") or {}):
        return False
    d = dt.date.fromisoformat(date_str)
    return d.weekday() < 5


def prev_trading_day(date_str: str, cal: dict | None = None, include_self: bool = False) -> str:
    cur = dt.date.fromisoformat(date_str) - dt.timedelta(days=0 if include_self else 1)
    for _ in range(45):
        ds = cur.isoformat()
        st = is_trading_day(ds, cal)
        if st is True:
            return ds
        if st is None and cur.weekday() < 5:
            return ds
        cur -= dt.timedelta(days=1)
    return cur.isoformat()


def expected_spot_date(
    now: dt.datetime | None = None,
    cal: dict | None = None,
    cutoff_hm: tuple[int, int] = (16, 30),
) -> str:
    """Return the latest TW trading day expected to have finalized post-market data at `now`."""
    tp = (now or dt.datetime.now(TZ_TP)).astimezone(TZ_TP)
    ds = tp.date().isoformat()
    st = is_trading_day(ds, cal)
    today_is_trading = st is True or (st is None and tp.date().weekday() < 5)
    if today_is_trading and (tp.hour, tp.minute) >= cutoff_hm:
        return ds
    return prev_trading_day(ds, cal, include_self=False)


def next_trading_day(date_str: str, cal: dict | None = None, include_self: bool = False) -> str:
    cur = dt.date.fromisoformat(date_str) + dt.timedelta(days=0 if include_self else 1)
    for _ in range(45):
        ds = cur.isoformat()
        st = is_trading_day(ds, cal)
        if st is True:
            return ds
        if st is None and cur.weekday() < 5:
            return ds
        cur += dt.timedelta(days=1)
    return cur.isoformat()


def near_contract(now: dt.datetime | None = None, cal: dict | None = None) -> dict:
    tp = (now or dt.datetime.now(TZ_TP)).astimezone(TZ_TP)
    y, m = tp.year, tp.month
    def expiry_date(yy: int, mm: int) -> dt.date:
        d = dt.date(yy, mm, 1)
        cnt = 0
        while True:
            if d.weekday() == 2:
                cnt += 1
                if cnt == 3:
                    break
            d += dt.timedelta(days=1)
        return dt.date.fromisoformat(next_trading_day(d.isoformat(), cal, include_self=True))
    exp = expiry_date(y, m)
    if tp > dt.datetime(exp.year, exp.month, exp.day, 13, 30, tzinfo=TZ_TP):
        m = 1 if m == 12 else m + 1
        y = y + 1 if m == 1 else y
        exp = expiry_date(y, m)
    taifex_codes = "ABCDEFGHIJKL"
    tv_codes = ["F", "G", "H", "J", "K", "M", "N", "Q", "U", "V", "X", "Z"]
    covered = {int(yr) for yr in ((cal or {}).get("coveredYears") or [])}
    cal_confirmed = (y in covered) and (exp.year in covered)
    return {"y": y, "m": m, "ym": f"{y}{m:02d}", "expiry": exp.isoformat(),
            "lastTradingDate": exp.isoformat(), "taifexCode": taifex_codes[m - 1], "tvMonth": tv_codes[m - 1],
            "calendarConfirmed": cal_confirmed,
            "expiryStatus": "confirmed" if cal_confirmed else "unconfirmed",
            "expiryNote": None if cal_confirmed else "該年份未涵蓋於官方休市行事曆，到期日待確認"}


def fetch_tv_batch(tickers: list[str]) -> dict[str, dict]:
    payload = json.dumps({"symbols": {"tickers": list(dict.fromkeys(tickers))}, "columns": TV_COLS}).encode()
    req = urllib.request.Request(
        "https://scanner.tradingview.com/global/scan",
        data=payload, headers={"Content-Type": "text/plain", "User-Agent": UA}, method="POST",
    )
    with urllib.request.urlopen(req, timeout=8) as r:
        res = json.loads(r.read().decode("utf-8"))
    out = {}
    for row in res.get("data", []):
        vals = row.get("d") or []
        if row.get("s") and len(vals) == len(TV_COLS) and vals[0] is not None:
            out[row["s"]] = {k: vals[i] for i, k in enumerate(TV_COLS)}
    return out


def fetch_etf_nav(etf_codes: list[str] | None = None) -> dict[str, dict]:
    req = urllib.request.Request("https://mis.twse.com.tw/stock/data/all_etf.txt", headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=8) as r:
        data = json.loads(r.read().decode("utf-8"))
    wanted = set(etf_codes) if etf_codes else None
    out = {}
    for grp in data.get("a1", []):
        for msg in grp.get("msgArray", []):
            code = str(msg.get("a", "")).strip()
            if wanted is None or code in wanted:
                try:
                    nav = float(msg.get("f", 0) or 0)
                except ValueError:
                    continue
                if nav > 0:
                    raw_d = str(msg.get("i", "")).strip()
                    fmt_d = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else raw_d
                    def _clean(v) -> str:
                        return str(v).replace(",", "").strip()
                    def _flt(k: str):
                        v = msg.get(k)
                        if v in (None, "", "-"):
                            return None
                        try:
                            return float(_clean(v))
                        except ValueError:
                            return None
                    def _int(k: str):
                        v = _flt(k)
                        return int(round(v)) if v is not None else None
                    out[code] = {
                        "nav": nav, "premiumFile": _flt("g"), "tradePrice": _flt("e"),
                        "prevNav": _flt("h"), "units": _int("c") or None,
                        "unitsChange": _int("d"),
                        "date": fmt_d, "time": msg.get("j", ""),
                    }
    return out


def fetch_flash_snapshot() -> dict:
    now_str = dt.datetime.now(TZ_TP).strftime("%Y-%m-%d %H:%M")
    jin, fj = [], []
    try:
        ts_ms = int(dt.datetime.now(TZ_TP).timestamp() * 1000)
        req = urllib.request.Request(
            f"https://www.jin10.com/flash_newest.js?_={ts_ms}",
            headers={"User-Agent": UA, "Referer": "https://www.jin10.com/"},
        )
        txt = urllib.request.urlopen(req, timeout=8).read().decode("utf-8", "ignore")
        m = re.search(r"var newest = (\[[\s\S]*\]);?\s*$", txt)
        if m:
            for r in json.loads(m.group(1))[:60]:
                c = re.sub(r"<[^>]+>", "", (r.get("data") or {}).get("title") or (r.get("data") or {}).get("content") or "").strip()
                if c:
                    jin.append({"id": r.get("id"), "time": r.get("time"), "content": c, "important": r.get("important") == 1})
    except Exception:
        pass
    try:
        req = urllib.request.Request("https://www.financialjuice.com/feed.ashx?xy=rss", headers={"User-Agent": UA})
        xml = urllib.request.urlopen(req, timeout=8).read().decode("utf-8", "ignore")
        def _dec(s: str) -> str:
            s = re.sub(r"<!\[CDATA\[([\s\S]*?)\]\]>", r"\1", s)
            return (s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
                     .replace("&quot;", '"').replace("&#39;", "'").strip())
        for m in re.finditer(r"<item>([\s\S]*?)</item>", xml):
            blk = m.group(1)
            tm = re.search(r"<title>([\s\S]*?)</title>", blk)
            lm = re.search(r"<link>([\s\S]*?)</link>", blk)
            pm = re.search(r"<pubDate>([\s\S]*?)</pubDate>", blk)
            title = re.sub(r"^FinancialJuice:\s*", "", _dec(tm.group(1) if tm else ""), flags=re.I)
            link = _dec(lm.group(1) if lm else "")
            pub = pm.group(1).strip() if pm else ""
            if title and link.startswith("http") and pub:
                fj.append({"title": title, "link": link, "pubDate": pub})
                if len(fj) >= 15:
                    break
    except Exception:
        pass
    return {"at": now_str, "jin": jin[:45], "fj": fj[:15]}


def fetch_directory() -> list[list[str]]:
    out: dict[str, list[str]] = {}
    for url, tp, ck, nk in [
        ("https://openapi.twse.com.tw/v1/opendata/t187ap03_L", "twse", "公司代號", "公司簡稱"),
        ("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O", "tpex", "SecuritiesCompanyCode", "CompanyAbbreviation"),
    ]:
        try:
            rows = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=8).read().decode("utf-8"))
            for r in rows:
                c, n = str(r.get(ck, "")).strip(), str(r.get(nk, "")).strip()
                if c and n:
                    out[c] = [c, n, tp]
        except Exception:
            pass
    try:
        d = json.loads(urllib.request.urlopen(urllib.request.Request("https://mis.twse.com.tw/stock/data/all_etf.txt", headers={"User-Agent": UA}), timeout=8).read().decode("utf-8"))
        for g in d.get("a1", []):
            for m in g.get("msgArray", []):
                c, n = str(m.get("a", "")).strip(), str(m.get("b", "")).strip()
                if c and n and c not in out:
                    out[c] = [c, n, "twse"]
    except Exception:
        pass
    return list(out.values())


def fetch_stock_industries() -> dict[str, tuple[str, str, str]]:
    """Return {code: (market, industry_code, short_name)} from TWSE/TPEX official company rosters."""
    meta: dict[str, tuple[str, str, str]] = {}
    for url, mkt, ck, ik, nk in [
        ("https://openapi.twse.com.tw/v1/opendata/t187ap03_L", "twse", "公司代號", "產業別", "公司簡稱"),
        ("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O", "tpex", "SecuritiesCompanyCode", "SecuritiesIndustryCode", "CompanyAbbreviation"),
    ]:
        try:
            rows = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=10).read().decode("utf-8"))
            for r in rows:
                c = str(r.get(ck, "")).strip()
                ic = str(r.get(ik, "")).strip()
                nm = str(r.get(nk, "")).strip()
                if c and ic:
                    meta[c] = (mkt, ic, nm or c)
        except Exception:
            pass
    return meta


def fetch_bfi82u(date_ymd: str | None = None) -> dict | None:
    try:
        url = "https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&response=json"
        if date_ymd:
            url += f"&dayDate={date_ymd}"
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        j = json.loads(urllib.request.urlopen(req, timeout=8).read().decode("utf-8"))
        if j.get("stat") != "OK" or not j.get("data"):
            return None
        def amt(prefix: str) -> float:
            for row in j["data"]:
                if str(row[0]).startswith(prefix):
                    return float(str(row[3]).replace(",", "")) / 1e8
            return 0.0
        raw_d = str(j.get("date", ""))
        fmt_d = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else raw_d
        if date_ymd and raw_d != date_ymd:
            return None
        foreign = round(amt("外資及陸資") + amt("外資自營商"), 2)
        trust = round(amt("投信"), 2)
        dealer = round(amt("自營商(自行") + amt("自營商(避險"), 2)
        total = round(amt("合計") or (foreign + trust + dealer), 2)
        return {"date": fmt_d, "foreignYi": foreign, "trustYi": trust, "dealerYi": dealer, "totalYi": total, "source": "證交所 BFI82U"}
    except Exception:
        return None


def fetch_twse_t86(date_ymd: str | None = None, include_shares: bool = False) -> dict | None:
    url = "https://www.twse.com.tw/rwd/zh/fund/T86?selectType=ALLBUT0999&response=json"
    if date_ymd:
        url += f"&date={date_ymd}"
    for _ in range(2):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            j = json.loads(urllib.request.urlopen(req, timeout=15).read().decode("utf-8"))
            if j.get("stat") != "OK" or not j.get("data"):
                continue
            raw_d = str(j.get("date", ""))
            fmt_d = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else raw_d
            def _num(val: str) -> float:
                return float(str(val).replace(",", ""))
            mp, shares_mp = {}, {}
            for r in j["data"]:
                code = str(r[0]).strip()
                if code and len(r) >= 12:
                    try:
                        f_sh = _num(r[4]) + _num(r[7])
                        t_sh = _num(r[10])
                        d_sh = _num(r[11])
                        mp[code] = [round(f_sh / 1000), round(t_sh / 1000), round(d_sh / 1000)]
                        if include_shares:
                            shares_mp[code] = [f_sh, t_sh, d_sh]
                    except ValueError:
                        continue
            out = {"date": fmt_d, "map": mp}
            if include_shares:
                out["shares"] = shares_mp
            return out
        except Exception:
            continue
    return None


def _resample_5m(points: list[tuple[int, float, float, float, float, float]], dec: int = 2) -> list[list]:
    buckets: dict[int, list] = {}
    for ts, o, h, l, c, v in points:
        b_sec = ((ts + 28800) // 300) * 300 - 28800
        cur = buckets.get(b_sec)
        ro, rh, rl, rc = round(o, dec), round(h, dec), round(l, dec), round(c, dec)
        if dec == 0:
            ro, rh, rl, rc = int(round(o)), int(round(h)), int(round(l)), int(round(c))
        if cur is None:
            buckets[b_sec] = [b_sec, ro, rh, rl, rc, int(round(v or 0))]
        else:
            cur[2] = max(cur[2], rh)
            cur[3] = min(cur[3], rl)
            cur[4] = rc
            cur[5] += int(round(v or 0))
    return [buckets[k] for k in sorted(buckets)]


def _fetch_tx_5m(fetched_at: str) -> dict | None:
    nc = near_contract()
    base_sym = f"TXF{nc['taifexCode']}{str(nc['y'])[-1]}"
    tp_now = dt.datetime.now(TZ_TP)
    tp_today = tp_now.date().isoformat()
    merged: dict[int, list] = {}
    for suffix, is_night in (("-F", False), ("-M", True)):
        try:
            req = urllib.request.Request(
                "https://mis.taifex.com.tw/futures/api/getChartData1M",
                data=json.dumps({"SymbolID": base_sym + suffix}).encode(),
                headers={"Content-Type": "application/json", "User-Agent": UA, "Referer": "https://mis.taifex.com.tw/futures/index"},
                method="POST",
            )
            j = json.loads(urllib.request.urlopen(req, timeout=8).read().decode("utf-8"))
            rd = j.get("RtData") or {}
            ticks = rd.get("Ticks") or []
            if not ticks:
                continue
            raw_d = str((rd.get("Quote") or {}).get("CDate", "")).strip()
            c_date = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else tp_today
            c_dt = dt.date.fromisoformat(c_date)
            start_day = (c_dt - dt.timedelta(days=1)).isoformat() if (is_night and tp_now.hour < 6 and c_date == tp_today) else c_date
            next_day = c_date if (is_night and tp_now.hour < 6 and c_date == tp_today) else (c_dt + dt.timedelta(days=1)).isoformat()
            pts = []
            for row in ticks:
                t_str = str(row[0] or "").strip().zfill(6)
                if len(t_str) != 6:
                    continue
                hh = int(t_str[:2])
                d_str = (next_day if hh < 6 else start_day) if is_night else c_date
                ts = int(dt.datetime.strptime(f"{d_str}{t_str}", "%Y-%m-%d%H%M%S").replace(tzinfo=TZ_TP).timestamp())
                o, h, l, c, v = _tw_num(row[1]), _tw_num(row[2]), _tw_num(row[3]), _tw_num(row[4]), _tw_num(row[5]) or 0.0
                if c is not None:
                    pts.append((ts, o or c, h or c, l or c, c, v))
            for b in _resample_5m(pts, dec=0):
                merged[b[0]] = b
        except Exception:
            continue
    if not merged:
        return None
    bars = [merged[k] for k in sorted(merged)]
    return {"bars": bars, "source": "期交所 MIS 5分K快照", "ohlcMode": "ohlc", "completeness": "complete", "fetchedAt": fetched_at}


def _fetch_tpex_5m(fetched_at: str) -> dict | None:
    try:
        req = urllib.request.Request(
            "https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=TWS:OTC01:INDEX&resolution=5&quote=1",
            headers={"User-Agent": UA, "Referer": "https://www.cnyes.com/"},
        )
        j = json.loads(urllib.request.urlopen(req, timeout=8).read().decode("utf-8"))
        d = j.get("data") or {}
        ts, os, hs, ls, cs, vs = d.get("t") or [], d.get("o") or [], d.get("h") or [], d.get("l") or [], d.get("c") or [], d.get("v") or []
        bars = []
        for i, t in enumerate(ts):
            o = os[i] if i < len(os) else None
            h = hs[i] if i < len(hs) else None
            l = ls[i] if i < len(ls) else None
            c = cs[i] if i < len(cs) else None
            if None in (t, o, h, l, c):
                continue
            v = vs[i] if i < len(vs) and vs[i] is not None else 0
            bars.append([int(t), round(float(o), 2), round(float(h), 2), round(float(l), 2), round(float(c), 2), int(round(v))])
        bars.sort(key=lambda b: b[0])
        if bars:
            return {"bars": bars, "source": "鉅亨網 櫃買指數真實 5分K快照", "ohlcMode": "ohlc", "completeness": "complete", "fetchedAt": fetched_at}
    except Exception:
        pass
    try:
        req = urllib.request.Request(
            "https://mis.twse.com.tw/stock/api/getChartOhlcStatis.jsp?ex=otc&ch=o00.tw&fqy=1",
            headers={"User-Agent": UA, "Referer": "https://mis.twse.com.tw/stock/index.jsp"},
        )
        j = json.loads(urllib.request.urlopen(req, timeout=8).read().decode("utf-8"))
        buckets: dict[int, list] = {}
        for r in j.get("ohlcArray") or []:
            t_ms = _tw_num(r.get("t"))
            c = _tw_num(r.get("c"))
            s = _tw_num(r.get("s")) or 0.0
            if t_ms is not None and c is not None:
                ts = int(round(t_ms / 1000))
                b_sec = ((ts + 28800) // 300) * 300 - 28800
                rc = round(float(c), 2)
                if b_sec not in buckets:
                    buckets[b_sec] = [b_sec, None, None, None, rc, int(round(s))]
                else:
                    buckets[b_sec][4] = rc
                    buckets[b_sec][5] += int(round(s))
        bars = [buckets[k] for k in sorted(buckets)]
        if bars:
            return {"bars": bars, "source": "證交所 MIS 櫃買分時快照（僅收盤價，非完整 OHLC）", "ohlcMode": "close-only", "completeness": "close-only", "fetchedAt": fetched_at}
    except Exception:
        pass
    return None


def fetch_intraday_5m(codes: list[str], tpex_codes: set[str] | list[str] | None = None) -> dict[str, dict]:
    """Fetch 5-minute OHLCV bars from official MIS (TX/TPEX) and Yahoo Finance."""
    ymap = {"TAIEX": "^TWII", "USDTWD": "TWD=X"}
    tpex_set = {str(c).strip() for c in (tpex_codes or ()) if str(c).strip()}
    targets: list[tuple[str, str, int, bool]] = []
    uniq = list(dict.fromkeys(codes))
    for code in uniq:
        if code in ("TX", "TPEX"):
            continue
        ys = ymap.get(code)
        allow_two_fallback = False
        if not ys:
            if code in tpex_set:
                ys = f"{code}.TWO"
            elif code[0].isdigit():
                ys = f"{code}.TW"
                allow_two_fallback = True
            else:
                ys = code
        dec = 3 if code == "USDTWD" else 2
        targets.append((code, ys, dec, allow_two_fallback))

    fetched_at = dt.datetime.now(TZ_TP).isoformat()

    def _fetch_yahoo_5m(ys: str, dec: int) -> list[list]:
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(ys)}?interval=5m&range=5d"
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=6) as r:
            j = json.loads(r.read().decode("utf-8"))
        res = (j.get("chart", {}).get("result") or [None])[0]
        if not res:
            return []
        ts = res.get("timestamp") or []
        q = (res.get("indicators", {}).get("quote") or [{}])[0]
        opens, highs, lows, closes, vols = q.get("open") or [], q.get("high") or [], q.get("low") or [], q.get("close") or [], q.get("volume") or []
        bars = []
        for i, t in enumerate(ts):
            c = closes[i] if i < len(closes) else None
            if t is None or c is None:
                continue
            o = opens[i] if i < len(opens) and opens[i] is not None else c
            h = highs[i] if i < len(highs) and highs[i] is not None else max(o, c)
            l = lows[i] if i < len(lows) and lows[i] is not None else min(o, c)
            v = vols[i] if i < len(vols) and vols[i] is not None else 0
            bars.append([int(t), round(float(o), dec), round(float(h), dec), round(float(l), dec), round(float(c), dec), int(v)])
        return bars

    def _one(item: tuple[str, str, int, bool]) -> tuple[str, dict] | None:
        code, ys, dec, allow_two_fallback = item
        candidates = [ys] + ([f"{code}.TWO"] if allow_two_fallback else [])
        for sym in candidates:
            try:
                bars = _fetch_yahoo_5m(sym, dec)
                if len(bars) >= 5:
                    return code, {"bars": bars, "source": "Yahoo Finance 5分K快照", "ohlcMode": "ohlc", "completeness": "complete", "fetchedAt": fetched_at}
            except Exception:
                continue
        return None

    out: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        for res in pool.map(_one, targets):
            if res:
                out[res[0]] = res[1]
    if "TX" in uniq:
        tx5 = _fetch_tx_5m(fetched_at)
        if tx5:
            out["TX"] = tx5
    if "TPEX" in uniq:
        tpex5 = _fetch_tpex_5m(fetched_at)
        if tpex5:
            out["TPEX"] = tpex5
    return out


def fetch_taifex_tx_day(nc: dict | None = None) -> dict | None:
    """Fetch official near-month TX regular (day) session quote from TAIFEX MIS."""
    nc = nc or near_contract()
    target_sym = f"TXF{nc['taifexCode']}{str(nc['y'])[-1]}-F"
    try:
        payload = json.dumps({
            "MarketType": "0", "SymbolType": "F", "KindID": "1", "CID": "TXF",
            "ExpireMonth": "", "RowSize": "全部", "PageNo": "", "SortColumn": "", "AscDesc": "A",
        }).encode()
        req = urllib.request.Request(
            "https://mis.taifex.com.tw/futures/api/getQuoteList",
            data=payload,
            headers={"Content-Type": "application/json", "User-Agent": UA},
            method="POST",
        )
        j = json.loads(urllib.request.urlopen(req, timeout=8).read().decode("utf-8"))
        rows = j.get("RtData", {}).get("QuoteList", []) or []
        row = next((r for r in rows if r.get("SymbolID") == target_sym and r.get("CLastPrice")), None)
        if not row:
            row = next((r for r in rows if str(r.get("SymbolID", "")).startswith("TXF") and str(r.get("SymbolID", "")).endswith("-F") and r.get("CLastPrice")), None)
        if not row:
            return None

        def _f(k: str) -> float | None:
            v = row.get(k)
            if v in (None, "", "-"):
                return None
            try:
                return float(str(v).replace(",", ""))
            except ValueError:
                return None

        close = _f("CLastPrice")
        if close is None:
            return None
        ref_p = _f("CRefPrice")
        chg_abs = round(close - ref_p, 2) if ref_p is not None else _f("CDiff")
        chg_pct = round(chg_abs / ref_p * 100, 4) if (ref_p and chg_abs is not None) else _f("CDiffRate")
        raw_d = str(row.get("CDate", "")).strip()
        raw_t = str(row.get("CTime", "")).strip().zfill(6)
        if len(raw_d) != 8 or len(raw_t) != 6:
            return None
        dt_tp = dt.datetime.strptime(raw_d + raw_t, "%Y%m%d%H%M%S").replace(tzinfo=TZ_TP)
        date_str = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}"
        vol = _f("CTotalVolume")
        return {
            "close": round(close, 2),
            "open": _f("COpenPrice") or round(close, 2),
            "high": _f("CHighPrice") or round(close, 2),
            "low": _f("CLowPrice") or round(close, 2),
            "volume": int(round(vol)) if vol is not None else None,
            "change": chg_pct,
            "change_abs": chg_abs,
            "ref_price": ref_p,
            "update_time": int(dt_tp.timestamp()),
            "date": date_str,
            "symbol": row.get("SymbolID"),
            "contract": nc["ym"],
            "expiry": nc["expiry"],
            "source": "期交所日盤（MIS）",
        }
    except Exception:
        return None


def _tw_num(val) -> float | None:
    if val in (None, "", "-", "--", "---"):
        return None
    try:
        return float(str(val).replace(",", "").strip())
    except ValueError:
        return None


def fetch_twse_margin(close_map: dict[str, float] | None = None, date_ymd: str | None = None) -> dict | None:
    """Fetch official market margin balance, short sales, and exact listed collateral maintenancePct."""
    try:
        url = "https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?selectType=ALL&response=json"
        if date_ymd:
            url += f"&date={date_ymd}"
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        j = json.loads(urllib.request.urlopen(req, timeout=12).read().decode("utf-8"))
        if j.get("stat") != "OK":
            return None
        raw_d = str(j.get("date", ""))
        fmt_d = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else raw_d
        rows = (j.get("tables") or [{}])[0].get("data") or []
        bal_yi, chg_yi, shorts, bal_k = None, None, None, None
        for r in rows:
            lbl = str(r[0]) if r else ""
            if "融資金額" in lbl and len(r) >= 6:
                prev_k, cur_k = _tw_num(r[4]), _tw_num(r[5])
                if cur_k is not None:
                    bal_k = cur_k
                    bal_yi = round(cur_k / 1e5, 2)
                    if prev_k is not None:
                        chg_yi = round((cur_k - prev_k) / 1e5, 2)
            elif "融券(交易單位)" in lbl and len(r) >= 6:
                sv = _tw_num(r[5])
                if sv is not None:
                    shorts = int(round(sv))
        if bal_yi is None:
            return None
        maint = None
        stk_rows = (j.get("tables") or [{}]*2)[1].get("data") or [] if len(j.get("tables") or []) > 1 else []
        if stk_rows and bal_k and bal_k > 0:
            px = close_map
            if px is None and len(raw_d) == 8:
                cls = fetch_twse_close_all(raw_d)
                px = (cls or {}).get("close")
            if px:
                tot_mv = 0.0
                for r in stk_rows:
                    code = str(r[0]).strip() if len(r) > 6 else ""
                    lots = _tw_num(r[6]) if len(r) > 6 else None
                    p = px.get(code)
                    if p and lots and lots > 0:
                        tot_mv += lots * 1000.0 * p
                if tot_mv > 0:
                    maint = round(tot_mv / (bal_k * 1000.0) * 100.0, 2)
        out = {"date": fmt_d, "balanceYi": bal_yi, "balanceChg1Yi": chg_yi, "shortLots": shorts}
        if maint is not None:
            out["maintenancePct"] = maint
            out["method"] = "twse-exact"
        return out
    except Exception:
        return None


def fetch_cnn_fg() -> dict | None:
    """Fetch latest CNN Fear & Greed Index."""
    hdr = {
        "User-Agent": UA,
        "Accept": "application/json, text/plain, */*",
        "Origin": "https://www.cnn.com",
        "Referer": "https://www.cnn.com/markets/fear-and-greed",
    }
    for url, extra in [
        ("https://production.dataviz.cnn.io/index/fearandgreed/graphdata", hdr),
        ("https://r.jina.ai/https://production.dataviz.cnn.io/index/fearandgreed/graphdata", {"User-Agent": UA, "X-Return-Format": "text"}),
    ]:
        try:
            j = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=extra), timeout=10).read().decode("utf-8"))
            fg = j.get("fear_and_greed")
            if fg and fg.get("score") is not None:
                return {"score": fg["score"], "rating": fg.get("rating", ""), "timestamp": fg.get("timestamp")}
        except Exception:
            continue
    return None


def _roc_slash_to_iso(s: str) -> str | None:
    m = re.match(r"^\s*(\d{2,3})/(\d{2})/(\d{2})\s*$", str(s or ""))
    return f"{int(m.group(1)) + 1911}-{m.group(2)}-{m.group(3)}" if m else None


def _parse_popo_active(html: str, holdings: list[dict]) -> dict | None:
    if not html or "加減碼明細" not in html:
        return None
    w_map = {str(h.get("code", "")): h.get("weightPct") for h in holdings}
    date_val, prev_val = None, None
    m_d = re.search(r"比對\s*(\d{4}-\d{2}-\d{2})\s*與\s*(\d{4}-\d{2}-\d{2})", html)
    if m_d:
        prev_val, date_val = m_d.group(1), m_d.group(2)
    else:
        m_s = re.search(r"資料日\s*(\d{4}-\d{2}-\d{2})", html)
        if m_s:
            date_val = m_s.group(1)
    summary = ""
    m_sum = re.search(r"\d{1,2}/\d{1,2}\s*與前一次揭露相比[\s\S]{0,600}?(?=</p>|<div)", html)
    if m_sum:
        summary = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", m_sum.group(0))).strip()
    changes = []
    m_tbl = re.search(r"加減碼明細[\s\S]*?<tbody>([\s\S]*?)</tbody>", html)
    if m_tbl:
        for tr_m in re.finditer(r"<tr>([\s\S]*?)</tr>", m_tbl.group(1)):
            tds = [x.group(1) for x in re.finditer(r"<td[^>]*>([\s\S]*?)</td>", tr_m.group(1))]
            if len(tds) < 4:
                continue
            action = re.sub(r"<[^>]+>", "", tds[0]).strip()
            cm = re.search(r"<small[^>]*>([^<]+)</small>", tds[1])
            c_code = cm.group(1).strip() if cm else ""
            c_name = re.sub(r"<[^>]+>", "", re.sub(r"<small[\s\S]*?</small>", "", tds[1])).strip()
            chg_s = re.sub(r"[,\s張+]", "", re.sub(r"<[^>]+>", "", tds[2])).replace("−", "-")
            aft_s = re.sub(r"[,\s張]", "", re.sub(r"<[^>]+>", "", tds[3]))
            lots_chg = _tw_num(chg_s)
            lots_aft = _tw_num(aft_s)
            if not c_code or lots_chg is None:
                continue
            changes.append({
                "action": action,
                "name": c_name or c_code,
                "code": c_code,
                "lotsChange": int(round(lots_chg)),
                "lotsAfter": int(round(lots_aft)) if lots_aft is not None else 0,
                "weightPct": w_map.get(c_code),
            })
    if not date_val and not changes:
        return None
    return {"date": date_val, "prevDate": prev_val, "changes": changes, "summary": summary}


def fetch_etf_details(codes: list[str]) -> dict[str, dict]:
    """Fetch latest ETF holdings, AUM, beneficiaries, dividends, and active ETF daily changes."""
    tp_today = dt.datetime.now(TZ_TP).date().isoformat()
    freq_map = {"quarterly": "季配", "semiannual": "半年配", "monthly": "月配", "annual": "年配"}

    def _one(code: str) -> tuple[str, dict] | None:
        try:
            j = json.loads(urllib.request.urlopen(urllib.request.Request(
                f"https://etfinfo.tw/api/etf/{urllib.parse.quote(code)}", headers={"User-Agent": UA}), timeout=8).read().decode("utf-8"))
            info, lm, h_obj = j.get("info") or {}, j.get("latestMarket") or {}, j.get("holdings") or {}
            raw_h = h_obj.get("holdings") or h_obj.get("stocks") or []
            holdings = [{
                "code": str(h.get("code", "")).strip(),
                "name": str(h.get("name", "")).strip(),
                "weightPct": _tw_num(h.get("weight")),
                "shares": int(round(_tw_num(h.get("shares")))) if _tw_num(h.get("shares")) is not None else None,
            } for h in raw_h[:30]]
            weights = sorted([_tw_num(h.get("weight")) or 0.0 for h in raw_h], reverse=True)
            top10 = round(sum(weights[:10]), 2) if weights else None
            tsmc = next((_tw_num(h.get("weight")) for h in raw_h if str(h.get("code", "")).strip() == "2330"), None)
            industries = [{"name": i["name"], "weightPct": _tw_num(i.get("weight"))} for i in (h_obj.get("industries") or []) if _tw_num(i.get("weight")) is not None]
            dividends = sorted(
                [{"exDate": d["exDate"], "amount": _tw_num(d["amount"]), "payDate": d.get("paymentDate")}
                 for d in (j.get("dividends") or []) if d.get("exDate") and _tw_num(d.get("amount")) is not None],
                key=lambda x: x["exDate"], reverse=True,
            )[:12]
            fut_div = next((d["exDate"] for d in reversed(dividends) if d["exDate"] >= tp_today), None)
            aum = _tw_num(lm.get("aum"))
            ben = _tw_num(lm.get("beneficiaries"))
            active = None
            if code.endswith("A"):
                for popo_url, extra in [
                    (f"https://popostock.cc/etf/{code}", {"User-Agent": UA}),
                    (f"https://r.jina.ai/https://popostock.cc/etf/{code}", {"User-Agent": UA, "X-Return-Format": "html"}),
                ]:
                    try:
                        p_html = urllib.request.urlopen(urllib.request.Request(popo_url, headers=extra), timeout=8).read().decode("utf-8", "ignore")
                        active = _parse_popo_active(p_html, holdings)
                        if active:
                            break
                    except Exception:
                        continue
            out = {
                "code": code,
                "issuer": info.get("issuer"),
                "listingDate": info.get("launchDate"),
                "benchmark": info.get("trackingIndex") if info.get("trackingIndex") not in (None, "", "不適用") else None,
                "managementFeePct": _tw_num(info.get("managementFee")),
                "custodyFeePct": _tw_num(info.get("custodyFee")),
                "distributionFrequency": freq_map.get(info.get("dividendFrequency")),
                "holdingsDate": h_obj.get("snapshotDate") or lm.get("date"),
                "holdingsCount": len(raw_h) or len(holdings),
                "top10WeightPct": top10,
                "tsmcWeightPct": tsmc,
                "holdings": holdings,
                "industries": industries,
                "aumYi": round(aum / 1e8, 2) if aum is not None else None,
                "beneficiariesWan": round(ben / 1e4, 2) if ben is not None else None,
                "dividends": dividends,
                "nextExDate": fut_div,
            }
            if active:
                out["active"] = active
            return code, out
        except Exception:
            return None

    res_map: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        for res in pool.map(_one, list(dict.fromkeys(codes))):
            if res:
                res_map[res[0]] = res[1]
    return res_map


def fetch_twse_qfiis() -> dict | None:
    """Fetch official TWSE MI_QFIIS foreign shareholding percentage."""
    try:
        j = json.loads(urllib.request.urlopen(urllib.request.Request(
            "https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS?selectType=ALLBUT0999&response=json",
            headers={"User-Agent": UA}), timeout=12).read().decode("utf-8"))
        if j.get("stat") != "OK" or not j.get("data"):
            return None
        raw_d = str(j.get("date", ""))
        fmt_d = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else raw_d
        mp = {}
        for r in j["data"]:
            if len(r) < 8:
                continue
            code = str(r[0]).strip()
            pct = _tw_num(r[7])
            if code and pct is not None:
                mp[code] = round(pct, 2)
        return {"date": fmt_d, "map": mp} if mp else None
    except Exception:
        return None


def fetch_twse_exdiv() -> dict[str, dict]:
    """Fetch upcoming TWSE ex-dividend/ex-right schedule (strictly >= today)."""
    tp_today = dt.datetime.now(TZ_TP).date().isoformat()
    out: dict[str, dict] = {}
    try:
        j = json.loads(urllib.request.urlopen(urllib.request.Request(
            "https://www.twse.com.tw/rwd/zh/exRight/TWT48U?response=json",
            headers={"User-Agent": UA}), timeout=10).read().decode("utf-8"))
        if j.get("stat") != "OK":
            return out
        for r in j.get("data") or []:
            if len(r) < 8:
                continue
            m = re.match(r"(\d{2,3})年(\d{2})月(\d{2})日", str(r[0]).strip())
            if not m:
                continue
            ds = f"{int(m.group(1)) + 1911}-{m.group(2)}-{m.group(3)}"
            if ds < tp_today:
                continue
            code = str(r[1]).strip()
            cash = _tw_num(r[7])
            ex_tp = str(r[3]).strip() or "息"
            if code and (code not in out or ds < out[code]["date"]):
                out[code] = {"date": ds, "cash": round(cash, 4) if cash is not None else None, "type": ex_tp}
    except Exception:
        pass
    return out


def fetch_watch_news(codes: list[str]) -> dict[str, list[dict]]:
    """Fetch latest Cnyes Traditional Chinese news per stock/ETF code."""
    def _one(code: str) -> tuple[str, list[dict]] | None:
        try:
            j = json.loads(urllib.request.urlopen(urllib.request.Request(
                f"https://ess.api.cnyes.com/ess/api/v1/news/keyword?q={urllib.parse.quote(code)}&limit=3",
                headers={"User-Agent": UA, "Referer": "https://news.cnyes.com/"}), timeout=8).read().decode("utf-8"))
            items = []
            for it in (j.get("data") or {}).get("items") or []:
                title = re.sub(r"\s+", " ", str(it.get("title") or "").replace("\u00a0", " ")).strip()
                nid = it.get("newsId")
                pub = it.get("publishAt")
                if not title or not nid:
                    continue
                ds = dt.datetime.fromtimestamp(int(pub), TZ_TP).strftime("%Y-%m-%d %H:%M:%S") if pub else ""
                items.append({"title": title, "link": f"https://news.cnyes.com/news/id/{nid}", "date": ds, "source": "鉅亨網"})
                if len(items) >= 3:
                    break
            return (code, items) if items else None
        except Exception:
            return None

    out: dict[str, list[dict]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        for res in pool.map(_one, list(dict.fromkeys(codes))):
            if res:
                out[res[0]] = res[1]
    return out


def fetch_night_prev(nc: dict | None = None, now: dt.datetime | None = None) -> dict:
    """Fetch TAIFEX night/day session history (up to 22 nights) for TX, CDF, NYF while preserving latest near-contract compatibility."""
    nc = nc or near_contract(now=now)
    tp_now = (now or dt.datetime.now(TZ_TP)).astimezone(TZ_TP)
    # TAIFEX futDataDown enforces ~30-day max range per request; query two 25-day windows (~50d) to cover >=22 trading nights across holidays/rollover.
    windows = [
        (tp_now - dt.timedelta(days=50), tp_now - dt.timedelta(days=26)),
        (tp_now - dt.timedelta(days=25), tp_now),
    ]
    out: dict[str, dict] = {}
    for cid in ("TX", "CDF", "NYF"):
        try:
            pos_near: dict[str, dict] = {}
            aft_near: dict[str, dict] = {}
            aft_active: dict[str, dict] = {}
            for w_start, w_end in windows:
                try:
                    payload = urllib.parse.urlencode({
                        "down_type": "1",
                        "commodity_id": cid,
                        "queryStartDate": w_start.strftime("%Y/%m/%d"),
                        "queryEndDate": w_end.strftime("%Y/%m/%d"),
                    }).encode()
                    req = urllib.request.Request(
                        "https://www.taifex.com.tw/cht/3/futDataDown",
                        data=payload,
                        headers={"User-Agent": UA, "Referer": "https://www.taifex.com.tw/cht/3/futDailyMarketReport"},
                    )
                    txt = urllib.request.urlopen(req, timeout=10).read().decode("ms950", "ignore")
                except Exception:
                    continue
                for line in txt.splitlines()[1:]:
                    cols = [c.strip() for c in line.split(",")]
                    if len(cols) < 18 or cols[1] != cid or "/" in cols[2]:
                        continue
                    ds = cols[0].replace("/", "-")
                    c = _tw_num(cols[6])
                    if len(ds) != 10 or c is None:
                        continue
                    row = {
                        "date": ds, "open": _tw_num(cols[3]) or c, "high": _tw_num(cols[4]) or c,
                        "low": _tw_num(cols[5]) or c, "close": c, "volume": int(round(_tw_num(cols[9]) or 0)),
                        "settlement": _tw_num(cols[10]) or 0, "contract": cols[2], "oi": int(round(_tw_num(cols[11]) or 0)),
                    }
                    is_near = cols[2] == nc["ym"]
                    if cols[17] == "一般" and is_near:
                        pos_near[ds] = row
                    elif cols[17] == "盤後":
                        if is_near:
                            aft_near[ds] = row
                        prev_best = aft_active.get(ds)
                        if prev_best is None or row["volume"] > prev_best["volume"] or (row["volume"] == prev_best["volume"] and is_near):
                            aft_active[ds] = row
            aft_merged = dict(aft_active)
            # Only prefer near-contract on the latest trading night (avoid overwriting pre-rollover dates with tiny far-month volumes)
            if aft_near:
                latest_near_d = max(aft_near)
                if not aft_merged or latest_near_d >= max(aft_merged):
                    aft_merged[latest_near_d] = aft_near[latest_near_d]
            aft_rows = [aft_merged[d] for d in sorted(aft_merged)][-22:]
            pos_rows = [pos_near[d] for d in sorted(pos_near)][-22:]
            hist_rows = [
                {
                    "date": r["date"],
                    "close": r["close"],
                    "vol": r["volume"],
                    "volume": r["volume"],
                    "contract": r["contract"],
                }
                for r in [aft_active[d] for d in sorted(aft_active)][-22:]
            ]
            if pos_rows or aft_rows:
                out[cid] = {"after": aft_rows, "position": pos_rows, "history": hist_rows}
        except Exception:
            continue
    return out


def fetch_index_fx_daily_bars() -> dict[str, list[list]]:
    """Fetch recent daily OHLCV bars for TAIEX, TPEX, TX (regular session), and USDTWD."""
    out: dict[str, list[list]] = {}
    tp_now = dt.datetime.now(TZ_TP)
    months = [tp_now.strftime("%Y%m01")]
    prev_m = (tp_now.replace(day=1) - dt.timedelta(days=1)).strftime("%Y%m01")
    if prev_m != months[0]:
        months.insert(0, prev_m)
    # 1. TAIEX from TWSE MI_5MINS_HIST + FMTQIK
    try:
        ohlc_mp: dict[str, list] = {}
        vol_mp: dict[str, int] = {}
        for ym in months:
            try:
                j1 = json.loads(urllib.request.urlopen(urllib.request.Request(
                    f"https://www.twse.com.tw/indicesReport/MI_5MINS_HIST?date={ym}&response=json", headers={"User-Agent": UA}), timeout=8).read().decode("utf-8"))
                for r in j1.get("data") or []:
                    ds = _roc_slash_to_iso(r[0]) if len(r) >= 5 else None
                    o, h, l, c = (_tw_num(r[i]) for i in range(1, 5)) if ds else (None, None, None, None)
                    if ds and c is not None:
                        ohlc_mp[ds] = [o or c, h or c, l or c, c]
            except Exception:
                pass
            try:
                j2 = json.loads(urllib.request.urlopen(urllib.request.Request(
                    f"https://www.twse.com.tw/exchangeReport/FMTQIK?date={ym}&response=json", headers={"User-Agent": UA}), timeout=8).read().decode("utf-8"))
                for r in j2.get("data") or []:
                    ds = _roc_slash_to_iso(r[0]) if len(r) >= 2 else None
                    v = _tw_num(r[1]) if ds else None
                    if ds and v is not None:
                        vol_mp[ds] = int(round(v))
            except Exception:
                pass
        if ohlc_mp:
            out["TAIEX"] = [[ds, *ohlc_mp[ds], vol_mp.get(ds)] for ds in sorted(ohlc_mp)]
    except Exception:
        pass
    # 2. TPEX from TPEX OpenAPI tpex_index + official tradingIndex daily volume (lots * 1000 = shares)
    try:
        tpex_vol_mp: dict[str, int] = {}
        for ym in months:
            try:
                ym_slash = f"{ym[:4]}/{ym[4:6]}/01"
                jv = json.loads(urllib.request.urlopen(urllib.request.Request(
                    f"https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingIndex?date={ym_slash}&response=json",
                    headers={"User-Agent": UA}), timeout=8).read().decode("utf-8"))
                for tbl in jv.get("tables") or []:
                    for r in tbl.get("data") or []:
                        ds = _roc_slash_to_iso(r[0]) if len(r) >= 2 else None
                        lots = _tw_num(r[1]) if ds else None
                        if ds and lots is not None:
                            tpex_vol_mp[ds] = int(round(lots * 1000))
            except Exception:
                pass
        rows = json.loads(urllib.request.urlopen(urllib.request.Request(
            "https://www.tpex.org.tw/openapi/v1/tpex_index", headers={"User-Agent": UA}), timeout=8).read().decode("utf-8"))
        tpex_bars = []
        for r in rows if isinstance(rows, list) else []:
            raw_d = str(r.get("Date", "")).strip()
            if len(raw_d) != 8:
                continue
            ds = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}"
            o, h, l, c = _tw_num(r.get("Open")), _tw_num(r.get("High")), _tw_num(r.get("Low")), _tw_num(r.get("Close"))
            if c is not None:
                tpex_bars.append([ds, o or c, h or c, l or c, c, tpex_vol_mp.get(ds)])
        if tpex_bars:
            out["TPEX"] = sorted(tpex_bars, key=lambda x: x[0])
    except Exception:
        pass
    # 3. TX day-session from TAIFEX futDataDown CSV (fallback to FinMind TaiwanFuturesDaily if TAIFEX WAF returns 403)
    q_start = (tp_now - dt.timedelta(days=25)).strftime("%Y/%m/%d")
    q_end = tp_now.strftime("%Y/%m/%d")
    today_ds = tp_now.date().isoformat()
    payload = urllib.parse.urlencode({"down_type": "1", "commodity_id": "TX", "queryStartDate": q_start, "queryEndDate": q_end}).encode()
    for _attempt in range(3):
        try:
            req = urllib.request.Request("https://www.taifex.com.tw/cht/3/futDataDown", data=payload,
                headers={"User-Agent": UA, "Referer": "https://www.taifex.com.tw/cht/3/futDailyMarketReport"})
            txt = urllib.request.urlopen(req, timeout=15).read().decode("ms950", "ignore")
            if txt.lstrip().startswith("<"):
                raise ValueError("TAIFEX returned HTML error page")
            by_date: dict[str, tuple[int, list]] = {}
            for line in txt.splitlines()[1:]:
                cols = [c.strip() for c in line.split(",")]
                if len(cols) < 18 or cols[1] != "TX" or cols[17] != "一般" or "/" in cols[2]:
                    continue
                ds = cols[0].replace("/", "-")
                if len(ds) != 10 or ds > today_ds:
                    continue
                o, h, l, c = _tw_num(cols[3]), _tw_num(cols[4]), _tw_num(cols[5]), _tw_num(cols[6])
                vol, settle, oi = _tw_num(cols[9]), _tw_num(cols[10]), _tw_num(cols[11]) or 0
                if c is None:
                    continue
                oi_i = int(round(oi))
                if ds not in by_date or oi_i > by_date[ds][0]:
                    by_date[ds] = (oi_i, [ds, int(round(o or c)), int(round(h or c)), int(round(l or c)), int(round(c)), int(round(vol or 0)), settle, cols[2]])
            if by_date:
                out["TX"] = [by_date[d][1] for d in sorted(by_date)]
                break
        except urllib.error.HTTPError as e:
            if e.code == 403:
                break
            if _attempt < 2:
                time.sleep(1.5 * (_attempt + 1))
        except Exception:
            if _attempt < 2:
                time.sleep(1.5 * (_attempt + 1))
    if "TX" not in out:
        try:
            fm_start = (tp_now - dt.timedelta(days=30)).date().isoformat()
            fm_url = f"https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesDaily&data_id=TX&start_date={fm_start}"
            fm_j = json.loads(urllib.request.urlopen(urllib.request.Request(fm_url, headers={"User-Agent": UA}), timeout=12).read().decode("utf-8"))
            by_date_fm: dict[str, tuple[int, list]] = {}
            for r in fm_j.get("data") or []:
                if r.get("trading_session") != "position":
                    continue
                cd = str(r.get("contract_date") or "").strip()
                ds = str(r.get("date") or "").strip()
                if not cd or "/" in cd or len(ds) != 10 or ds > today_ds:
                    continue
                c = _tw_num(r.get("close"))
                if c is None or c <= 0:
                    continue
                o = _tw_num(r.get("open")) or c
                h = _tw_num(r.get("max")) or c
                l = _tw_num(r.get("min")) or c
                vol = _tw_num(r.get("volume")) or 0
                settle = _tw_num(r.get("settlement_price"))
                oi_i = int(round(_tw_num(r.get("open_interest")) or 0))
                if ds not in by_date_fm or oi_i > by_date_fm[ds][0]:
                    by_date_fm[ds] = (oi_i, [ds, int(round(o)), int(round(h if h > 0 else c)), int(round(l if l > 0 else c)), int(round(c)), int(round(vol)), settle, cd])
            if by_date_fm:
                out["TX"] = [by_date_fm[d][1] for d in sorted(by_date_fm)]
        except Exception:
            pass
    # 4. USDTWD from Yahoo TWD=X 1d
    try:
        j = json.loads(urllib.request.urlopen(urllib.request.Request(
            "https://query1.finance.yahoo.com/v8/finance/chart/TWD=X?range=1mo&interval=1d", headers={"User-Agent": UA}), timeout=8).read().decode("utf-8"))
        r0 = (j.get("chart", {}).get("result") or [None])[0]
        if r0:
            ts = r0.get("timestamp") or []
            q = (r0.get("indicators", {}).get("quote") or [{}])[0]
            opens, highs, lows, closes = q.get("open") or [], q.get("high") or [], q.get("low") or [], q.get("close") or []
            fx_bars = []
            for i, t in enumerate(ts):
                c = closes[i] if i < len(closes) else None
                if t is None or c is None:
                    continue
                ds = dt.datetime.fromtimestamp(int(t), TZ_TP).date().isoformat()
                o = opens[i] if i < len(opens) and opens[i] is not None else c
                h = highs[i] if i < len(highs) and highs[i] is not None else max(o, c)
                l = lows[i] if i < len(lows) and lows[i] is not None else min(o, c)
                fx_bars.append([ds, round(float(o), 3), round(float(h), 3), round(float(l), 3), round(float(c), 3), 0])
            if fx_bars:
                out["USDTWD"] = fx_bars
    except Exception:
        pass
    return out


def fetch_twse_market_stats() -> list[dict] | None:
    """Fetch official TWSE MI_INDEX market turnover & advance/decline statistics."""
    try:
        req = urllib.request.Request(
            "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=MS&response=json",
            headers={"User-Agent": UA},
        )
        j = json.loads(urllib.request.urlopen(req, timeout=10).read().decode("utf-8"))
        if j.get("stat") != "OK":
            return None
        raw_d = str(j.get("date", "")).strip()
        fmt_d = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else None
        out = []
        for t in j.get("tables") or []:
            title = str(t.get("title") or "")
            if ("大盤統計資訊" in title or "漲跌證券數合計" in title) and t.get("data"):
                item = {"title": title, "fields": t.get("fields") or [], "data": t["data"]}
                if fmt_d:
                    item["date"] = fmt_d
                out.append(item)
        return out or None
    except Exception:
        return None


def _fetch_taifex_foreign_oi_csv(cal: dict | None = None, today: dt.date | None = None) -> dict | None:
    """Fetch foreign institutional net TX futures OI (latest + up to 20 trading-day history) from TAIFEX official CSV."""
    base_today = today or dt.datetime.now(TZ_TP).date()
    # TAIFEX futContractsDateDown rejects non-trading queryEndDate (weekends/holidays);
    # walk back up to 20 calendar days using is_trading_day() (supports 9-11 day Lunar New Year breaks)
    # and query a 30-day window so intermediate trading days are always filled.
    tried = 0
    blocked_403 = False
    for back in range(0, 21):
        if blocked_403:
            break
        end_d = base_today - dt.timedelta(days=back)
        ds_end = end_d.isoformat()
        st = is_trading_day(ds_end, cal)
        if st is False or (st is None and end_d.weekday() >= 5):
            continue
        tried += 1
        if tried > 8:
            break
        start_d = end_d - dt.timedelta(days=30)
        for _attempt in range(2):
            try:
                body = urllib.parse.urlencode({
                    "queryStartDate": start_d.strftime("%Y/%m/%d"),
                    "queryEndDate": end_d.strftime("%Y/%m/%d"),
                    "commodityId": "TXF",
                }).encode("utf-8")
                req = urllib.request.Request(
                    "https://www.taifex.com.tw/cht/3/futContractsDateDown",
                    data=body,
                    headers={"User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded"},
                )
                raw = urllib.request.urlopen(req, timeout=15).read().decode("cp950", errors="replace")
                if raw.lstrip().startswith("<"):
                    raise ValueError("TAIFEX returned HTML error page")
                by_date: dict[str, dict] = {}
                for line in raw.splitlines()[1:]:
                    cols = [c.strip() for c in line.split(",")]
                    if len(cols) >= 14 and cols[1] == "臺股期貨" and "外資" in cols[2]:
                        d_str = cols[0].replace("/", "-")
                        net = _tw_num(cols[13])
                        if len(d_str) == 10 and net is not None:
                            by_date[d_str] = {"date": d_str, "net": int(round(net))}
                if by_date:
                    history = [by_date[d] for d in sorted(by_date)][-20:]
                    latest = history[-1]
                    return {"date": latest["date"], "net": latest["net"], "history": history}
                break
            except urllib.error.HTTPError as e:
                if e.code == 403:
                    blocked_403 = True
                    break
                if _attempt == 0:
                    time.sleep(1.5)
            except Exception:
                if _attempt == 0:
                    time.sleep(1.5)
    # Fallback: FinMind TaiwanFuturesInstitutionalInvestors (when TAIFEX CSV is blocked by WAF 403)
    try:
        fm_start = (base_today - dt.timedelta(days=35)).isoformat()
        today_ds = base_today.isoformat()
        fm_url = f"https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesInstitutionalInvestors&data_id=TX&start_date={fm_start}"
        fm_j = json.loads(urllib.request.urlopen(urllib.request.Request(fm_url, headers={"User-Agent": UA}), timeout=12).read().decode("utf-8"))
        by_date_fm: dict[str, dict] = {}
        for r in fm_j.get("data") or []:
            inv = str(r.get("institutional_investors") or "")
            if "外資" not in inv and "Foreign" not in inv:
                continue
            d_str = str(r.get("date") or "").strip()
            if len(d_str) != 10 or d_str > today_ds:
                continue
            long_oi = _tw_num(r.get("long_open_interest_balance_volume"))
            short_oi = _tw_num(r.get("short_open_interest_balance_volume"))
            if long_oi is not None and short_oi is not None:
                by_date_fm[d_str] = {"date": d_str, "net": int(round(long_oi - short_oi))}
        if by_date_fm:
            history = [by_date_fm[d] for d in sorted(by_date_fm)][-20:]
            latest = history[-1]
            return {"date": latest["date"], "net": latest["net"], "history": history}
    except Exception:
        pass
    return None


def fetch_taifex_foreign_oi(cal: dict | None = None, today: dt.date | None = None) -> dict | None:
    """Fetch foreign institutional net TX futures OI (official 30d CSV history merged with OpenAPI latest)."""
    csv_res = _fetch_taifex_foreign_oi_csv(cal=cal, today=today)
    oa_res: dict | None = None
    try:
        req = urllib.request.Request(
            "https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate",
            headers={"User-Agent": UA},
        )
        rows = json.loads(urllib.request.urlopen(req, timeout=12).read().decode("utf-8"))
        for r in rows:
            if str(r.get("ContractCode", "")).strip() == "臺股期貨" and "外資" in str(r.get("Item", "")):
                raw_d = str(r.get("Date", "")).strip()
                fmt_d = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else raw_d
                net = _tw_num(r.get("OpenInterest(Net)"))
                if net is not None:
                    oa_res = {"date": fmt_d, "net": int(round(net))}
                    break
    except Exception:
        pass
    by_date: dict[str, dict] = {}
    if csv_res:
        for row in csv_res.get("history") or [csv_res]:
            if isinstance(row, dict) and row.get("date") and row.get("net") is not None:
                by_date[row["date"]] = {"date": row["date"], "net": int(round(row["net"]))}
    if oa_res and oa_res.get("date") and oa_res.get("net") is not None:
        by_date.setdefault(oa_res["date"], {"date": oa_res["date"], "net": int(round(oa_res["net"]))})
    if not by_date:
        return None
    history = [by_date[d] for d in sorted(by_date)][-20:]
    latest = history[-1]
    return {"date": latest["date"], "net": latest["net"], "history": history}


def fetch_twse_close_all(date_ymd: str | None = None) -> dict | None:
    """Fetch TWSE MI_INDEX ALLBUT0999 closing prices & OHLCV for a given YYYYMMDD date."""
    url = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json"
    if date_ymd:
        url += f"&date={date_ymd}"
    for _ in range(2):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            j = json.loads(urllib.request.urlopen(req, timeout=15).read().decode("utf-8"))
            if j.get("stat") != "OK":
                continue
            raw_d = str(j.get("date", ""))
            fmt_d = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else raw_d
            tbl = next((t for t in (j.get("tables") or []) if len(t.get("data") or []) > 500), None)
            if not tbl:
                return None
            close_mp, ohlcv_mp = {}, {}
            for r in tbl["data"]:
                code = str(r[0]).strip()
                c = _tw_num(r[8]) if len(r) > 8 else None
                if not code or c is None:
                    continue
                close_mp[code] = c
                o = _tw_num(r[5]) or c
                h = _tw_num(r[6]) or max(o, c)
                l = _tw_num(r[7]) or min(o, c)
                v = _tw_num(r[2])
                ohlcv_mp[code] = [o, h, l, c, int(round(v)) if v is not None else None]
            return {"date": fmt_d, "close": close_mp, "ohlcv": ohlcv_mp}
        except Exception:
            continue
    return None


def fetch_tpex_insti(date_ymd: str) -> dict | None:
    """Fetch TPEX (OTC) daily 3-institutional buy/sell shares for YYYYMMDD."""
    date_slash = f"{date_ymd[:4]}/{date_ymd[4:6]}/{date_ymd[6:8]}"
    url = f"https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date={date_slash}&id=&response=json"
    for _ in range(2):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            j = json.loads(urllib.request.urlopen(req, timeout=12).read().decode("utf-8"))
            if str(j.get("date", "")) != date_ymd:
                continue
            rows = (j.get("tables") or [{}])[0].get("data") or []
            if not rows:
                continue
            fmt_d = f"{date_ymd[:4]}-{date_ymd[4:6]}-{date_ymd[6:8]}"
            mp, shares_mp = {}, {}
            for r in rows:
                if len(r) < 24:
                    continue
                code = str(r[0]).strip()
                if not code:
                    continue
                f_sh = _tw_num(r[10]) or 0.0
                t_sh = _tw_num(r[13]) or 0.0
                d_sh = _tw_num(r[22]) or 0.0
                shares_mp[code] = [f_sh, t_sh, d_sh]
                mp[code] = [round(f_sh / 1000), round(t_sh / 1000), round(d_sh / 1000)]
            return {"date": fmt_d, "map": mp, "shares": shares_mp}
        except Exception:
            continue
    return None


def fetch_tpex_close(date_ymd: str) -> dict | None:
    """Fetch TPEX (OTC) daily closing prices & OHLCV for YYYYMMDD."""
    date_slash = f"{date_ymd[:4]}/{date_ymd[4:6]}/{date_ymd[6:8]}"
    url = f"https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date={date_slash}&id=&response=json"
    for _ in range(2):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            j = json.loads(urllib.request.urlopen(req, timeout=12).read().decode("utf-8"))
            if str(j.get("date", "")) != date_ymd:
                continue
            rows = (j.get("tables") or [{}])[0].get("data") or []
            if not rows:
                continue
            fmt_d = f"{date_ymd[:4]}-{date_ymd[4:6]}-{date_ymd[6:8]}"
            close_mp, ohlcv_mp = {}, {}
            for r in rows:
                if len(r) < 9:
                    continue
                code = str(r[0]).strip()
                c = _tw_num(r[2])
                if not code or c is None:
                    continue
                close_mp[code] = c
                o = _tw_num(r[4]) or c
                h = _tw_num(r[5]) or max(o, c)
                l = _tw_num(r[6]) or min(o, c)
                v = _tw_num(r[8])
                ohlcv_mp[code] = [o, h, l, c, int(round(v)) if v is not None else None]
            return {"date": fmt_d, "close": close_mp, "ohlcv": ohlcv_mp}
        except Exception:
            continue
    return None


def _load_or_fetch_market_day(ds: str, cache_dir: Path | None) -> dict | None:
    """Load cached TWSE+TPEX day bundle or fetch live; only cache complete TWSE+TPEX days."""
    ymd = ds.replace("-", "")
    cpath = (cache_dir / f"{ds}.json") if cache_dir else None
    if cpath and cpath.exists():
        try:
            cached = json.loads(cpath.read_text(encoding="utf-8"))
            if cached.get("date") == ds and cached.get("twseOk") and cached.get("tpexOk"):
                return cached
        except Exception:
            pass
    t86 = fetch_twse_t86(ymd, include_shares=True)
    cls = fetch_twse_close_all(ymd)
    if not t86 or not cls or t86["date"] != ds or cls["date"] != ds:
        return None
    tpex_i = fetch_tpex_insti(ymd)
    tpex_c = fetch_tpex_close(ymd)
    tpex_ok = bool(tpex_i and tpex_c and tpex_i["date"] == ds and tpex_c["date"] == ds)

    shares_mp = dict(t86["shares"])
    lots_mp = dict(t86["map"])
    close_mp = dict(cls["close"])
    ohlcv_mp = dict(cls["ohlcv"])
    twse_codes = set(t86["shares"].keys())
    if tpex_ok:
        for k, v in tpex_i["shares"].items():
            shares_mp.setdefault(k, v)
        for k, v in tpex_i["map"].items():
            lots_mp.setdefault(k, v)
        for k, v in tpex_c["close"].items():
            close_mp.setdefault(k, v)
        for k, v in tpex_c["ohlcv"].items():
            ohlcv_mp.setdefault(k, v)

    bundle = {
        "date": ds, "twseOk": True, "tpexOk": tpex_ok, "twseCodes": sorted(twse_codes),
        "shares": shares_mp, "lots": lots_mp, "close": close_mp, "ohlcv": ohlcv_mp,
    }
    if cpath and tpex_ok:
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
            cpath.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        except Exception:
            pass
    return bundle


def rebuild_sector_exact_20d(
    sector: dict, chip: dict, cache_dir: Path | None = None
) -> tuple[dict, dict, dict[str, list], dict[str, dict], dict]:
    """Rebuild exact 20-trading-day TWSE+TPEX sector flows, constituents, chip table, bars & inst (zero decay approx)."""
    if not sector:
        return sector, chip, {}, {}, {}
    today = dt.datetime.now(TZ_TP).date()
    candidates = []
    cur = today
    while len(candidates) < 35:
        if cur.weekday() < 5:
            candidates.append(cur.isoformat())
        cur -= dt.timedelta(days=1)

    bundles: list[dict] = []
    # Fetch in small batches chronologically backward until we have 20 valid trading days
    for i in range(0, len(candidates), 5):
        if len(bundles) >= 20:
            break
        batch = candidates[i : i + 5]
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            res = list(pool.map(lambda ds: _load_or_fetch_market_day(ds, cache_dir), batch))
        for b in res:
            if b:
                bundles.append(b)
                if len(bundles) >= 20:
                    break

    if not bundles:
        return sector, chip, {}, {}, {}
    bundles.sort(key=lambda x: x["date"])
    bundles = bundles[-20:]
    dates_20 = [b["date"] for b in bundles]
    latest_b = bundles[-1]
    latest_ds = latest_b["date"]

    # Expand official sectors to full industry constituent roster from TWSE/TPEX metadata
    ind_meta = fetch_stock_industries()
    official_full_map: dict[int, list[dict]] = {}
    if ind_meta:
        import collections
        for idx_s, sec in enumerate(sector.get("official") or []):
            old_cons = {c["code"]: c for c in (sec.get("constituents") or [])}
            inds = [ind_meta[c][1] for c in old_cons if c in ind_meta]
            mkts = {ind_meta[c][0] for c in old_cons if c in ind_meta}
            if inds and mkts:
                target_ind = collections.Counter(inds).most_common(1)[0][0]
                expanded = []
                for c_code, (mkt, ic, nm) in ind_meta.items():
                    if ic == target_ind and mkt in mkts:
                        expanded.append(old_cons.get(c_code) or {"code": c_code, "name": nm, "close": None, "amt1Yi": 0, "amt5Yi": 0, "amt20Yi": 0, "lots1": 0, "lots5": 0, "lots20": 0, "foreignHoldPct": None})
                if len(expanded) >= len(old_cons):
                    official_full_map[idx_s] = expanded
                    sec["stockCount"] = len(expanded)

    # Collect unique codes across all sectors & chip to index 20-day series cleanly
    con_daily: dict[str, list[tuple[float, float, float, int]]] = {}
    all_codes = set(chip.keys()) if chip else set()
    for idx_s, sec in enumerate(sector.get("official") or []):
        for con in official_full_map.get(idx_s, sec.get("constituents") or []):
            all_codes.add(con["code"])
    for sec in sector.get("thematic") or []:
        for con in sec.get("constituents") or []:
            all_codes.add(con["code"])

    for code in all_codes:
        series = []
        for b in bundles:
            px = b["close"].get(code)
            sh = b["shares"].get(code)
            lt = b["lots"].get(code)
            if px and sh:
                cf = sh[0] * px / 1e8
                ct = sh[1] * px / 1e8
                cd = sh[2] * px / 1e8
                l1 = int(sum(lt)) if lt else 0
                series.append((cf, ct, cd, l1))
            else:
                series.append((0.0, 0.0, 0.0, 0))
        con_daily[code] = series

    # Update every sector & constituent from exact 20-day series
    for is_off, sec_list in ((True, sector.get("official") or []), (False, sector.get("thematic") or [])):
        for idx_s, sec in enumerate(sec_list):
            cons = official_full_map.get(idx_s, sec.get("constituents") or []) if is_off else (sec.get("constituents") or [])
            n_days = len(bundles)
            daily = []
            for d_idx in range(n_days):
                f_sum = t_sum = d_sum = 0.0
                for con in cons:
                    cf, ct, cd, _ = con_daily[con["code"]][d_idx]
                    f_sum += cf
                    t_sum += ct
                    d_sum += cd
                daily.append({
                    "date": dates_20[d_idx],
                    "amtYi": round(f_sum + t_sum + d_sum, 2),
                    "foreignYi": round(f_sum, 2),
                    "trustYi": round(t_sum, 2),
                    "dealerYi": round(d_sum, 2),
                    "_raw": (f_sum, t_sum, d_sum),
                })

            for con in cons:
                ser = con_daily[con["code"]]
                latest_px = latest_b["close"].get(con["code"])
                if latest_px:
                    con["close"] = latest_px
                s1 = ser[-1]
                s5 = ser[-5:]
                s20 = ser[-20:]
                con["amt1Yi"] = round(s1[0] + s1[1] + s1[2], 2)
                con["amt5Yi"] = round(sum(x[0] + x[1] + x[2] for x in s5), 2)
                con["amt20Yi"] = round(sum(x[0] + x[1] + x[2] for x in s20), 2)
                con["lots1"] = s1[3]
                con["lots5"] = sum(x[3] for x in s5)
                con["lots20"] = sum(x[3] for x in s20)
            if is_off and idx_s in official_full_map:
                cons.sort(key=lambda c: abs(c.get("amt20Yi") or 0), reverse=True)
                watch_codes = set(chip.keys()) if chip else set()
                kept = cons[:25]
                kept_codes = {c["code"] for c in kept}
                for c in cons[25:]:
                    if c["code"] in watch_codes and c["code"] not in kept_codes:
                        kept.append(c)
                        kept_codes.add(c["code"])
                sec["constituents"] = kept

            f1, t1, d1 = daily[-1]["_raw"]
            f5 = sum(x["_raw"][0] for x in daily[-5:])
            t5 = sum(x["_raw"][1] for x in daily[-5:])
            d5 = sum(x["_raw"][2] for x in daily[-5:])
            f20 = sum(x["_raw"][0] for x in daily[-20:])
            t20 = sum(x["_raw"][1] for x in daily[-20:])
            d20 = sum(x["_raw"][2] for x in daily[-20:])

            for x in daily:
                del x["_raw"]

            amt1 = round(f1 + t1 + d1, 2)
            amt5 = round(f5 + t5 + d5, 2)
            amt20 = round(f20 + t20 + d20, 2)
            mom = round(amt5 / min(5, n_days) - amt20 / n_days, 2)
            quad = "漲潮" if amt5 > 0 and mom > 0 else ("降溫" if amt5 > 0 else ("回流跡象" if mom > 0 else "退潮"))

            sec["daily"] = daily
            sec["amt1Yi"] = amt1
            sec["amt5Yi"] = amt5
            sec["amt20Yi"] = amt20
            sec["foreign1Yi"] = round(f1, 2)
            sec["trust1Yi"] = round(t1, 2)
            sec["dealer1Yi"] = round(d1, 2)
            sec["foreign5Yi"] = round(f5, 2)
            sec["trust5Yi"] = round(t5, 2)
            sec["dealer5Yi"] = round(d5, 2)
            sec["foreign20Yi"] = round(f20, 2)
            sec["trust20Yi"] = round(t20, 2)
            sec["dealer20Yi"] = round(d20, 2)
            sec["momentumYiPerDay"] = mom
            sec["quadrant"] = quad

    sector["dates"] = dates_20
    sector["latestDate"] = latest_ds
    sector["daysCount"] = len(dates_20)
    sector["exact20d"] = True
    sector["otcIncluded"] = bool(latest_b.get("tpexOk"))
    sector["scope"] = "twse+tpex" if latest_b.get("tpexOk") else "twse-only"

    # Exact TWSE-only sum across official constituents on latest day for BFI82U reconciliation
    twse_set = set(latest_b.get("twseCodes") or [])
    off_seen = set()
    twse_f = twse_t = 0.0
    for idx_s, sec in enumerate(sector.get("official") or []):
        for con in official_full_map.get(idx_s, sec.get("constituents") or []):
            c_code = con["code"]
            if c_code in twse_set and c_code not in off_seen:
                off_seen.add(c_code)
                cf, ct, _, _ = con_daily[c_code][-1]
                twse_f += cf
                twse_t += ct
    recon_info = {"date": latest_ds, "twseComputedYi": {"foreign": round(twse_f, 2), "trust": round(twse_t, 2)}}

    # Exact 20-day chip stats for watchlist stocks
    for code, ch in (chip or {}).items():
        ser = con_daily.get(code)
        if not ser:
            continue
        daily_amts = [x[0] + x[1] + x[2] for x in ser]
        daily_lots = [x[3] for x in ser]
        daily_f_lots = [int((b["lots"].get(code) or [0])[0]) for b in bundles]
        cur_lt = latest_b["lots"].get(code) or [0, 0, 0]
        streak = 0
        for v in reversed(daily_lots):
            if v > 0 and streak >= 0:
                streak += 1
            elif v < 0 and streak <= 0:
                streak -= 1
            else:
                break
        f_streak = 0
        for v in reversed(daily_f_lots):
            if v > 0 and f_streak >= 0:
                f_streak += 1
            elif v < 0 and f_streak <= 0:
                f_streak -= 1
            else:
                break
        today_amt = round(daily_amts[-1], 2)
        nz_abs = [abs(a) for a in daily_amts if abs(a) > 0]
        avg_abs = round(sum(nz_abs) / len(nz_abs), 2) if nz_abs else 0.0
        mult = round(abs(today_amt) / avg_abs, 2) if avg_abs > 0 else None
        ch["date"] = latest_ds
        ch["streak"] = streak
        ch["foreignStreak"] = f_streak
        ch["todayAmtYi"] = today_amt
        ch["todayLots"] = int(sum(cur_lt))
        ch["foreignLots"] = int(cur_lt[0])
        ch["trustLots"] = int(cur_lt[1])
        ch["dealerLots"] = int(cur_lt[2])
        ch["avgAbsAmtYi"] = avg_abs
        ch["multiple"] = mult
        ch["flag"] = "異常爆量" if (mult is not None and mult >= 3) else None

    day_bars = {b["date"]: b["ohlcv"] for b in bundles}
    day_inst = {b["date"]: b["lots"] for b in bundles}
    return sector, chip, day_bars, day_inst, recon_info
