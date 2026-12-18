"""P3-B Historical Data Reconstruction & Strict Walk-Forward Backtest.

Pure Python standard-library implementation (no external numerical dependencies).
Strictly evaluates the 08:30 Asia/Taipei pre-market -> next TWSE trading day close
horizon without look-ahead leakage. Does NOT touch frontend/app.js or worker/worker.js.

Usage:
  uv run python scripts/model_backtest.py --fetch
  uv run python scripts/model_backtest.py --offline
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import pathlib
import sys
import time
import urllib.parse
import urllib.request
from typing import Any

ROOT = pathlib.Path(__file__).resolve().parent.parent
BACKTEST_DIR = ROOT / "data" / "backtest"
RAW_DIR = BACKTEST_DIR / "raw"
MANIFEST_PATH = BACKTEST_DIR / "raw_manifest.json"
REPORT_PATH = BACKTEST_DIR / "backtest_report.json"

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)

SCENARIO_NAMES = ("弱勢回測", "區間震盪", "補量上攻")

FEATURES_18: tuple[tuple[str, str, str], ...] = (
    ("txNight", "台指期夜盤漲跌", "%"),
    ("txSpreadSpot", "台指期夜盤相對現貨收盤價差", "%"),
    ("cdfNight", "台積電期貨夜盤漲跌", "%"),
    ("soxRet", "費城半導體漲跌", "%"),
    ("adrGap", "台積電ADR換算溢價（相對現股昨收）", "%"),
    ("vixRet", "VIX 漲跌", "%"),
    ("vixLevel", "VIX 水準", ""),
    ("dxyRet", "美元指數 DXY 漲跌", "%"),
    ("fxRet", "美元兌台幣變化（正=台幣貶）", "%"),
    ("oilRet", "國際油價（WTI）漲跌", "%"),
    ("oiNet", "外資台指期未平倉淨口數", "萬口"),
    ("oiChange", "外資未平倉較前日增減", "千口"),
    ("instTotal", "三大法人買賣超合計（上市）", "億"),
    ("tnxBp", "美債10年殖利率日變化", "bp"),
    ("bias20", "加權 MA20 乖離", "%"),
    ("ret5", "加權近5日漲跌", "%"),
    ("volRatioPrev", "加權昨日量比（對20日均量）", "倍"),
    ("realVol20", "加權20日波動（日報酬標準差）", "%"),
)

A_CLASS_FEATURE_KEYS: tuple[str, ...] = (
    "soxRet",
    "adrGap",
    "vixRet",
    "vixLevel",
    "dxyRet",
    "fxRet",
    "oilRet",
    "tnxBp",
    "bias20",
    "ret5",
    "volRatioPrev",
    "realVol20",
)

ALL_FEATURE_KEYS: tuple[str, ...] = tuple(k for k, _, _ in FEATURES_18)

# Frozen V1 coefficients verbatim from frontend/app.js (L507-516) for reconstruction evaluation only.
V1_FROZEN_MODEL: dict[str, Any] = {
    "version": 1,
    "calibratedAt": "2026-12-15",
    "trainStart": "2019-01-02",
    "trainEnd": "2026-12-11",
    "sampleN": 1915,
    "baseRates": [0.259, 0.4935, 0.2475],
    "mu": [
        0.0726, -0.0625, 0.1343, 0.1581, 10.5988, 0.1936, 20.0097, 0.0074, 0.0041,
        -0.1577, -0.7575, -0.0747, -37.8311, 0.1151, 0.705, 0.3989, 1.0183, 1.1266,
    ],
    "sd": [
        0.9227, 1.0071, 1.5519, 2.4404, 7.162, 8.4117, 7.3296, 0.4177, 0.3935,
        8.1696, 3.6514, 3.1708, 307.9981, 5.8313, 3.2396, 2.9512, 0.2048, 0.61,
    ],
    "W": [
        [-0.546, -0.08, 0.626],
        [-0.4, 0.057, 0.344],
        [-0.057, 0.193, -0.136],
        [-0.132, 0.026, 0.106],
        [-0.15, -0.077, 0.227],
        [0.077, -0.016, -0.062],
        [0.134, -0.148, 0.014],
        [0.16, -0.003, -0.157],
        [-0.019, -0.05, 0.068],
        [-0.19, 0.055, 0.135],
        [-0.296, 0.099, 0.197],
        [-0.047, -0.046, 0.094],
        [-0.143, -0.01, 0.153],
        [0.113, -0.015, -0.098],
        [-0.138, -0.009, 0.148],
        [0.154, -0.016, -0.138],
        [-0.116, -0.067, 0.182],
        [-0.03, 0.171, -0.141],
    ],
    "b": [-0.309, 0.695, -0.386],
    "alpha": 0.1,
    "reportedOos": {
        "period": "2022–2026",
        "n": 1186,
        "acc": 57.8,
        "baseAcc": 45.7,
        "brier": 0.531,
        "baseBrier": 0.653,
    },
}

YAHOO_SYMBOLS: tuple[dict[str, str], ...] = (
    {"key": "yf_twii", "symbol": "^TWII", "tz": "Asia/Taipei", "closeLocal": "13:30:00", "role": "cross_check"},
    {"key": "yf_2330", "symbol": "2330.TW", "tz": "Asia/Taipei", "closeLocal": "13:30:00", "role": "feature"},
    {"key": "yf_sox", "symbol": "^SOX", "tz": "America/New_York", "closeLocal": "16:00:00", "role": "feature"},
    {"key": "yf_tsm", "symbol": "TSM", "tz": "America/New_York", "closeLocal": "16:00:00", "role": "feature"},
    {"key": "yf_vix", "symbol": "^VIX", "tz": "America/Chicago", "closeLocal": "15:15:00", "role": "feature"},
    {"key": "yf_dxy", "symbol": "DX-Y.NYB", "tz": "America/New_York", "closeLocal": "17:00:00", "role": "feature"},
    {"key": "yf_twd", "symbol": "TWD=X", "tz": "Europe/London", "closeLocal": "23:59:00", "role": "feature"},
    {"key": "yf_wti", "symbol": "CL=F", "tz": "America/New_York", "closeLocal": "14:30:00", "role": "feature"},
    {"key": "yf_tnx", "symbol": "^TNX", "tz": "America/Chicago", "closeLocal": "15:00:00", "role": "feature"},
)

# Pre-specified expanding-window splits (4 annual walk-forward folds + 1 untouched final holdout).
WALK_FORWARD_SPLITS: tuple[dict[str, str], ...] = (
    {"name": "Fold1_2022", "kind": "walk_forward", "trainStart": "2019-01-02", "trainEnd": "2021-12-31", "testStart": "2022-01-01", "testEnd": "2022-12-31"},
    {"name": "Fold2_2023", "kind": "walk_forward", "trainStart": "2019-01-02", "trainEnd": "2022-12-31", "testStart": "2023-01-01", "testEnd": "2023-12-31"},
    {"name": "Fold3_2024", "kind": "walk_forward", "trainStart": "2019-01-02", "trainEnd": "2023-12-31", "testStart": "2024-01-01", "testEnd": "2024-12-31"},
    {"name": "Fold4_2025", "kind": "walk_forward", "trainStart": "2019-01-02", "trainEnd": "2024-12-31", "testStart": "2025-01-01", "testEnd": "2025-12-31"},
    {"name": "Holdout_2026", "kind": "final_holdout", "trainStart": "2019-01-02", "trainEnd": "2025-12-31", "testStart": "2026-01-01", "testEnd": "2026-12-31"},
)


# ---------------------------------------------------------------------------
# Pure stdlib timezone & DST utilities (Windows-safe without external tzdata)
# ---------------------------------------------------------------------------

TZ_TP = dt.timezone(dt.timedelta(hours=8), name="Asia/Taipei")


def _nth_sunday(year: int, month: int, n: int) -> int:
    first = dt.date(year, month, 1)
    first_sun = 1 + (6 - first.weekday()) % 7
    return first_sun + (n - 1) * 7


def _last_sunday(year: int, month: int) -> int:
    if month == 12:
        nxt = dt.date(year + 1, 1, 1)
    else:
        nxt = dt.date(year, month + 1, 1)
    last = nxt - dt.timedelta(days=1)
    return last.day - (last.weekday() + 1) % 7


def tz_for_utc(tz_name: str, utc_dt: dt.datetime) -> dt.timezone:
    """Return fixed UTC offset timezone for a UTC datetime in supported markets."""
    if tz_name == "Asia/Taipei":
        return TZ_TP
    if tz_name in ("America/New_York", "America/Chicago"):
        y = utc_dt.year
        # Standard offset & DST transition in UTC:
        # New York: EST=-5 (2am EST = 07:00 UTC), EDT=-4 (2am EDT = 06:00 UTC)
        # Chicago : CST=-6 (2am CST = 08:00 UTC), CDT=-5 (2am CDT = 07:00 UTC)
        std_h = -5 if tz_name == "America/New_York" else -6
        dst_h = std_h + 1
        mar_sun2 = _nth_sunday(y, 3, 2)
        nov_sun1 = _nth_sunday(y, 11, 1)
        start_utc = dt.datetime(y, 3, mar_sun2, 2 - std_h, 0, tzinfo=dt.timezone.utc)
        end_utc = dt.datetime(y, 11, nov_sun1, 2 - dst_h, 0, tzinfo=dt.timezone.utc)
        if start_utc <= utc_dt < end_utc:
            return dt.timezone(dt.timedelta(hours=dst_h), name="EDT" if std_h == -5 else "CDT")
        return dt.timezone(dt.timedelta(hours=std_h), name="EST" if std_h == -5 else "CST")
    if tz_name == "Europe/London":
        y = utc_dt.year
        mar_last = _last_sunday(y, 3)
        oct_last = _last_sunday(y, 10)
        start_utc = dt.datetime(y, 3, mar_last, 1, 0, tzinfo=dt.timezone.utc)
        end_utc = dt.datetime(y, 10, oct_last, 1, 0, tzinfo=dt.timezone.utc)
        if start_utc <= utc_dt < end_utc:
            return dt.timezone(dt.timedelta(hours=1), name="BST")
        return dt.timezone.utc
    raise ValueError(f"Unsupported timezone: {tz_name}")


def tz_for_local_wall(tz_name: str, local_date: str, local_time: str = "16:00:00") -> dt.timezone:
    """Resolve local wall date+time into a fixed-offset dt.timezone accurately across DST."""
    d = dt.date.fromisoformat(local_date)
    hh, mm, ss = (int(x) for x in local_time.split(":"))
    if tz_name == "Asia/Taipei":
        return TZ_TP
    # First approximate as UTC to determine local day offset, then verify against UTC boundary.
    probe = dt.datetime(d.year, d.month, d.day, hh, mm, ss, tzinfo=dt.timezone.utc)
    if tz_name in ("America/New_York", "America/Chicago"):
        std_h = -5 if tz_name == "America/New_York" else -6
        dst_h = std_h + 1
        # Convert wall time using standard offset first, then refine if in DST window
        cand_utc = probe - dt.timedelta(hours=std_h)
        tz = tz_for_utc(tz_name, cand_utc)
        if tz.utcoffset(None) == dt.timedelta(hours=dst_h):
            return tz
        cand_dst_utc = probe - dt.timedelta(hours=dst_h)
        tz2 = tz_for_utc(tz_name, cand_dst_utc)
        return tz2
    if tz_name == "Europe/London":
        tz = tz_for_utc(tz_name, probe)
        cand_utc = probe - tz.utcoffset(None)
        return tz_for_utc(tz_name, cand_utc)
    raise ValueError(f"Unsupported timezone: {tz_name}")


def local_wall_to_utc_ts(local_date: str, local_time: str, tz_name: str) -> tuple[int, str]:
    """Return (unix_utc_seconds, iso8601_with_offset) for local market wall time."""
    d = dt.date.fromisoformat(local_date)
    hh, mm, ss = (int(x) for x in local_time.split(":"))
    tz = tz_for_local_wall(tz_name, local_date, local_time)
    aware = dt.datetime(d.year, d.month, d.day, hh, mm, ss, tzinfo=tz)
    return int(aware.timestamp()), aware.isoformat()


def taipei_cutoff_ts(target_date: str, cutoff_hms: str = "08:30:00") -> tuple[int, str]:
    return local_wall_to_utc_ts(target_date, cutoff_hms, "Asia/Taipei")


def unix_to_local_date(ts: int, tz_name: str) -> str:
    u = dt.datetime.fromtimestamp(int(ts), tz=dt.timezone.utc)
    tz = tz_for_utc(tz_name, u)
    return u.astimezone(tz).date().isoformat()


# ---------------------------------------------------------------------------
# Fetch & Raw Caching
# ---------------------------------------------------------------------------


def _http_get_json(url: str, timeout: int = 20, retries: int = 2, delay: float = 0.25) -> Any:
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", "ignore")
            return json.loads(raw)
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(delay * (attempt + 1))
    raise RuntimeError(f"HTTP fetch failed for {url}: {last_err}")


def _sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _write_json(path: pathlib.Path, obj: Any) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True)
    path.write_text(text, encoding="utf-8", newline="\n")
    return _sha256_file(path)


def _roc_slash_to_iso(s: str) -> str | None:
    parts = str(s or "").strip().split("/")
    if len(parts) != 3:
        return None
    try:
        y = int(parts[0]) + 1911
        m = int(parts[1])
        d = int(parts[2])
        return dt.date(y, m, d).isoformat()
    except Exception:
        return None


def _num(v: Any) -> float | None:
    if v is None or v == "":
        return None
    try:
        x = float(str(v).replace(",", "").strip())
        return x if math.isfinite(x) else None
    except Exception:
        return None


def fetch_twse_fmtqik(start_ym: str = "201901", end_ym: str = "202612") -> dict[str, Any]:
    sy, sm = int(start_ym[:4]), int(start_ym[4:])
    ey, em = int(end_ym[:4]), int(end_ym[4:])
    months: list[str] = []
    y, m = sy, sm
    while (y, m) <= (ey, em):
        months.append(f"{y:04d}{m:02d}01")
        m += 1
        if m > 12:
            y, m = y + 1, 1

    rows: list[dict[str, Any]] = []
    seen_dates: set[str] = set()
    dup_count = 0
    errors: list[dict[str, str]] = []
    for idx, ym01 in enumerate(months):
        url = f"https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date={ym01}&response=json"
        try:
            j = _http_get_json(url, timeout=15, retries=2, delay=0.35)
            if j.get("stat") != "OK":
                errors.append({"month": ym01[:6], "error": str(j.get("stat") or "not OK")})
                continue
            for r in j.get("data") or []:
                if len(r) < 5:
                    continue
                ds = _roc_slash_to_iso(r[0])
                shares = _num(r[1])
                turnover = _num(r[2])
                close = _num(r[4])
                if not ds or close is None:
                    continue
                if ds in seen_dates:
                    dup_count += 1
                    continue
                seen_dates.add(ds)
                rows.append({
                    "date": ds,
                    "close": close,
                    "volumeShares": int(round(shares)) if shares is not None else None,
                    "turnoverNtd": turnover,
                })
        except Exception as exc:
            errors.append({"month": ym01[:6], "error": str(exc)[:180]})
        if idx < len(months) - 1:
            time.sleep(0.22)

    rows.sort(key=lambda x: x["date"])
    return {
        "source": "TWSE 官方 FMTQIK 市場成交資訊",
        "method": "HTTPS GET /rwd/zh/afterTrading/FMTQIK?date=YYYYMM01&response=json (按月抓取 2019-01..2026-12)",
        "timezone": "Asia/Taipei",
        "closeLocal": "13:30:00",
        "priceBasis": "Official Close Index (未經除權息調整；價格指數不含息)",
        "corporateActionAdjusted": False,
        "postRevisionRisk": "極低（證交所當日盤後公布後基本固定，僅極少數更正公告）",
        "duplicateDates": dup_count,
        "errors": errors,
        "rows": rows,
    }


def fetch_yahoo_daily(spec: dict[str, str], period1: int = 1546300800, period2: int = 1800000000) -> dict[str, Any]:
    sym = spec["symbol"]
    tz_name = spec["tz"]
    url = (
        f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}"
        f"?period1={period1}&period2={period2}&interval=1d"
    )
    j = _http_get_json(url, timeout=20, retries=2, delay=0.4)
    res = (j.get("chart") or {}).get("result") or []
    if not res:
        raise RuntimeError(f"Yahoo returned empty result for {sym}")
    r0 = res[0]
    meta = r0.get("meta") or {}
    reported_tz = meta.get("exchangeTimezoneName") or tz_name
    ts_list = r0.get("timestamp") or []
    quote = ((r0.get("indicators") or {}).get("quote") or [{}])[0]
    adj_list = (((r0.get("indicators") or {}).get("adjclose") or [{}])[0]).get("adjclose")
    closes = quote.get("close") or []
    vols = quote.get("volume") or []

    rows_by_date: dict[str, dict[str, Any]] = {}
    dup_count = 0
    adj_diff_count = 0
    for i, ts in enumerate(ts_list):
        c = closes[i] if i < len(closes) else None
        if c is None or not math.isfinite(float(c)):
            continue
        c_val = float(c)
        adj_val = float(adj_list[i]) if (adj_list and i < len(adj_list) and adj_list[i] is not None and math.isfinite(float(adj_list[i]))) else None
        if adj_val is not None and abs(adj_val - c_val) > 1e-6:
            adj_diff_count += 1
        v_raw = vols[i] if i < len(vols) else None
        v_val = float(v_raw) if (v_raw is not None and math.isfinite(float(v_raw))) else None
        local_date = unix_to_local_date(int(ts), tz_name)
        close_ts, close_iso = local_wall_to_utc_ts(local_date, spec["closeLocal"], tz_name)
        if local_date in rows_by_date:
            dup_count += 1
        rows_by_date[local_date] = {
            "date": local_date,
            "close": c_val,
            "adjclose": adj_val,
            "volume": v_val,
            "rawBarTs": int(ts),
            "closeTs": close_ts,
            "closeIso": close_iso,
        }

    ordered = [rows_by_date[d] for d in sorted(rows_by_date)]
    has_split_or_div_diff = adj_diff_count > 0
    return {
        "key": spec["key"],
        "symbol": sym,
        "source": f"Yahoo Finance v8/finance/chart ({sym})",
        "method": f"HTTPS GET v8/finance/chart/{sym}?period1={period1}&period2={period2}&interval=1d",
        "timezone": tz_name,
        "reportedExchangeTimezoneName": reported_tz,
        "closeLocal": spec["closeLocal"],
        "priceBasis": "Unadjusted Close (indicators.quote[0].close，回測強制不取 adjclose)",
        "corporateActionAdjusted": False,
        "adjcloseDiffDaysObserved": adj_diff_count,
        "postRevisionRisk": (
            "Yahoo quotes.close 通常未經除息回溯調整，但曾遇分割調整或歷史修補；已記錄 adjclose 差異日數供稽核"
            if has_split_or_div_diff
            else "指數量／匯率／期貨無除權息，但 Yahoo 仍可能有盤中未收盤棒或偶發補價"
        ),
        "duplicateDates": dup_count,
        "rows": ordered,
    }


def _finmind_year_chunks(dataset: str, data_id: str | None, start_year: int = 2019, end_year: int = 2026) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    all_rows: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    for y in range(start_year, end_year + 1):
        params = {
            "dataset": dataset,
            "start_date": f"{y}-01-01",
            "end_date": f"{y}-12-31",
        }
        if data_id:
            params["data_id"] = data_id
        url = "https://api.finmindtrade.com/api/v4/data?" + urllib.parse.urlencode(params)
        try:
            j = _http_get_json(url, timeout=25, retries=1, delay=0.5)
            st = j.get("status")
            if st != 200:
                errors.append({"year": y, "status": st, "msg": str(j.get("msg") or "")[:180]})
            else:
                all_rows.extend(j.get("data") or [])
        except Exception as exc:
            errors.append({"year": y, "status": "error", "msg": str(exc)[:180]})
        if y < end_year:
            time.sleep(0.25)
    return all_rows, errors


def _extract_near_futures_series(raw_rows: list[dict[str, Any]], futures_id: str) -> dict[str, Any]:
    """Select strict non-spread monthly front-month day/night sessions and match settlement."""
    pos_by_dc: dict[tuple[str, str], dict[str, Any]] = {}
    after_by_dc: dict[tuple[str, str], dict[str, Any]] = {}
    dup_count = 0

    for r in raw_rows:
        cd = str(r.get("contract_date") or "").strip()
        if "/" in cd or not (len(cd) == 6 and cd.isdigit()):
            continue
        ds = str(r.get("date") or "").strip()
        sess = str(r.get("trading_session") or "").strip()
        if not ds or sess not in ("position", "after_market"):
            continue
        c = _num(r.get("close"))
        if c is None or c <= 0:
            continue
        rec = {
            "date": ds,
            "contract": cd,
            "open": _num(r.get("open")),
            "close": c,
            "settlement": _num(r.get("settlement_price")) or 0.0,
            "volume": int(round(_num(r.get("volume")) or 0)),
        }
        key = (ds, cd)
        bucket = pos_by_dc if sess == "position" else after_by_dc
        if key in bucket:
            dup_count += 1
            if rec["volume"] >= bucket[key]["volume"]:
                bucket[key] = rec
        else:
            bucket[key] = rec

    all_pos_dates = sorted({ds for ds, _ in pos_by_dc})
    pos_contracts_by_date: dict[str, dict[str, dict[str, Any]]] = {}
    for (ds, cd), rec in pos_by_dc.items():
        pos_contracts_by_date.setdefault(ds, {})[cd] = rec

    after_dates = sorted({ds for ds, _ in after_by_dc})
    after_contracts_by_date: dict[str, dict[str, dict[str, Any]]] = {}
    for (ds, cd), rec in after_by_dc.items():
        after_contracts_by_date.setdefault(ds, {})[cd] = rec

    out_rows: list[dict[str, Any]] = []
    unmatched_count = 0
    for ds in after_dates:
        # Preceding day session strictly < ds
        prev_pos_dates = [d for d in all_pos_dates if d < ds]
        if not prev_pos_dates:
            unmatched_count += 1
            continue
        prev_ds = prev_pos_dates[-1]
        prev_map = pos_contracts_by_date.get(prev_ds, {})
        night_map = after_contracts_by_date.get(ds, {})

        # Choose the nearest unexpired monthly contract present in this night session
        # that also has a valid settlement/close reference on prev_ds.
        ym_floor = ds[:4] + ds[5:7]
        candidates = sorted(
            cd for cd, nrec in night_map.items()
            if cd >= ym_floor and nrec["volume"] > 0 and cd in prev_map
        )
        if not candidates:
            # Fallback to any matching contract if volume == 0 (rare early/thin session)
            candidates = sorted(cd for cd in night_map if cd >= ym_floor and cd in prev_map)
        if not candidates:
            unmatched_count += 1
            continue

        chosen_cd = candidates[0]
        nrec = night_map[chosen_cd]
        prec = prev_map[chosen_cd]
        ref_settle = prec["settlement"] if prec["settlement"] > 0 else prec["close"]
        if not ref_settle or ref_settle <= 0:
            unmatched_count += 1
            continue
        ret_pct = (nrec["close"] / ref_settle - 1.0) * 100.0
        out_rows.append({
            "date": ds,
            "prevPosDate": prev_ds,
            "contract": chosen_cd,
            "nightClose": nrec["close"],
            "nightVolume": nrec["volume"],
            "prevSettle": ref_settle,
            "retPct": ret_pct,
        })

    return {
        "futuresId": futures_id,
        "duplicateRows": dup_count,
        "unmatchedAfterDates": unmatched_count,
        "rows": out_rows,
    }


def fetch_finmind_sources() -> dict[str, dict[str, Any]]:
    # 1. instTotal (TaiwanStockTotalInstitutionalInvestors)
    raw_inst, err_inst = _finmind_year_chunks("TaiwanStockTotalInstitutionalInvestors", None)
    by_date_inst: dict[str, float] = {}
    dup_inst = 0
    seen_inst_pairs: set[tuple[str, str]] = set()
    for r in raw_inst:
        name = str(r.get("name") or "").strip()
        ds = str(r.get("date") or "").strip()
        if not ds or name == "total":
            continue
        pair = (ds, name)
        if pair in seen_inst_pairs:
            dup_inst += 1
            continue
        seen_inst_pairs.add(pair)
        buy = _num(r.get("buy")) or 0.0
        sell = _num(r.get("sell")) or 0.0
        by_date_inst[ds] = by_date_inst.get(ds, 0.0) + (buy - sell) / 1e8

    inst_payload = {
        "source": "FinMind TaiwanStockTotalInstitutionalInvestors (轉載證交所 BFI82U 上市三大法人)",
        "method": "HTTPS GET api.finmindtrade.com/api/v4/data?dataset=TaiwanStockTotalInstitutionalInvestors (按年 2019–2026)",
        "timezone": "Asia/Taipei",
        "closeLocal": "15:30:00",
        "priceBasis": "Net Buy/Sell NTD Billion (買賣超金額，億元，排除 total 彙總列避免重複加總)",
        "corporateActionAdjusted": False,
        "postRevisionRisk": "低（證交所盤後公告後極少修訂，但受 FinMind 第三方轉載同步延遲影響）",
        "duplicateDates": dup_inst,
        "errors": err_inst,
        "rows": [{"date": d, "instTotalYi": round(by_date_inst[d], 4)} for d in sorted(by_date_inst)],
    }

    # 2. foreignOi (TaiwanFuturesInstitutionalInvestors TX 外資)
    raw_oi, err_oi = _finmind_year_chunks("TaiwanFuturesInstitutionalInvestors", "TX")
    by_date_oi: dict[str, int] = {}
    dup_oi = 0
    for r in raw_oi:
        if str(r.get("institutional_investors") or "").strip() != "外資":
            continue
        ds = str(r.get("date") or "").strip()
        long_oi = _num(r.get("long_open_interest_balance_volume"))
        short_oi = _num(r.get("short_open_interest_balance_volume"))
        if not ds or long_oi is None or short_oi is None:
            continue
        if ds in by_date_oi:
            dup_oi += 1
        by_date_oi[ds] = int(round(long_oi - short_oi))

    oi_payload = {
        "source": "FinMind TaiwanFuturesInstitutionalInvestors (data_id=TX, 外資)",
        "method": "HTTPS GET api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesInstitutionalInvestors&data_id=TX (按年 2019–2026)",
        "timezone": "Asia/Taipei",
        "closeLocal": "15:30:00",
        "priceBasis": "Net Open Interest Contracts (口，多方未平倉口數 - 空方未平倉口數)",
        "corporateActionAdjusted": False,
        "postRevisionRisk": "低（期交所盤後統計）",
        "duplicateDates": dup_oi,
        "errors": err_oi,
        "rows": [{"date": d, "netOi": by_date_oi[d]} for d in sorted(by_date_oi)],
    }

    # 3. TX Futures Daily (position + after_market)
    raw_tx, err_tx = _finmind_year_chunks("TaiwanFuturesDaily", "TX")
    tx_ext = _extract_near_futures_series(raw_tx, "TX")
    tx_payload = {
        "source": "FinMind TaiwanFuturesDaily (data_id=TX, after_market + position)",
        "method": "HTTPS GET api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesDaily&data_id=TX (按年 2019–2026)",
        "timezone": "Asia/Taipei",
        "closeLocal": "05:00:00",
        "priceBasis": "Near-month single-contract Settlement/Close (未調整連續合約，只取同月份近月合約配對日盤結算價)",
        "corporateActionAdjusted": False,
        "postRevisionRisk": "低（期交所收盤統計；長假首日無夜盤自然缺漏）",
        "duplicateDates": tx_ext["duplicateRows"],
        "unmatchedAfterDates": tx_ext["unmatchedAfterDates"],
        "errors": err_tx,
        "rows": tx_ext["rows"],
    }

    # 4. CDF Futures Daily (TSMC stock futures, after_market launched 2024-01-22)
    raw_cdf, err_cdf = _finmind_year_chunks("TaiwanFuturesDaily", "CDF")
    cdf_ext = _extract_near_futures_series(raw_cdf, "CDF")
    cdf_payload = {
        "source": "FinMind TaiwanFuturesDaily (data_id=CDF, after_market + position)",
        "method": "HTTPS GET api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesDaily&data_id=CDF (按年 2019–2026)",
        "timezone": "Asia/Taipei",
        "closeLocal": "05:00:00",
        "priceBasis": "Near-month single-contract Settlement/Close（期交所台積電期貨夜盤自 2024-01-22 始開辦，此前屬 UNAVAILABLE_NOT_LAUNCHED）",
        "corporateActionAdjusted": False,
        "postRevisionRisk": "低（2024-01-22 以前無夜盤交易，嚴禁回填）",
        "duplicateDates": cdf_ext["duplicateRows"],
        "unmatchedAfterDates": cdf_ext["unmatchedAfterDates"],
        "errors": err_cdf,
        "rows": cdf_ext["rows"],
    }

    return {
        "fm_inst": inst_payload,
        "fm_oi": oi_payload,
        "fm_tx_night": tx_payload,
        "fm_cdf_night": cdf_payload,
    }


def _build_source_manifest_entry(
    key: str,
    payload: dict[str, Any],
    file_path: pathlib.Path,
    sha256: str,
    tw_trading_dates: list[str],
    date_field: str = "date",
) -> dict[str, Any]:
    rows = payload.get("rows") or []
    dates = [r[date_field] for r in rows if r.get(date_field)]
    earliest = dates[0] if dates else None
    latest = dates[-1] if dates else None
    tw_set = set(tw_trading_dates)
    row_set = set(dates)
    if earliest and latest:
        # Missing dates relative to TWSE official trading calendar inside [earliest, latest]
        span_tw = [d for d in tw_trading_dates if earliest <= d <= latest]
        missing_rel = len([d for d in span_tw if d not in row_set])
        # Also missing across full target range 2019-01-02..end
        missing_full = len([d for d in tw_trading_dates if d not in row_set])
    else:
        missing_rel = len(tw_trading_dates)
        missing_full = len(tw_trading_dates)
    return {
        "key": key,
        "source": payload.get("source"),
        "method": payload.get("method"),
        "earliestDate": earliest,
        "latestDate": latest,
        "rowCount": len(rows),
        "missingDatesWithinActiveSpan": missing_rel,
        "missingDatesVsFullTwCalendar": missing_full,
        "duplicateDates": payload.get("duplicateDates", 0),
        "timezone": payload.get("timezone"),
        "priceBasis": payload.get("priceBasis"),
        "corporateActionAdjusted": bool(payload.get("corporateActionAdjusted", False)),
        "adjcloseDiffDaysObserved": payload.get("adjcloseDiffDaysObserved"),
        "postRevisionRisk": payload.get("postRevisionRisk"),
        "rawFile": str(file_path.relative_to(ROOT)).replace("\\", "/"),
        "sha256": sha256,
        "fetchErrors": payload.get("errors") or [],
    }


def fetch_and_cache_all() -> dict[str, Any]:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    datasets: dict[str, tuple[dict[str, Any], pathlib.Path, str]] = {}

    print("[P3-B] Fetching TWSE official FMTQIK (2019-01 .. 2026-12)...", file=sys.stderr)
    twse_fmtqik = fetch_twse_fmtqik("201901", "202612")
    p_twse = RAW_DIR / "twse_fmtqik.json"
    datasets["twse_fmtqik"] = (twse_fmtqik, p_twse, _write_json(p_twse, twse_fmtqik))

    for spec in YAHOO_SYMBOLS:
        print(f"[P3-B] Fetching Yahoo Finance {spec['symbol']}...", file=sys.stderr)
        yd = fetch_yahoo_daily(spec)
        p_y = RAW_DIR / f"{spec['key']}.json"
        datasets[spec["key"]] = (yd, p_y, _write_json(p_y, yd))

    print("[P3-B] Fetching FinMind B-class datasets (instTotal, foreignOi, TX night, CDF night)...", file=sys.stderr)
    fm_all = fetch_finmind_sources()
    for key, payload in fm_all.items():
        p_fm = RAW_DIR / f"{key}.json"
        datasets[key] = (payload, p_fm, _write_json(p_fm, payload))

    tw_dates = [r["date"] for r in twse_fmtqik["rows"]]
    manifest = {
        "generatedAt": dt.datetime.now(TZ_TP).isoformat(),
        "twTradingCalendarSource": "TWSE FMTQIK (derived actual official trading days)",
        "twTradingDateCount": len(tw_dates),
        "twEarliestDate": tw_dates[0] if tw_dates else None,
        "twLatestDate": tw_dates[-1] if tw_dates else None,
        "sources": [
            _build_source_manifest_entry(k, payload, fp, sha, tw_dates)
            for k, (payload, fp, sha) in datasets.items()
        ],
    }
    _write_json(MANIFEST_PATH, manifest)
    return {k: payload for k, (payload, _, _) in datasets.items()}


def load_cached_datasets() -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    if not MANIFEST_PATH.exists():
        raise FileNotFoundError(f"Manifest not found: {MANIFEST_PATH}. Run with --fetch first.")
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    datasets: dict[str, dict[str, Any]] = {}
    for entry in manifest.get("sources") or []:
        key = entry["key"]
        fp = ROOT / entry["rawFile"]
        if not fp.exists():
            raise FileNotFoundError(f"Missing cached raw file: {fp}")
        actual_sha = _sha256_file(fp)
        if actual_sha != entry.get("sha256"):
            raise ValueError(f"SHA-256 mismatch for {fp}: expected {entry.get('sha256')}, got {actual_sha}")
        datasets[key] = json.loads(fp.read_text(encoding="utf-8"))
    return datasets, manifest


# ---------------------------------------------------------------------------
# Strict Timestamp-Aligned Feature Construction (08:30 Asia/Taipei Cutoff)
# ---------------------------------------------------------------------------


def _latest_completed_idx(records: list[dict[str, Any]], ts_key: str, cutoff_ts: int) -> int:
    """Binary search for last index i such that records[i][ts_key] < cutoff_ts."""
    lo, hi = 0, len(records) - 1
    ans = -1
    while lo <= hi:
        mid = (lo + hi) // 2
        if records[mid][ts_key] < cutoff_ts:
            ans = mid
            lo = mid + 1
        else:
            hi = mid - 1
    return ans


def _prepare_series_with_ts(rows: list[dict[str, Any]], tz_name: str, close_local: str) -> list[dict[str, Any]]:
    out = []
    for r in rows:
        item = dict(r)
        if "closeTs" not in item or "closeIso" not in item:
            ts, iso = local_wall_to_utc_ts(item["date"], close_local, tz_name)
            item["closeTs"] = ts
            item["closeIso"] = iso
        item["tzName"] = tz_name
        out.append(item)
    out.sort(key=lambda x: x["closeTs"])
    return out


def classify_actual_scenario(close_t: float, prev_close: float, vol_t: float | None, avg20_vol: float | None) -> tuple[int, float] | tuple[None, None]:
    if not prev_close or prev_close <= 0 or close_t is None:
        return None, None
    ret = (close_t / prev_close - 1.0) * 100.0
    if ret <= -0.5:
        return 0, ret
    if ret >= 0.5 and (avg20_vol is None or avg20_vol <= 0 or (vol_t is not None and vol_t >= 0.9 * avg20_vol)):
        return 2, ret
    return 1, ret


def _feat_entry(
    val: float | None,
    src_date: str | None,
    src_mkt_time: str | None,
    src_tz: str | None,
    availability: str,
) -> dict[str, Any]:
    return {
        "featureSourceDate": src_date,
        "sourceMarketTime": src_mkt_time,
        "sourceTimeZone": src_tz,
        "featureValue": val,
        "featureAvailability": availability,
    }


def build_strict_premarket_dataset(datasets: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """Build target observations strictly aligned to T 08:30:00+08:00 without look-ahead."""
    twse_rows = _prepare_series_with_ts(datasets["twse_fmtqik"]["rows"], "Asia/Taipei", "13:30:00")
    y2330_rows = _prepare_series_with_ts(datasets["yf_2330"]["rows"], "Asia/Taipei", "13:30:00")
    sox_rows = _prepare_series_with_ts(datasets["yf_sox"]["rows"], "America/New_York", "16:00:00")
    tsm_rows = _prepare_series_with_ts(datasets["yf_tsm"]["rows"], "America/New_York", "16:00:00")
    vix_rows = _prepare_series_with_ts(datasets["yf_vix"]["rows"], "America/Chicago", "15:15:00")
    dxy_rows = _prepare_series_with_ts(datasets["yf_dxy"]["rows"], "America/New_York", "17:00:00")
    twd_rows = _prepare_series_with_ts(datasets["yf_twd"]["rows"], "Europe/London", "23:59:00")
    wti_rows = _prepare_series_with_ts(datasets["yf_wti"]["rows"], "America/New_York", "14:30:00")
    tnx_rows = _prepare_series_with_ts(datasets["yf_tnx"]["rows"], "America/Chicago", "15:00:00")
    inst_rows = _prepare_series_with_ts(datasets["fm_inst"]["rows"], "Asia/Taipei", "15:30:00")
    oi_rows = _prepare_series_with_ts(datasets["fm_oi"]["rows"], "Asia/Taipei", "15:30:00")

    # Night session rows: TAIFEX/FinMind dates night session by its target trading day `date`.
    # The night session for target date T closes at most on `prev_tw_date + 1 day` at 05:00+08:00,
    # strictly < T 08:30+08:00. We match explicitly on row['date'] == T (or validate closeTs < cutoff_ts).
    tw_date_idx = {r["date"]: i for i, r in enumerate(twse_rows)}

    def _index_night(raw_rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
        mp: dict[str, dict[str, Any]] = {}
        for r in raw_rows:
            ds = r["date"]
            # Actual end calendar date is at most ds (05:00+08:00); on Mondays it is Sat 05:00 < Mon 08:30.
            prev_pos = r.get("prevPosDate")
            if prev_pos:
                end_day = (dt.date.fromisoformat(prev_pos) + dt.timedelta(days=1)).isoformat()
                if end_day > ds:
                    end_day = ds
            else:
                end_day = ds
            cts, ciso = local_wall_to_utc_ts(end_day, "05:00:00", "Asia/Taipei")
            item = dict(r)
            item["closeTs"] = cts
            item["closeIso"] = ciso
            item["tzName"] = "Asia/Taipei"
            mp[ds] = item
        return mp

    tx_night_map = _index_night(datasets["fm_tx_night"]["rows"])
    cdf_night_map = _index_night(datasets["fm_cdf_night"]["rows"])

    records: list[dict[str, Any]] = []
    # Require at least 21 prior completed TWSE bars for avg20Vol in target label and volRatioPrev
    for idx in range(21, len(twse_rows)):
        cur = twse_rows[idx]
        target_date = cur["date"]
        cutoff_ts, cutoff_iso = taipei_cutoff_ts(target_date, "08:30:00")

        # Strict check: completed TWSE bars before cutoff_ts
        tw_idx = _latest_completed_idx(twse_rows, "closeTs", cutoff_ts)
        if tw_idx < 20:
            continue
        prev = twse_rows[tw_idx]
        prev20_vols = [twse_rows[j]["volumeShares"] for j in range(tw_idx - 19, tw_idx + 1) if twse_rows[j].get("volumeShares") is not None]
        avg20_vol_target = sum(prev20_vols) / len(prev20_vols) if len(prev20_vols) == 20 else None
        actual_cls, actual_ret = classify_actual_scenario(cur["close"], prev["close"], cur.get("volumeShares"), avg20_vol_target)
        if actual_cls is None:
            continue

        feats: dict[str, dict[str, Any]] = {}

        # --- Class A Technicals from TWSE official completed bars up to tw_idx (T-1) ---
        c_slice = [twse_rows[j]["close"] for j in range(tw_idx + 1)]
        v_slice = [twse_rows[j].get("volumeShares") for j in range(tw_idx + 1)]
        prev_mkt_iso = prev["closeIso"]
        prev_date = prev["date"]

        if len(c_slice) >= 20:
            ma20 = sum(c_slice[-20:]) / 20.0
            bias20 = (c_slice[-1] / ma20 - 1.0) * 100.0 if ma20 > 0 else None
            feats["bias20"] = _feat_entry(bias20, prev_date, prev_mkt_iso, "Asia/Taipei", "AVAILABLE" if bias20 is not None else "UNAVAILABLE")
        else:
            feats["bias20"] = _feat_entry(None, None, None, "Asia/Taipei", "UNAVAILABLE")

        if len(c_slice) >= 6 and c_slice[-6] > 0:
            ret5 = (c_slice[-1] / c_slice[-6] - 1.0) * 100.0
            feats["ret5"] = _feat_entry(ret5, prev_date, prev_mkt_iso, "Asia/Taipei", "AVAILABLE")
        else:
            feats["ret5"] = _feat_entry(None, None, None, "Asia/Taipei", "UNAVAILABLE")

        # P3-B fix: volRatioPrev uses T-1 completed volume / mean(T-21..T-2)
        if len(v_slice) >= 21 and v_slice[-1] is not None:
            base20_vols = [x for x in v_slice[-21:-1] if x is not None]
            if len(base20_vols) == 20:
                avg20_prev = sum(base20_vols) / 20.0
                vr = (v_slice[-1] / avg20_prev) if avg20_prev > 0 else None
                feats["volRatioPrev"] = _feat_entry(vr, prev_date, prev_mkt_iso, "Asia/Taipei", "AVAILABLE" if vr is not None else "UNAVAILABLE")
            else:
                feats["volRatioPrev"] = _feat_entry(None, prev_date, prev_mkt_iso, "Asia/Taipei", "UNAVAILABLE")
        else:
            feats["volRatioPrev"] = _feat_entry(None, None, None, "Asia/Taipei", "UNAVAILABLE")

        if len(c_slice) >= 21:
            rets = [(c_slice[k] / c_slice[k - 1] - 1.0) * 100.0 for k in range(len(c_slice) - 20, len(c_slice)) if c_slice[k - 1] > 0]
            if len(rets) == 20:
                mu_r = sum(rets) / 20.0
                rv20 = math.sqrt(sum((x - mu_r) ** 2 for x in rets) / 20.0)
                feats["realVol20"] = _feat_entry(rv20, prev_date, prev_mkt_iso, "Asia/Taipei", "AVAILABLE")
            else:
                feats["realVol20"] = _feat_entry(None, prev_date, prev_mkt_iso, "Asia/Taipei", "UNAVAILABLE")
        else:
            feats["realVol20"] = _feat_entry(None, None, None, "Asia/Taipei", "UNAVAILABLE")

        # --- Class A Macro / US Markets (strict closeTs < cutoff_ts + freshness staleness guard <= 10d) ---
        def _daily_ret(rows_list: list[dict[str, Any]], max_age_sec: int = 10 * 86400) -> tuple[float | None, float | None, dict[str, Any] | None, str]:
            i = _latest_completed_idx(rows_list, "closeTs", cutoff_ts)
            if i < 0:
                return None, None, None, "UNAVAILABLE"
            r_cur = rows_list[i]
            if cutoff_ts - r_cur["closeTs"] > max_age_sec:
                return r_cur["close"], None, r_cur, "STALE_MISSING"
            if i >= 1 and rows_list[i - 1]["close"] > 0:
                ret_v = (r_cur["close"] / rows_list[i - 1]["close"] - 1.0) * 100.0
                return r_cur["close"], ret_v, r_cur, "AVAILABLE"
            return r_cur["close"], None, r_cur, "UNAVAILABLE"

        _, sox_r, sox_row, sox_st = _daily_ret(sox_rows)
        feats["soxRet"] = _feat_entry(sox_r, sox_row["date"] if sox_row else None, sox_row["closeIso"] if sox_row else None, "America/New_York", sox_st if sox_r is not None else "UNAVAILABLE")

        vix_lv, vix_r, vix_row, vix_st = _daily_ret(vix_rows)
        feats["vixRet"] = _feat_entry(vix_r, vix_row["date"] if vix_row else None, vix_row["closeIso"] if vix_row else None, "America/Chicago", vix_st if vix_r is not None else "UNAVAILABLE")
        feats["vixLevel"] = _feat_entry(vix_lv if vix_st == "AVAILABLE" else None, vix_row["date"] if vix_row else None, vix_row["closeIso"] if vix_row else None, "America/Chicago", "AVAILABLE" if (vix_lv is not None and vix_st == "AVAILABLE") else "UNAVAILABLE")

        _, dxy_r, dxy_row, dxy_st = _daily_ret(dxy_rows)
        feats["dxyRet"] = _feat_entry(dxy_r, dxy_row["date"] if dxy_row else None, dxy_row["closeIso"] if dxy_row else None, "America/New_York", dxy_st if dxy_r is not None else "UNAVAILABLE")

        fx_lv, fx_r, twd_row, twd_st = _daily_ret(twd_rows)
        feats["fxRet"] = _feat_entry(fx_r, twd_row["date"] if twd_row else None, twd_row["closeIso"] if twd_row else None, "Europe/London", twd_st if fx_r is not None else "UNAVAILABLE")

        _, oil_r, wti_row, wti_st = _daily_ret(wti_rows)
        feats["oilRet"] = _feat_entry(oil_r, wti_row["date"] if wti_row else None, wti_row["closeIso"] if wti_row else None, "America/New_York", wti_st if oil_r is not None else "UNAVAILABLE")

        # tnxBp: daily yield change in basis points (TNX is quoted in %, so delta * 100 = bp)
        i_tnx = _latest_completed_idx(tnx_rows, "closeTs", cutoff_ts)
        if i_tnx >= 1 and (cutoff_ts - tnx_rows[i_tnx]["closeTs"] <= 10 * 86400):
            tnx_cur = tnx_rows[i_tnx]
            tnx_prev = tnx_rows[i_tnx - 1]
            tnx_bp = (tnx_cur["close"] - tnx_prev["close"]) * 100.0
            feats["tnxBp"] = _feat_entry(tnx_bp, tnx_cur["date"], tnx_cur["closeIso"], "America/Chicago", "AVAILABLE")
        else:
            feats["tnxBp"] = _feat_entry(None, None, None, "America/Chicago", "UNAVAILABLE")

        # P3-B fix: adrGap = ((tsm_close * fx_close / 5) / tsmc_2330_prev_close - 1) * 100 using unadjusted closes before cutoff_ts
        i_tsm = _latest_completed_idx(tsm_rows, "closeTs", cutoff_ts)
        i_2330 = _latest_completed_idx(y2330_rows, "closeTs", cutoff_ts)
        if (
            i_tsm >= 0 and i_2330 >= 0 and twd_row is not None and fx_lv is not None
            and (cutoff_ts - tsm_rows[i_tsm]["closeTs"] <= 10 * 86400)
            and (cutoff_ts - y2330_rows[i_2330]["closeTs"] <= 10 * 86400)
            and y2330_rows[i_2330]["close"] > 0
        ):
            tsm_r = tsm_rows[i_tsm]
            t2330_r = y2330_rows[i_2330]
            adr_gap = ((tsm_r["close"] * fx_lv / 5.0) / t2330_r["close"] - 1.0) * 100.0
            feats["adrGap"] = _feat_entry(
                adr_gap,
                f"TSM:{tsm_r['date']}|FX:{twd_row['date']}|2330:{t2330_r['date']}",
                f"TSM:{tsm_r['closeIso']}|FX:{twd_row['closeIso']}|2330:{t2330_r['closeIso']}",
                "America/New_York+Europe/London+Asia/Taipei",
                "AVAILABLE",
            )
        else:
            feats["adrGap"] = _feat_entry(None, None, None, "America/New_York+Asia/Taipei", "UNAVAILABLE")

        # --- Class B Chip & Futures Night Features (strictly checked against cutoff_ts) ---
        i_inst = _latest_completed_idx(inst_rows, "closeTs", cutoff_ts)
        if i_inst >= 0 and inst_rows[i_inst]["date"] == prev_date:
            ir = inst_rows[i_inst]
            feats["instTotal"] = _feat_entry(ir["instTotalYi"], ir["date"], ir["closeIso"], "Asia/Taipei", "AVAILABLE")
        else:
            feats["instTotal"] = _feat_entry(None, None, None, "Asia/Taipei", "UNAVAILABLE")

        i_oi = _latest_completed_idx(oi_rows, "closeTs", cutoff_ts)
        if i_oi >= 0 and oi_rows[i_oi]["date"] == prev_date:
            orow = oi_rows[i_oi]
            feats["oiNet"] = _feat_entry(orow["netOi"] / 10000.0, orow["date"], orow["closeIso"], "Asia/Taipei", "AVAILABLE")
            if i_oi >= 1:
                o_chg = (orow["netOi"] - oi_rows[i_oi - 1]["netOi"]) / 1000.0
                feats["oiChange"] = _feat_entry(o_chg, f"{oi_rows[i_oi - 1]['date']}->{orow['date']}", orow["closeIso"], "Asia/Taipei", "AVAILABLE")
            else:
                feats["oiChange"] = _feat_entry(None, orow["date"], orow["closeIso"], "Asia/Taipei", "UNAVAILABLE")
        else:
            feats["oiNet"] = _feat_entry(None, None, None, "Asia/Taipei", "UNAVAILABLE")
            feats["oiChange"] = _feat_entry(None, None, None, "Asia/Taipei", "UNAVAILABLE")

        txn = tx_night_map.get(target_date)
        if txn and txn["closeTs"] < cutoff_ts and prev["close"] > 0:
            spread_spot = (txn["nightClose"] / prev["close"] - 1.0) * 100.0
            feats["txNight"] = _feat_entry(txn["retPct"], txn["date"], txn["closeIso"], "Asia/Taipei", "AVAILABLE")
            feats["txSpreadSpot"] = _feat_entry(spread_spot, f"TX:{txn['date']}|TAIEX:{prev['date']}", txn["closeIso"], "Asia/Taipei", "AVAILABLE")
        else:
            feats["txNight"] = _feat_entry(None, None, None, "Asia/Taipei", "UNAVAILABLE")
            feats["txSpreadSpot"] = _feat_entry(None, None, None, "Asia/Taipei", "UNAVAILABLE")

        cdfn = cdf_night_map.get(target_date)
        if cdfn and cdfn["closeTs"] < cutoff_ts:
            feats["cdfNight"] = _feat_entry(cdfn["retPct"], cdfn["date"], cdfn["closeIso"], "Asia/Taipei", "AVAILABLE")
        else:
            avail = "UNAVAILABLE_NOT_LAUNCHED" if target_date < "2024-01-22" else "UNAVAILABLE"
            feats["cdfNight"] = _feat_entry(None, None, None, "Asia/Taipei", avail)

        records.append({
            "predictionCutoffAt": cutoff_iso,
            "cutoffTs": cutoff_ts,
            "targetDate": target_date,
            "prevTwDate": prev_date,
            "actualScenario": actual_cls,
            "actualRetPct": actual_ret,
            "targetClose": cur["close"],
            "prevClose": prev["close"],
            "targetVolumeShares": cur.get("volumeShares"),
            "avg20VolTarget": avg20_vol_target,
            "features": feats,
        })
    return records


# ---------------------------------------------------------------------------
# Modeling: Frozen V1, Candidate L2 Multinomial Logistic Regression, Baselines
# ---------------------------------------------------------------------------


def _softmax(scores: list[float]) -> list[float]:
    mx = max(scores)
    ex = [math.exp(max(-60.0, min(60.0, s - mx))) for s in scores]
    sm = sum(ex)
    return [e / sm for e in ex]


def predict_linear_model(
    obs: dict[str, Any],
    feature_keys: tuple[str, ...],
    model: dict[str, Any],
    apply_completeness_shrink: bool = True,
    temperature: float = 1.0,
) -> tuple[list[float], float, int]:
    """Predict 3-class probabilities respecting active features and exact V1 rules."""
    W = model["W"]
    b = model["b"]
    mu = model["mu"]
    sd = model["sd"]
    base_rates = model["baseRates"]
    alpha_base = float(model.get("alpha", 0.0))

    importance = [abs(W[j][2] - W[j][0]) + 0.02 for j in range(len(feature_keys))]
    total_imp = sum(importance) if importance else 1.0
    present_imp = 0.0
    present_cnt = 0
    scores = [float(b[0]), float(b[1]), float(b[2])]

    for j, k in enumerate(feature_keys):
        f_obj = obs["features"].get(k)
        val = f_obj["featureValue"] if f_obj else None
        if val is None or not math.isfinite(val):
            continue
        s_j = sd[j] if sd[j] and sd[j] > 1e-12 else 1.0
        z = max(-5.0, min(5.0, (val - mu[j]) / s_j))
        present_imp += importance[j]
        present_cnt += 1
        scores[0] += z * W[j][0]
        scores[1] += z * W[j][1]
        scores[2] += z * W[j][2]

    t_scale = float(temperature) if temperature and temperature > 0 else 1.0
    completeness = (present_imp / total_imp) if total_imp > 0 else 0.0
    raw = _softmax([s / t_scale for s in scores])
    if apply_completeness_shrink:
        alpha = min(0.5, alpha_base + 0.25 * (1.0 - completeness))
        probs = [(1.0 - alpha) * raw[k] + alpha * base_rates[k] for k in range(3)]
    else:
        probs = raw
    # Enforce exact unit sum >= 0
    s_p = sum(probs)
    probs = [max(0.0, p / s_p) for p in probs]
    return probs, completeness, present_cnt


def compute_train_stats(
    train_obs: list[dict[str, Any]],
    feature_keys: tuple[str, ...],
) -> tuple[list[float], list[float], list[bool], list[float], list[float]]:
    """Compute strictly in-fold mu, sd, active flags, class baseRates, and class mean returns."""
    n = len(train_obs)
    counts = [0, 0, 0]
    ret_sums = [0.0, 0.0, 0.0]
    for o in train_obs:
        y = int(o["actualScenario"])
        counts[y] += 1
        ret_sums[y] += float(o["actualRetPct"])
    base_rates = [c / n if n > 0 else 1.0 / 3.0 for c in counts]
    overall_mean = sum(ret_sums) / n if n > 0 else 0.0
    class_mean_ret = [ret_sums[k] / counts[k] if counts[k] > 0 else overall_mean for k in range(3)]

    mu: list[float] = []
    sd: list[float] = []
    active: list[bool] = []
    for k in feature_keys:
        vals = [
            float(o["features"][k]["featureValue"])
            for o in train_obs
            if o["features"].get(k) and o["features"][k]["featureValue"] is not None
            and math.isfinite(float(o["features"][k]["featureValue"]))
        ]
        if len(vals) < 10:
            mu.append(0.0)
            sd.append(1.0)
            active.append(False)
        else:
            m = sum(vals) / len(vals)
            v = sum((x - m) ** 2 for x in vals) / len(vals)
            s = math.sqrt(v)
            if s < 1e-9:
                mu.append(m)
                sd.append(1.0)
                active.append(False)
            else:
                mu.append(m)
                sd.append(s)
                active.append(True)
    return mu, sd, active, base_rates, class_mean_ret


def _encode_standardized_rows(
    obs_list: list[dict[str, Any]],
    feature_keys: tuple[str, ...],
    mu: list[float],
    sd: list[float],
    active: list[bool],
) -> tuple[list[list[float]], list[int]]:
    X: list[list[float]] = []
    y: list[int] = []
    for o in obs_list:
        row: list[float] = []
        for j, k in enumerate(feature_keys):
            if not active[j]:
                row.append(0.0)
                continue
            fv = o["features"].get(k, {}).get("featureValue")
            if fv is None or not math.isfinite(float(fv)):
                row.append(0.0)
            else:
                z = (float(fv) - mu[j]) / sd[j]
                row.append(max(-5.0, min(5.0, z)))
        X.append(row)
        y.append(int(o["actualScenario"]))
    return X, y


def fit_l2_multinomial_logreg(
    X: list[list[float]],
    y: list[int],
    l2_lambda: float = 20.0,
    max_iter: int = 250,
    tol: float = 1e-6,
) -> tuple[list[list[float]], list[float]]:
    """Deterministic L2 multinomial logistic regression via gradient descent + Armijo line search."""
    n = len(X)
    d = len(X[0]) if n > 0 else 0
    W = [[0.0, 0.0, 0.0] for _ in range(d)]
    b = [0.0, 0.0, 0.0]
    if n == 0:
        return W, b

    def _loss_and_grad(w_mat: list[list[float]], b_vec: list[float]) -> tuple[float, list[list[float]], list[float]]:
        loss_ce = 0.0
        gW = [[0.0, 0.0, 0.0] for _ in range(d)]
        gb = [0.0, 0.0, 0.0]
        for i in range(n):
            xi = X[i]
            yi = y[i]
            s0 = b_vec[0]
            s1 = b_vec[1]
            s2 = b_vec[2]
            for j in range(d):
                v = xi[j]
                if v != 0.0:
                    wj = w_mat[j]
                    s0 += v * wj[0]
                    s1 += v * wj[1]
                    s2 += v * wj[2]
            mx = max(s0, s1, s2)
            e0 = math.exp(s0 - mx)
            e1 = math.exp(s1 - mx)
            e2 = math.exp(s2 - mx)
            es = e0 + e1 + e2
            p0, p1, p2 = e0 / es, e1 / es, e2 / es
            py = (p0, p1, p2)[yi]
            loss_ce -= math.log(max(1e-15, py))
            d0 = p0 - (1.0 if yi == 0 else 0.0)
            d1 = p1 - (1.0 if yi == 1 else 0.0)
            d2 = p2 - (1.0 if yi == 2 else 0.0)
            gb[0] += d0
            gb[1] += d1
            gb[2] += d2
            for j in range(d):
                v = xi[j]
                if v != 0.0:
                    gW[j][0] += v * d0
                    gW[j][1] += v * d1
                    gW[j][2] += v * d2

        inv_n = 1.0 / n
        loss = loss_ce * inv_n
        reg_scale = l2_lambda * inv_n
        reg_sum = 0.0
        for j in range(d):
            for k in range(3):
                reg_sum += w_mat[j][k] ** 2
                gW[j][k] = gW[j][k] * inv_n + reg_scale * w_mat[j][k]
        for k in range(3):
            gb[k] *= inv_n
        # Zero-sum symmetry gauge on logits is optional since L2 keeps W finite; keep b centered.
        loss += 0.5 * reg_scale * reg_sum
        return loss, gW, gb

    loss, gW, gb = _loss_and_grad(W, b)
    step = 1.0
    for _ in range(max_iter):
        gnorm2 = sum(gb[k] ** 2 for k in range(3)) + sum(gW[j][k] ** 2 for j in range(d) for k in range(3))
        if math.sqrt(gnorm2) < tol:
            break
        cur_step = step
        accepted = False
        for _ in range(25):
            W_new = [[W[j][k] - cur_step * gW[j][k] for k in range(3)] for j in range(d)]
            b_new = [b[k] - cur_step * gb[k] for k in range(3)]
            # Re-center b so mean(b)=0 for identifiability
            b_mean = (b_new[0] + b_new[1] + b_new[2]) / 3.0
            b_new = [bk - b_mean for bk in b_new]
            new_loss, new_gW, new_gb = _loss_and_grad(W_new, b_new)
            if new_loss <= loss - 1e-4 * cur_step * gnorm2:
                W, b, loss, gW, gb = W_new, b_new, new_loss, new_gW, new_gb
                step = min(4.0, cur_step * 1.4)
                accepted = True
                break
            cur_step *= 0.5
        if not accepted:
            break
    return W, b


def train_candidate_fold(
    train_obs: list[dict[str, Any]],
    feature_keys: tuple[str, ...],
    l2_grid: tuple[float, ...] = (10.0, 25.0, 60.0, 150.0),
) -> dict[str, Any]:
    """Train Candidate model using strictly in-fold stats & nested expanding inner CV for L2."""
    mu, sd, active, base_rates, class_mean_ret = compute_train_stats(train_obs, feature_keys)

    # Inner expanding chronological CV strictly inside train_obs to choose L2 lambda
    best_l2 = 60.0
    n = len(train_obs)
    if n >= 300:
        cut1 = int(n * 0.6)
        cut2 = int(n * 0.8)
        inner_splits = [(0, cut1, cut2), (0, cut2, n)]
        best_ll = float("inf")
        for lam in l2_grid:
            ll_sum = 0.0
            cnt = 0
            for _, tr_end, va_end in inner_splits:
                sub_tr = train_obs[:tr_end]
                sub_va = train_obs[tr_end:va_end]
                s_mu, s_sd, s_act, s_br, _ = compute_train_stats(sub_tr, feature_keys)
                X_tr, y_tr = _encode_standardized_rows(sub_tr, feature_keys, s_mu, s_sd, s_act)
                sW, sb = fit_l2_multinomial_logreg(X_tr, y_tr, l2_lambda=lam)
                sub_mod = {"W": sW, "b": sb, "mu": s_mu, "sd": s_sd, "baseRates": s_br, "alpha": 0.1}
                for vo in sub_va:
                    p, _, _ = predict_linear_model(vo, feature_keys, sub_mod, apply_completeness_shrink=True)
                    ll_sum -= math.log(max(1e-15, p[vo["actualScenario"]]))
                    cnt += 1
            avg_ll = ll_sum / max(1, cnt)
            if avg_ll < best_ll:
                best_ll = avg_ll
                best_l2 = lam

    X_full, y_full = _encode_standardized_rows(train_obs, feature_keys, mu, sd, active)
    W, b = fit_l2_multinomial_logreg(X_full, y_full, l2_lambda=best_l2)
    return {
        "featureKeys": list(feature_keys),
        "chosenL2": best_l2,
        "alpha": 0.1,
        "mu": mu,
        "sd": sd,
        "active": active,
        "baseRates": base_rates,
        "classMeanRet": class_mean_ret,
        "W": W,
        "b": b,
    }


# ---------------------------------------------------------------------------
# Evaluation Metrics (Explicit Formulas, Identical Dates Across Models)
# ---------------------------------------------------------------------------


def evaluate_predictions(
    preds: list[dict[str, Any]],
) -> dict[str, Any]:
    """Compute classification, probabilistic, calibration, and numerical metrics.

    Multiclass Brier Score convention:
      BS = (1 / N) * sum_{i=1..N} sum_{k=0..2} (p_{i,k} - y_{i,k})^2   in [0, 2].
    """
    n = len(preds)
    if n == 0:
        return {"n": 0}

    cm = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    hits = 0
    brier_sum = 0.0
    logloss_sum = 0.0
    mae_sum = 0.0
    sq_err_sum = 0.0
    max_prob_sum_dev = 0.0

    # Calibration bins (10 bins across [0, 1]) over all 3N class probabilities AND top-1 confidence
    bins_all = [{"count": 0, "predSum": 0.0, "obsSum": 0.0} for _ in range(10)]
    bins_top = [{"count": 0, "predSum": 0.0, "obsSum": 0.0} for _ in range(10)]

    for item in preds:
        y = int(item["actualScenario"])
        p = item["probs"]
        psum = sum(p)
        max_prob_sum_dev = max(max_prob_sum_dev, abs(psum - 1.0))

        # Argmax prediction (deterministic tie-break: lower index first)
        pred_cls = max(range(3), key=lambda k: (p[k], -k))
        cm[y][pred_cls] += 1
        if pred_cls == y:
            hits += 1

        # Brier & Log Loss
        for k in range(3):
            yk = 1.0 if y == k else 0.0
            brier_sum += (p[k] - yk) ** 2
            b_idx = min(9, max(0, int(p[k] * 10.0)))
            bins_all[b_idx]["count"] += 1
            bins_all[b_idx]["predSum"] += p[k]
            bins_all[b_idx]["obsSum"] += yk

        logloss_sum -= math.log(max(1e-15, p[y]))

        top_p = p[pred_cls]
        tb = min(9, max(0, int(top_p * 10.0)))
        bins_top[tb]["count"] += 1
        bins_top[tb]["predSum"] += top_p
        bins_top[tb]["obsSum"] += 1.0 if pred_cls == y else 0.0

        err = float(item["actualRetPct"]) - float(item["expectedRetPct"])
        mae_sum += abs(err)
        sq_err_sum += err * err

    per_class: dict[str, dict[str, Any]] = {}
    recalls: list[float] = []
    for k, name in enumerate(SCENARIO_NAMES):
        tp = cm[k][k]
        fp = sum(cm[r][k] for r in range(3) if r != k)
        fn = sum(cm[k][c] for c in range(3) if c != k)
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        recalls.append(rec)
        per_class[str(k)] = {
            "name": name,
            "support": tp + fn,
            "predictedCount": tp + fp,
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
        }

    def _finalize_bins(bins: list[dict[str, Any]], denom: int) -> tuple[list[dict[str, Any]], float]:
        out = []
        ece = 0.0
        for idx, b in enumerate(bins):
            cnt = b["count"]
            if cnt > 0:
                avg_p = b["predSum"] / cnt
                obs_f = b["obsSum"] / cnt
                ece += (cnt / denom) * abs(obs_f - avg_p)
                out.append({
                    "bin": f"{idx*10}-{(idx+1)*10}%",
                    "count": cnt,
                    "meanPred": round(avg_p, 4),
                    "observedFreq": round(obs_f, 4),
                })
            else:
                out.append({"bin": f"{idx*10}-{(idx+1)*10}%", "count": 0, "meanPred": None, "observedFreq": None})
        return out, round(ece, 4)

    cal_all, ece_all = _finalize_bins(bins_all, 3 * n)
    cal_top, ece_top = _finalize_bins(bins_top, n)

    return {
        "n": n,
        "accuracy": round(hits / n, 4),
        "accuracyPct": round(hits / n * 100.0, 2),
        "balancedAccuracy": round(sum(recalls) / 3.0, 4),
        "balancedAccuracyPct": round(sum(recalls) / 3.0 * 100.0, 2),
        "perClass": per_class,
        "confusionMatrix": cm,
        "brierScore": round(brier_sum / n, 4),
        "brierFormula": "mean(sum_{k=0..2} (p_k - y_k)^2), range [0, 2]",
        "logLoss": round(logloss_sum / n, 4),
        "eceAllClasses": ece_all,
        "eceTopClass": ece_top,
        "calibrationAllClasses": cal_all,
        "calibrationTopClass": cal_top,
        "maxProbSumDeviation": max_prob_sum_dev,
        "maeRetPct": round(mae_sum / n, 4),
        "rmseRetPct": round(math.sqrt(sq_err_sum / n), 4),
    }


def _feature_coverage_stats(obs_list: list[dict[str, Any]], feature_keys: tuple[str, ...]) -> dict[str, Any]:
    n = len(obs_list)
    by_feat: dict[str, dict[str, Any]] = {}
    for k in feature_keys:
        avail_dates = [
            o["targetDate"] for o in obs_list
            if o["features"].get(k) and o["features"][k]["featureValue"] is not None
        ]
        avail_n = len(avail_dates)
        by_feat[k] = {
            "availableCount": avail_n,
            "totalCount": n,
            "coveragePct": round((avail_n / n * 100.0) if n else 0.0, 2),
            "firstAvailableTargetDate": avail_dates[0] if avail_dates else None,
            "lastAvailableTargetDate": avail_dates[-1] if avail_dates else None,
            "missingCount": n - avail_n,
        }
    return by_feat


# ---------------------------------------------------------------------------
# Full Walk-Forward + Holdout Experiment Runner
# ---------------------------------------------------------------------------


def run_walk_forward_backtest(
    datasets: dict[str, dict[str, Any]],
    manifest: dict[str, Any],
    splits: tuple[dict[str, str], ...] = WALK_FORWARD_SPLITS,
) -> dict[str, Any]:
    obs = build_strict_premarket_dataset(datasets)
    by_date_map = {o["targetDate"]: o for o in obs}

    model_ids = (
        "V1_FROZEN_18F",
        "V1_FROZEN_12F",
        "CANDIDATE_12F",
        "CANDIDATE_18F",
        "CANDIDATE_18F_CALIBRATED",
        "BASELINE_MAJORITY",
        "BASELINE_EXPANDING_BASERATE",
        "BASELINE_SOX_ONLY",
        "BASELINE_ZERO_RETURN",
    )

    fold_summaries: list[dict[str, Any]] = []
    all_oos_preds: dict[str, list[dict[str, Any]]] = {m: [] for m in model_ids}
    wf_22_25_preds: dict[str, list[dict[str, Any]]] = {m: [] for m in model_ids}
    holdout_26_preds: dict[str, list[dict[str, Any]]] = {m: [] for m in model_ids}

    # Precompute expanding historical class counts before each index i (strictly < i)
    exp_counts_before: dict[str, tuple[list[int], list[float], int]] = {}
    run_counts = [0, 0, 0]
    run_ret_sums = [0.0, 0.0, 0.0]
    for i, o in enumerate(obs):
        exp_counts_before[o["targetDate"]] = (list(run_counts), list(run_ret_sums), i)
        y_i = int(o["actualScenario"])
        run_counts[y_i] += 1
        run_ret_sums[y_i] += float(o["actualRetPct"])

    # Collect strictly pre-2026 Walk-Forward OOF (obs, model) pairs for volatility-regime calibration
    wf_oof_pairs: list[tuple[dict[str, Any], dict[str, Any]]] = []
    cal_cfg: dict[str, Any] = {"tNorm": 1.0, "tHighVol": 1.2, "fitScope": "2022-2025 Walk-Forward OOF (zero 2026 data)", "highVolRule": "realVol20 >= 1.4 or vixLevel >= 22.0"}

    def _is_high_vol(item_obs: dict[str, Any]) -> bool:
        rv = item_obs["features"].get("realVol20", {}).get("featureValue")
        vx = item_obs["features"].get("vixLevel", {}).get("featureValue")
        return (rv is not None and float(rv) >= 1.4) or (vx is not None and float(vx) >= 22.0)

    for sp in splits:
        if sp["kind"] != "walk_forward" and wf_oof_pairs:
            best_ll_cal = float("inf")
            best_t_pair = (1.0, 1.2)
            for t_norm in (1.0, 1.1, 1.2):
                for t_hv in (1.0, 1.2, 1.4, 1.6, 1.8, 2.0):
                    ll = 0.0
                    for w_obs, w_mod in wf_oof_pairs:
                        t_val = t_hv if _is_high_vol(w_obs) else t_norm
                        p_tmp, _, _ = predict_linear_model(w_obs, ALL_FEATURE_KEYS, w_mod, apply_completeness_shrink=True, temperature=t_val)
                        ll -= math.log(max(1e-15, p_tmp[int(w_obs["actualScenario"])]))
                    avg_ll = ll / len(wf_oof_pairs)
                    if avg_ll < best_ll_cal:
                        best_ll_cal = avg_ll
                        best_t_pair = (t_norm, t_hv)
            cal_cfg["tNorm"] = best_t_pair[0]
            cal_cfg["tHighVol"] = best_t_pair[1]
            cal_cfg["wfOofLogLoss"] = round(best_ll_cal, 4)
            cal_cfg["wfOofN"] = len(wf_oof_pairs)
        tr = [o for o in obs if sp["trainStart"] <= o["targetDate"] <= sp["trainEnd"]]
        te = [o for o in obs if sp["testStart"] <= o["targetDate"] <= sp["testEnd"]]
        if not tr or not te:
            raise RuntimeError(f"Empty train or test split for {sp['name']}: tr={len(tr)}, te={len(te)}")
        if max(o["targetDate"] for o in tr) >= min(o["targetDate"] for o in te):
            raise AssertionError(f"Time leakage in split {sp['name']}")

        _, _, _, tr_base_rates, tr_class_mean_ret = compute_train_stats(tr, A_CLASS_FEATURE_KEYS)
        maj_cls = max(range(3), key=lambda k: (tr_base_rates[k], -k))
        maj_probs = [1.0 if k == maj_cls else 0.0 for k in range(3)]
        tr_overall_mean = sum(o["actualRetPct"] for o in tr) / len(tr)

        cand_12 = train_candidate_fold(tr, A_CLASS_FEATURE_KEYS)
        cand_18 = train_candidate_fold(tr, ALL_FEATURE_KEYS)
        sox_only = train_candidate_fold(tr, ("soxRet",))

        fold_preds: dict[str, list[dict[str, Any]]] = {m: [] for m in model_ids}
        # Evaluate every model on exact identical test date list `te`
        for o in te:
            actual_y = int(o["actualScenario"])
            actual_r = float(o["actualRetPct"])
            td = o["targetDate"]

            def _exp_r(probs: list[float], cmr: list[float]) -> float:
                return sum(probs[k] * cmr[k] for k in range(3))

            # 1. V1_FROZEN_18F (uses frozen V1 weights & baseRates, fold train classMeanRet for MAE/RMSE mapping)
            p_v1_18, comp_v1_18, cnt_v1_18 = predict_linear_model(o, ALL_FEATURE_KEYS, V1_FROZEN_MODEL, apply_completeness_shrink=True)
            # 2. V1_FROZEN_12F (mask out B-class 6 features via subset evaluation against full V1_FROZEN_MODEL)
            v1_12_masked_obs = {
                **o,
                "features": {
                    k: (o["features"][k] if k in A_CLASS_FEATURE_KEYS else _feat_entry(None, None, None, None, "EXCLUDED_12F"))
                    for k in ALL_FEATURE_KEYS
                },
            }
            p_v1_12, comp_v1_12, cnt_v1_12 = predict_linear_model(v1_12_masked_obs, ALL_FEATURE_KEYS, V1_FROZEN_MODEL, apply_completeness_shrink=True)

            # 3 & 4. Candidate models
            p_c12, comp_c12, cnt_c12 = predict_linear_model(o, A_CLASS_FEATURE_KEYS, cand_12, apply_completeness_shrink=True)
            p_c18, comp_c18, cnt_c18 = predict_linear_model(o, ALL_FEATURE_KEYS, cand_18, apply_completeness_shrink=True)
            t_cal = cal_cfg["tHighVol"] if _is_high_vol(o) else cal_cfg["tNorm"]
            p_c18_cal, comp_c18_cal, cnt_c18_cal = predict_linear_model(o, ALL_FEATURE_KEYS, cand_18, apply_completeness_shrink=True, temperature=t_cal)
            if sp["kind"] == "walk_forward":
                wf_oof_pairs.append((o, cand_18))

            # 5. Majority baseline
            # 6. Expanding empirical base-rate strictly up to td-1
            ec, ers, en = exp_counts_before[td]
            ebr = [c / en for c in ec] if en > 0 else list(tr_base_rates)
            ecmr = [ers[k] / ec[k] if ec[k] > 0 else tr_overall_mean for k in range(3)]
            # 7. SOX-only single-factor logistic regression
            p_sox, _, _ = predict_linear_model(o, ("soxRet",), sox_only, apply_completeness_shrink=True)

            entries = {
                "V1_FROZEN_18F": (p_v1_18, _exp_r(p_v1_18, tr_class_mean_ret), comp_v1_18, cnt_v1_18),
                "V1_FROZEN_12F": (p_v1_12, _exp_r(p_v1_12, tr_class_mean_ret), comp_v1_12, cnt_v1_12),
                "CANDIDATE_12F": (p_c12, _exp_r(p_c12, cand_12["classMeanRet"]), comp_c12, cnt_c12),
                "CANDIDATE_18F": (p_c18, _exp_r(p_c18, cand_18["classMeanRet"]), comp_c18, cnt_c18),
                "CANDIDATE_18F_CALIBRATED": (p_c18_cal, _exp_r(p_c18_cal, cand_18["classMeanRet"]), comp_c18_cal, cnt_c18_cal),
                "BASELINE_MAJORITY": (maj_probs, tr_class_mean_ret[maj_cls], 1.0, 0),
                "BASELINE_EXPANDING_BASERATE": (ebr, _exp_r(ebr, eCMR := ecmr), 1.0, 0),
                "BASELINE_SOX_ONLY": (p_sox, _exp_r(p_sox, sox_only["classMeanRet"]), 1.0, 1),
                "BASELINE_ZERO_RETURN": (ebr, 0.0, 1.0, 0),
            }
            for mid, (probs, eret, comp, cnt) in entries.items():
                rec = {
                    "targetDate": td,
                    "predictionCutoffAt": o["predictionCutoffAt"],
                    "actualScenario": actual_y,
                    "actualRetPct": actual_r,
                    "probs": probs,
                    "expectedRetPct": eret,
                    "completeness": comp,
                    "presentFeatureCount": cnt,
                }
                fold_preds[mid].append(rec)
                all_oos_preds[mid].append(rec)
                if sp["kind"] == "walk_forward":
                    wf_22_25_preds[mid].append(rec)
                else:
                    holdout_26_preds[mid].append(rec)

        fold_metrics = {mid: evaluate_predictions(fold_preds[mid]) for mid in model_ids}
        fold_summaries.append({
            "name": sp["name"],
            "kind": sp["kind"],
            "trainRange": [tr[0]["targetDate"], tr[-1]["targetDate"]],
            "trainN": len(tr),
            "testRange": [te[0]["targetDate"], te[-1]["targetDate"]],
            "testN": len(te),
            "trainClassCounts": {str(k): sum(1 for x in tr if x["actualScenario"] == k) for k in range(3)},
            "testClassCounts": {str(k): sum(1 for x in te if x["actualScenario"] == k) for k in range(3)},
            "candidate12F": {
                "chosenL2": cand_12["chosenL2"],
                "activeFeatures": sum(1 for x in cand_12["active"] if x),
                "meanTestCompleteness": round(sum(r["completeness"] for r in fold_preds["CANDIDATE_12F"]) / len(te), 4),
            },
            "candidate18F": {
                "chosenL2": cand_18["chosenL2"],
                "activeFeatures": sum(1 for x in cand_18["active"] if x),
                "activeFeatureKeys": [k for k, a in zip(ALL_FEATURE_KEYS, cand_18["active"]) if a],
                "meanTestCompleteness": round(sum(r["completeness"] for r in fold_preds["CANDIDATE_18F"]) / len(te), 4),
            },
            "soxOnlyChosenL2": sox_only["chosenL2"],
            "metrics": fold_metrics,
        })

    # Verify identical test date set across all models
    ref_dates = [r["targetDate"] for r in all_oos_preds["CANDIDATE_12F"]]
    for mid in model_ids:
        assert [r["targetDate"] for r in all_oos_preds[mid]] == ref_dates, f"Test date mismatch for {mid}"

    # Sample audit trail rows for look-ahead & feature source inspection
    audit_dates = ["2019-02-11", "2022-01-03", "2024-01-22", "2024-01-23", "2025-11-03", "2026-03-10", "2026-12-15", "2026-12-18"]
    audit_samples = [by_date_map[d] for d in audit_dates if d in by_date_map]
    if obs and obs[-1]["targetDate"] not in audit_dates:
        audit_samples.append(obs[-1])

    # Cross-check TWSE FMTQIK vs Yahoo ^TWII closing & ret agreement
    yf_twii_map = {r["date"]: r["close"] for r in datasets["yf_twii"]["rows"]}
    tw_match = 0
    max_close_diff = 0.0
    max_ret_diff = 0.0
    for i in range(1, len(datasets["twse_fmtqik"]["rows"])):
        r1 = datasets["twse_fmtqik"]["rows"][i]
        r0 = datasets["twse_fmtqik"]["rows"][i - 1]
        d1, d0 = r1["date"], r0["date"]
        if d1 in yf_twii_map and d0 in yf_twii_map:
            tw_match += 1
            max_close_diff = max(max_close_diff, abs(r1["close"] - yf_twii_map[d1]))
            ret_twse = (r1["close"] / r0["close"] - 1.0) * 100.0
            ret_yf = (yf_twii_map[d1] / yf_twii_map[d0] - 1.0) * 100.0
            max_ret_diff = max(max_ret_diff, abs(ret_twse - ret_yf))

    # Candidate ablation: raw softmax vs completeness shrinkage on 2022-2026
    report = {
        "generatedAt": dt.datetime.now(TZ_TP).isoformat(),
        "horizon": "Asia/Taipei 08:30 pre-market -> Next TWSE trading day close",
        "intradayBacktestIncluded": False,
        "datasetSummary": {
            "totalAlignedTargetDays": len(obs),
            "firstTargetDate": obs[0]["targetDate"] if obs else None,
            "lastTargetDate": obs[-1]["targetDate"] if obs else None,
            "twseVsYahooCrossCheck": {
                "matchedDays": tw_match,
                "maxAbsCloseDiffPts": round(max_close_diff, 4),
                "maxAbsRetDiffPctPts": round(max_ret_diff, 4),
            },
            "coverageAllAlignedDays": _feature_coverage_stats(obs, ALL_FEATURE_KEYS),
            "coverageOos2022_2026": _feature_coverage_stats([o for o in obs if o["targetDate"] >= "2022-01-01"], ALL_FEATURE_KEYS),
            "coverageTestDateIdenticalCount": len(ref_dates),
        },
        "v1ReportedOosReference": {
            **V1_FROZEN_MODEL["reportedOos"],
            "verificationStatus": "UNVERIFIED",
        },
        "calibrationMetadata": cal_cfg,
        "folds": fold_summaries,
        "aggregates": {
            "walkForward_2022_2025": {mid: evaluate_predictions(wf_22_25_preds[mid]) for mid in model_ids},
            "finalHoldout_2026": {mid: evaluate_predictions(holdout_26_preds[mid]) for mid in model_ids},
            "combinedOos_2022_2026": {mid: evaluate_predictions(all_oos_preds[mid]) for mid in model_ids},
        },
        "auditSamples": audit_samples,
        "manifestRef": str(MANIFEST_PATH.relative_to(ROOT)).replace("\\", "/"),
    }
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="P3-B strict Walk-Forward backtest")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--fetch", action="store_true", help="Fetch fresh historical data, cache locally, and run backtest")
    group.add_argument("--offline", action="store_true", help="Verify SHA-256 cached files and run backtest offline")
    args = parser.parse_args(argv)

    if args.fetch:
        fetch_and_cache_all()
    datasets, manifest = load_cached_datasets()
    report = run_walk_forward_backtest(datasets, manifest)
    _write_json(REPORT_PATH, report)

    ds_sum = report["datasetSummary"]
    print(f"Aligned target days: {ds_sum['totalAlignedTargetDays']} ({ds_sum['firstTargetDate']} .. {ds_sum['lastTargetDate']})")
    print(f"OOS 2022-2026 N={ds_sum['coverageTestDateIdenticalCount']} | WF22-25={report['aggregates']['walkForward_2022_2025']['CANDIDATE_12F']['n']} | Holdout2026={report['aggregates']['finalHoldout_2026']['CANDIDATE_12F']['n']}")
    for section_label, agg in (
        ("Walk-Forward 2022-2025", report["aggregates"]["walkForward_2022_2025"]),
        ("Final Holdout 2026", report["aggregates"]["finalHoldout_2026"]),
        ("Combined OOS 2022-2026", report["aggregates"]["combinedOos_2022_2026"]),
    ):
        print(f"\n=== {section_label} ===")
        for mid, m in agg.items():
            print(
                f"  {mid:28s}: N={m['n']:4d} Acc={m['accuracyPct']:5.2f}% BalAcc={m['balancedAccuracyPct']:5.2f}% "
                f"Brier={m['brierScore']:.4f} LogLoss={m['logLoss']:.4f} ECE_all={m['eceAllClasses']:.4f} "
                f"MAE={m['maeRetPct']:.4f}% RMSE={m['rmseRetPct']:.4f}%"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
