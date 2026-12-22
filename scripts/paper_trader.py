"""Local background virtual stock trader ('平行宇宙的我') for TW + US stocks & ETFs.

100% paper trading (no real brokerage APIs). Persists state to data/paper_trader_state.json
(gitignored) and refreshes dist/private/index.html so the private dashboard stays in sync.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
STATE_FILE = ROOT / "data" / "paper_trader_state.json"
CAL_FILE = ROOT / "data" / "tw_calendar.json"
TZ_TP = dt.timezone(dt.timedelta(hours=8))
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"

TRADER_NAME = "平行宇宙的我"
INITIAL_CASH = 50000
TARGET_EQUITY = 100000
CHALLENGE_DAYS = 5
FEE_RATE = 0.001425
FEE_DISC = 0.28
US_FEE_RATE = 0.001
SLIPPAGE = 0.001
STOP_LOSS_PCT = -3.5
LEV_US_STOP_LOSS_PCT = -5.0
TRAIL_ACTIVATE_PCT = 5.0
TRAIL_PULLBACK_PCT = 2.5
HALF_TP_PCT = 8.5
MAX_POSITIONS = 3
COOLDOWN_SEC = 1800
DEFAULT_FX = 33.0

CORE_ETFS = [
    ("0050", "元大台灣50", "etf"),
    ("0052", "富邦科技", "etf"),
    ("00631L", "元大台灣50正2", "etf"),
    ("00685L", "群益臺灣加權正2", "etf"),
    ("00632R", "元大台灣50反1", "etf"),
    ("00981A", "主動統一台股增長", "etf"),
    ("00403A", "主動統一升級50", "etf"),
]

US_UNIVERSE = [
    ("NVDA", "輝達", "NASDAQ:NVDA", "us_stock"),
    ("TSM", "台積電ADR", "NYSE:TSM", "us_stock"),
    ("AVGO", "博通", "NASDAQ:AVGO", "us_stock"),
    ("AMD", "超微", "NASDAQ:AMD", "us_stock"),
    ("MU", "美光", "NASDAQ:MU", "us_stock"),
    ("ARM", "安謀", "NASDAQ:ARM", "us_stock"),
    ("ASML", "艾司摩爾", "NASDAQ:ASML", "us_stock"),
    ("PLTR", "Palantir", "NASDAQ:PLTR", "us_stock"),
    ("MRVL", "邁威爾", "NASDAQ:MRVL", "us_stock"),
    ("SMCI", "美超微", "NASDAQ:SMCI", "us_stock"),
    ("META", "Meta", "NASDAQ:META", "us_stock"),
    ("MSFT", "微軟", "NASDAQ:MSFT", "us_stock"),
    ("GOOGL", "Alphabet", "NASDAQ:GOOGL", "us_stock"),
    ("AMZN", "亞馬遜", "NASDAQ:AMZN", "us_stock"),
    ("AAPL", "蘋果", "NASDAQ:AAPL", "us_stock"),
    ("TSLA", "特斯拉", "NASDAQ:TSLA", "us_stock"),
    ("COIN", "Coinbase", "NASDAQ:COIN", "us_stock"),
    ("MSTR", "Strategy", "NASDAQ:MSTR", "us_stock"),
    ("QQQ", "那斯達克100 ETF", "NASDAQ:QQQ", "us_etf"),
    ("SPY", "標普500 ETF", "AMEX:SPY", "us_etf"),
    ("SOXL", "費半3倍做多", "AMEX:SOXL", "us_etf"),
    ("SOXS", "費半3倍做空", "AMEX:SOXS", "us_etf"),
    ("TQQQ", "那指3倍做多", "NASDAQ:TQQQ", "us_etf"),
    ("SQQQ", "那指3倍做空", "NASDAQ:SQQQ", "us_etf"),
    ("NVDL", "輝達2倍做多", "NASDAQ:NVDL", "us_etf"),
]
US_LEV_CODES = {"SOXL", "SOXS", "TQQQ", "SQQQ", "NVDL"}
US_INVERSE_CODES = {"SOXS", "SQQQ"}


def is_us_market(code: str, market: str = "", kind: str = "") -> bool:
    if market == "US" or str(kind or "").startswith("us"):
        return True
    return bool(re.match(r"^[A-Z]{1,6}$", str(code or "").strip()))


def is_etf_code(code: str, kind: str = "") -> bool:
    if kind in ("etf", "us_etf"):
        return True
    return bool(re.match(r"^00\d{3,4}[A-Z]?$", str(code or "").strip(), re.I))


def _num(v) -> float | None:
    if v is None:
        return None
    s = str(v).replace(",", "").replace("+", "").strip()
    if not s or s in ("-", "--", "N/A", "null"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _get_json(url: str, timeout: int = 12, referer: str | None = None, post_data: dict | None = None) -> dict | list:
    headers = {"User-Agent": UA}
    if referer:
        headers["Referer"] = referer
    data = None
    if post_data is not None:
        data = json.dumps(post_data).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def is_tw_trading_day(d: dt.date) -> bool:
    ds = d.isoformat()
    if CAL_FILE.exists():
        cal = json.loads(CAL_FILE.read_text(encoding="utf-8"))
        if ds in (cal.get("specialTradingDays") or {}):
            return True
        if ds in (cal.get("holidays") or {}) or ds in (cal.get("adHocClosures") or {}):
            return False
    return d.weekday() < 5


def _is_us_dst(now_utc: dt.datetime) -> bool:
    """US Eastern DST (2nd Sun in March 07:00 UTC to 1st Sun in Nov 06:00 UTC)."""
    y = now_utc.year
    mar1 = dt.datetime(y, 3, 1, tzinfo=dt.timezone.utc)
    dst_start = mar1 + dt.timedelta(days=(6 - mar1.weekday()) % 7 + 7, hours=7)
    nov1 = dt.datetime(y, 11, 1, tzinfo=dt.timezone.utc)
    dst_end = nov1 + dt.timedelta(days=(6 - nov1.weekday()) % 7, hours=6)
    return dst_start <= now_utc < dst_end


def get_us_session(now_utc: dt.datetime | None = None) -> tuple[bool, str, int]:
    u = (now_utc or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc)
    offset = dt.timedelta(hours=-4 if _is_us_dst(u) else -5)
    now_ny = u.astimezone(dt.timezone(offset))
    ds = now_ny.date().isoformat()
    if now_ny.weekday() >= 5 or now_ny.strftime("%m-%d") in ("12-25", "01-01", "07-04"):
        return False, ds, 0
    mins = now_ny.hour * 60 + now_ny.minute
    return (570 <= mins <= 960), ds, mins


def create_initial_state(start_date: str | None = None) -> dict:
    now_tp = dt.datetime.now(TZ_TP)
    sd = start_date or now_tp.date().isoformat()
    iso = now_tp.isoformat(timespec="seconds")
    return {
        "version": 2,
        "traderName": TRADER_NAME,
        "initialCash": INITIAL_CASH,
        "targetEquity": TARGET_EQUITY,
        "challengeDays": CHALLENGE_DAYS,
        "startDate": sd,
        "tradingDaysUsed": [],
        "status": "running",
        "cash": INITIAL_CASH,
        "positions": {},
        "trades": [],
        "equityCurve": [{"ts": iso, "date": sd, "equity": INITIAL_CASH, "cash": INITIAL_CASH, "marketValue": 0}],
        "cooldowns": {},
        "totalFees": 0,
        "totalTax": 0,
        "wins": 0,
        "losses": 0,
        "realizedPnl": 0,
        "lastFxRate": DEFAULT_FX,
        "lastScanAt": None,
        "lastScanSummary": "待背景掃描（台股＋美股）",
        "universeCount": 0,
        "updatedAt": iso,
        "source": "python_daemon",
    }


def load_state() -> dict:
    if STATE_FILE.exists():
        try:
            data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("cash"), (int, float)):
                return data
        except Exception:
            pass
    return create_initial_state()


def save_state(pt: dict) -> None:
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(json.dumps(pt, ensure_ascii=False, indent=2), encoding="utf-8")


def calc_buy_fill(price: float, shares: float, is_us: bool = False, fx_rate: float = DEFAULT_FX) -> dict | None:
    sh = round(shares, 4) if is_us else int(shares)
    if price <= 0 or (sh < 0.01 if is_us else sh < 1):
        return None
    fx = fx_rate if is_us else 1.0
    fill_px = round(price * (1 + SLIPPAGE), 2)
    gross_twd = round(fill_px * sh * fx)
    fee = max(1, math.floor(gross_twd * (US_FEE_RATE if is_us else FEE_RATE * FEE_DISC)))
    return {"fillPrice": fill_px, "shares": sh, "gross": gross_twd, "fee": fee, "totalCost": gross_twd + fee, "fxRate": fx}


def calc_sell_fill(price: float, shares: float, code: str, kind: str = "", is_us: bool = False, fx_rate: float = DEFAULT_FX) -> dict | None:
    sh = round(shares, 4) if is_us else int(shares)
    if price <= 0 or (sh < 0.001 if is_us else sh < 1):
        return None
    fx = fx_rate if is_us else 1.0
    fill_px = round(price * (1 - SLIPPAGE), 2)
    gross_twd = round(fill_px * sh * fx)
    fee = max(1, math.floor(gross_twd * (US_FEE_RATE if is_us else FEE_RATE * FEE_DISC)))
    tax = 0 if is_us else math.floor(gross_twd * (0.001 if is_etf_code(code, kind) else 0.003))
    return {"fillPrice": fill_px, "shares": sh, "gross": gross_twd, "fee": fee, "tax": tax, "netProceeds": max(0, gross_twd - fee - tax), "fxRate": fx}


def fetch_us_live_candidates() -> tuple[list[dict], dict[str, float], float, dict]:
    """Fetch real-time US stock/ETF quotes + indicators + live USD/TWD FX via TradingView scanner."""
    tickers = [tv for _, _, tv, _ in US_UNIVERSE] + ["FX_IDC:USDTWD", "TVC:SOX"]
    meta_by_tv = {tv: (code, name, kind) for code, name, tv, kind in US_UNIVERSE}
    payload = {
        "symbols": {"tickers": tickers},
        "columns": ["name", "close", "change", "open", "high", "low", "volume", "RSI", "MACD.macd", "MACD.signal", "SMA20"],
    }
    candidates: list[dict] = []
    price_map: dict[str, float] = {}
    fx_rate = DEFAULT_FX
    macro = {"qqqChg": 0.0, "soxChg": 0.0}
    try:
        j = _get_json("https://scanner.tradingview.com/global/scan", timeout=12, post_data=payload)
        for row in j.get("data") or []:
            sym = row.get("s")
            d = row.get("d") or []
            if len(d) < 11 or d[1] is None:
                continue
            close = float(d[1])
            chg = float(d[2] or 0.0)
            if sym == "FX_IDC:USDTWD":
                if 20 < close < 45:
                    fx_rate = close
                continue
            if sym == "TVC:SOX":
                macro["soxChg"] = chg
                continue
            if sym not in meta_by_tv:
                continue
            code, name, kind = meta_by_tv[sym]
            if code == "QQQ":
                macro["qqqChg"] = chg
            price_map[code] = close
            candidates.append({
                "code": code, "name": name, "market": "US", "kind": kind,
                "price": close, "changePct": round(chg, 2),
                "rsi": d[7], "macd": d[8], "macdSig": d[9], "sma20": d[10],
                "volume": d[6] or 0,
            })
    except Exception as e:
        print(f"[warn] 美股報價抓取異常：{e}")
    return candidates, price_map, fx_rate, macro


def fetch_twse_mis_quotes(codes: list[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    uniq = list(dict.fromkeys([c.strip() for c in codes if c.strip() and not is_us_market(c)]))
    for i in range(0, len(uniq), 35):
        batch = uniq[i : i + 35]
        ex_ch = "|".join(f"tse_{c}.tw" for c in batch)
        url = f"https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch={urllib.parse.quote(ex_ch, safe='|')}&json=1&delay=0"
        try:
            j = _get_json(url, timeout=10, referer="https://mis.twse.com.tw/stock/")
            for m in j.get("msgArray") or []:
                code = str(m.get("c") or "").strip()
                z = _num(m.get("z"))
                y = _num(m.get("y"))
                if z is None:
                    b0 = _num(str(m.get("b") or "").split("_")[0])
                    a0 = _num(str(m.get("a") or "").split("_")[0])
                    z = b0 or a0 or y
                if not code or not z or z <= 0:
                    continue
                chg_pct = ((z / y) - 1) * 100 if (y and y > 0) else 0.0
                out[code] = {
                    "code": code, "name": str(m.get("n") or code).strip(),
                    "price": z, "prevClose": y, "changePct": round(chg_pct, 2), "volume": _num(m.get("v")) or 0,
                }
        except Exception:
            continue
    return out


def fetch_tw_candidates(held_codes: list[str]) -> tuple[list[dict], dict[str, float]]:
    inst_map: dict[str, float] = {}
    try:
        t86 = _get_json("https://www.twse.com.tw/rwd/zh/fund/T86?selectType=ALLBUT0999&response=json", timeout=12)
        if t86.get("stat") == "OK":
            for r in t86.get("data") or []:
                code = str(r[0] or "").strip()
                if not re.match(r"^\d{4,6}[A-Z]?$", code) or len(r) < 12:
                    continue
                inst_map[code] = (_num(r[4]) or 0) + (_num(r[7]) or 0) + (_num(r[10]) or 0) + (_num(r[11]) or 0)
    except Exception:
        pass

    day_all: list[dict] = []
    try:
        rows = _get_json("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", timeout=12)
        if isinstance(rows, list):
            for r in rows:
                code = str(r.get("Code") or "").strip()
                if not re.match(r"^\d{4,6}[A-Z]?$", code):
                    continue
                close = _num(r.get("ClosingPrice"))
                vol = _num(r.get("TradeVolume")) or 0
                chg = _num(r.get("Change")) or 0
                if not close or close < 10 or vol < 500_000:
                    continue
                prev = close - chg
                chg_pct = (chg / prev * 100) if prev > 0 else 0.0
                day_all.append({
                    "code": code, "name": str(r.get("Name") or code).strip(),
                    "kind": "etf" if is_etf_code(code) else "stock",
                    "close": close, "chgPct": chg_pct, "instAmtYi": round((inst_map.get(code, 0) * close) / 1e8, 2),
                })
    except Exception:
        pass

    day_all.sort(key=lambda x: (x["instAmtYi"] * 1.5 + max(-3.0, min(6.0, x["chgPct"]))), reverse=True)
    seed_codes = [c for c in held_codes if not is_us_market(c)] + [c for c, _, _ in CORE_ETFS] + [x["code"] for x in day_all[:45]]
    live_map = fetch_twse_mis_quotes(seed_codes)
    meta_by_code = {x["code"]: x for x in day_all}
    for c, nm, kd in CORE_ETFS:
        meta_by_code.setdefault(c, {"code": c, "name": nm, "kind": kd, "instAmtYi": 0.0})

    candidates: list[dict] = []
    price_map: dict[str, float] = {}
    for code, q in live_map.items():
        m = meta_by_code.get(code, {"name": q["name"], "kind": "etf" if is_etf_code(code) else "stock", "instAmtYi": 0.0})
        price_map[code] = q["price"]
        candidates.append({
            "code": code, "name": m.get("name") or q["name"], "market": "TW",
            "kind": m.get("kind") or ("etf" if is_etf_code(code) else "stock"),
            "price": q["price"], "changePct": q["changePct"], "amt1Yi": m.get("instAmtYi", 0.0),
        })
    return candidates, price_map


def score_candidate(cand: dict, macro: dict) -> tuple[float, list[str]]:
    px = cand.get("price", 0)
    chg = cand.get("changePct", 0)
    us = is_us_market(cand.get("code", ""), cand.get("market", ""), cand.get("kind", ""))
    if us:
        if px < 2:
            return -99.0, []
        score = 0.0
        reasons: list[str] = []
        qqq_chg = macro.get("qqqChg", 0.0)
        sox_chg = macro.get("soxChg", 0.0)
        us_bear = qqq_chg <= -1.2 or sox_chg <= -2.0
        above_sma20 = cand.get("sma20") is not None and px > float(cand["sma20"])
        macd_bull = cand.get("macd") is not None and cand.get("macdSig") is not None and float(cand["macd"]) > float(cand["macdSig"])
        rsi = float(cand["rsi"]) if cand.get("rsi") is not None else None

        if cand["code"] in US_INVERSE_CODES:
            if us_bear and chg >= 1.5:
                score += 3.2
                reasons.append(f"美股轉弱(QQQ {qqq_chg:.1f}%)反向做空動能+{chg:.1f}%")
                if chg >= 5.0:
                    score += 1.0
                    reasons.append("空方趨勢加速")
                if above_sma20:
                    score += 0.8
                    reasons.append("站上20日線")
            else:
                return -99.0, ["美股未明顯轉空"]
        else:
            if us_bear and chg < 1.5:
                return -99.0, ["美股偏空略過弱勢多單"]
            if 1.5 <= chg <= 12.0:
                score += 1.8
                reasons.append(f"盤中強勢+{chg:.1f}%")
            elif chg > 12.0:
                score += 0.7
                reasons.append(f"急漲+{chg:.1f}%")
            elif chg < -2.0:
                score -= 1.5
            if above_sma20:
                score += 1.0
                reasons.append("站上MA20")
            if macd_bull:
                score += 0.9
                reasons.append("MACD偏多")
            if rsi is not None and 52 <= rsi <= 74:
                score += 0.8
                reasons.append(f"RSI {round(rsi)}強勢區")
            elif rsi is not None and rsi > 80:
                score -= 1.0
                reasons.append("RSI過熱")
            if cand["code"] in US_LEV_CODES and qqq_chg >= 0.8 and chg >= 1.5:
                score += 1.2
                reasons.append("美股強多啟動槓桿衝刺")
        return round(score, 2), reasons

    if px < 10 or chg >= 9.4 or chg <= -9.4:
        return -99.0, ["漲跌停鎖死或低價略過"]
    score = 0.0
    reasons = []
    if 1.2 <= chg <= 7.5:
        score += 1.8
        reasons.append(f"盤中強勢+{chg:.1f}%")
    elif chg > 7.5:
        score += 0.5
        reasons.append(f"漲幅偏大+{chg:.1f}%")
    elif chg < -2.0:
        score -= 1.5
    amt = cand.get("amt1Yi", 0.0)
    if amt >= 3.0:
        score += 2.0
        reasons.append(f"法人大買{amt:.1f}億")
    elif amt >= 1.0:
        score += 1.2
        reasons.append(f"法人買超{amt:.1f}億")
    if cand.get("code") in ("00631L", "00685L") and chg >= 1.0:
        score += 1.2
        reasons.append("正2槓桿動能轉強")
    return round(score, 2), reasons


def compute_equity(pt: dict, price_map: dict[str, float], fx_rate: float) -> tuple[int, int]:
    mv = 0
    for pos in pt.get("positions", {}).values():
        us = is_us_market(pos["code"], pos.get("market", ""), pos.get("kind", ""))
        px = price_map.get(pos["code"], pos.get("lastPrice", pos["avgCost"]))
        est = calc_sell_fill(px, pos["shares"], pos["code"], pos.get("kind", ""), is_us=us, fx_rate=fx_rate)
        mv += est["netProceeds"] if est else round(px * pos["shares"] * (fx_rate if us else 1.0))
    return round(pt["cash"] + mv), round(mv)


def run_once(rebuild_private: bool = True) -> dict:
    now_utc = dt.datetime.now(dt.timezone.utc)
    now_tp = now_utc.astimezone(TZ_TP)
    now_iso = now_tp.isoformat(timespec="seconds")
    tw_today = now_tp.date().isoformat()
    tw_mins = now_tp.hour * 60 + now_tp.minute
    tw_open = is_tw_trading_day(now_tp.date()) and (540 <= tw_mins <= 810)
    us_open, us_date, us_mins = get_us_session(now_utc)

    pt = load_state()
    pt["source"] = "python_daemon"
    if pt.get("status") != "running":
        pt["lastScanAt"] = now_iso
        pt["lastScanSummary"] = f"目前狀態為 {pt.get('status')}，略過自動下單"
        save_state(pt)
        return pt

    if not tw_open and not us_open:
        pt["lastScanAt"] = now_iso
        pt["lastScanSummary"] = "台股與美股均休市中（背景待機：台股 09:00–13:30 / 美股 22:30–05:00）"
        pt["updatedAt"] = now_iso
        save_state(pt)
        print(f"[{now_iso}] 台美雙休市待機 | 現金 NT$ {round(pt['cash']):,}")
        return pt

    active_date = tw_today if tw_open else us_date
    if active_date not in pt["tradingDaysUsed"]:
        pt["tradingDaysUsed"].append(active_date)
        pt["tradingDaysUsed"].sort()

    held_codes = list(pt["positions"].keys())
    candidates: list[dict] = []
    price_map: dict[str, float] = {}
    fx_rate = float(pt.get("lastFxRate") or DEFAULT_FX)
    macro = {"qqqChg": 0.0, "soxChg": 0.0}

    if tw_open:
        tw_c, tw_p = fetch_tw_candidates(held_codes)
        candidates.extend(tw_c)
        price_map.update(tw_p)
    if us_open:
        us_c, us_p, live_fx, us_macro = fetch_us_live_candidates()
        candidates.extend(us_c)
        price_map.update(us_p)
        fx_rate = live_fx
        macro.update(us_macro)
    pt["lastFxRate"] = fx_rate

    day_num = len(pt["tradingDaysUsed"])
    tw_final = tw_open and day_num >= pt.get("challengeDays", CHALLENGE_DAYS) and tw_mins >= 800
    us_final = us_open and day_num >= pt.get("challengeDays", CHALLENGE_DAYS) and us_mins >= 945
    actions = 0

    # 1. Exits
    for code in list(pt["positions"].keys()):
        pos = pt["positions"][code]
        us = is_us_market(code, pos.get("market", ""), pos.get("kind", ""))
        if (us and not us_open) or (not us and not tw_open):
            continue
        px = price_map.get(code)
        if not px or px <= 0:
            continue
        pos["lastPrice"] = px
        pos["highPrice"] = max(pos.get("highPrice", pos["avgCost"]), px)
        gross_ret = (px / pos["avgCost"] - 1) * 100
        peak_ret = (pos["highPrice"] / pos["avgCost"] - 1) * 100
        pullback = (px / pos["highPrice"] - 1) * 100
        stop_pct = LEV_US_STOP_LOSS_PCT if code in US_LEV_CODES else STOP_LOSS_PCT

        tag = reason = None
        sell_sh = pos["shares"]
        if (us and us_final) or (not us and tw_final):
            tag, reason = "結算", f"第 {day_num} 交易日尾盤自動結算清倉"
        elif gross_ret <= stop_pct:
            tag, reason = "停損", f"觸及 {stop_pct}% 硬停損紀律（現價 {px} vs 均價 {pos['avgCost']}）"
        elif peak_ret >= TRAIL_ACTIVATE_PCT and pullback <= -TRAIL_PULLBACK_PCT:
            tag, reason = "移動停利", f"曾衝高 +{peak_ret:.1f}%，回吐 {abs(pullback):.1f}% 觸發移動停利"
        elif not pos.get("halfTpDone") and gross_ret >= HALF_TP_PCT and (pos["shares"] >= 0.04 if us else pos["shares"] >= 2):
            sell_sh = round(pos["shares"] / 2, 4) if us else (pos["shares"] // 2)
            tag, reason = "分批停利", f"單筆獲利 +{gross_ret:.1f}%，先停利半數鎖利"

        if tag:
            fill = calc_sell_fill(px, sell_sh, code, pos.get("kind", ""), is_us=us, fx_rate=fx_rate)
            if fill:
                ratio = sell_sh / pos["shares"]
                total_cost = pos.get("costTwd") or (round(pos["avgCost"] * pos["shares"] * (pos.get("entryFxRate", fx_rate) if us else 1.0)) + pos.get("entryFee", 0))
                cost_basis = round(total_cost * ratio)
                pnl = fill["netProceeds"] - cost_basis
                pnl_pct = round((pnl / cost_basis) * 100, 2) if cost_basis > 0 else 0.0
                pt["cash"] = round(pt["cash"] + fill["netProceeds"], 2)
                pt["totalFees"] += fill["fee"]
                pt["totalTax"] += fill["tax"]
                pt["realizedPnl"] = round(pt.get("realizedPnl", 0) + pnl, 2)
                if pnl >= 0:
                    pt["wins"] = pt.get("wins", 0) + 1
                else:
                    pt["losses"] = pt.get("losses", 0) + 1
                if sell_sh >= pos["shares"] - 1e-6:
                    del pt["positions"][code]
                else:
                    pos["shares"] = round(pos["shares"] - sell_sh, 4) if us else (pos["shares"] - sell_sh)
                    pos["costTwd"] = max(0, total_cost - cost_basis)
                    pos["halfTpDone"] = True
                if tag == "停損":
                    pt.setdefault("cooldowns", {})[code] = int((time.time() + COOLDOWN_SEC) * 1000)
                pt["trades"].insert(0, {
                    "id": f"PY{int(time.time())}_{code}",
                    "ts": now_iso, "date": active_date, "market": "US" if us else "TW",
                    "currency": "USD" if us else "TWD", "fxRate": fx_rate if us else 1.0,
                    "side": "SELL", "tag": tag, "code": code, "name": pos.get("name", code),
                    "shares": sell_sh, "price": fill["fillPrice"], "gross": fill["gross"],
                    "fee": fill["fee"], "tax": fill["tax"], "net": fill["netProceeds"],
                    "realizedPnl": pnl, "realizedPnlPct": pnl_pct, "reason": reason,
                })
                actions += 1

    if (tw_final or us_final) and not pt["positions"]:
        pt["status"] = "completed"

    # 2. Entries
    now_ms = int(time.time() * 1000)
    allow_tw = tw_open and tw_mins < 795
    allow_us = us_open and us_mins < 940
    if pt["status"] == "running" and (allow_tw or allow_us) and len(pt["positions"]) < MAX_POSITIONS and pt["cash"] >= 3000:
        ranked = []
        for c in candidates:
            us = is_us_market(c["code"], c.get("market", ""), c.get("kind", ""))
            if (us and not allow_us) or (not us and not allow_tw):
                continue
            if c["code"] in pt["positions"] or pt.get("cooldowns", {}).get(c["code"], 0) > now_ms:
                continue
            sc, rsn = score_candidate(c, macro)
            if sc >= 2.2:
                ranked.append((sc, rsn, c, us))
        ranked.sort(key=lambda x: x[0], reverse=True)
        for sc, rsn, cand, us in ranked[: MAX_POSITIONS - len(pt["positions"])]:
            if pt["cash"] < 3000:
                break
            eq, mv = compute_equity(pt, price_map, fx_rate)
            if eq > 0 and mv / eq >= 0.88:
                break
            budget = min(pt["cash"], round(eq * 0.45))
            fx = fx_rate if us else 1.0
            unit_twd = cand["price"] * (1 + SLIPPAGE) * fx * (1 + (US_FEE_RATE if us else FEE_RATE * FEE_DISC))
            shares = math.floor(((budget - 5) / unit_twd) * 10000) / 10000 if us else int((budget - 2) // unit_twd)
            if shares < (0.01 if us else 1):
                continue
            fill = calc_buy_fill(cand["price"], shares, is_us=us, fx_rate=fx)
            while fill and fill["totalCost"] > pt["cash"] and (shares > 0.02 if us else shares > 1):
                shares = round(shares - 0.01, 4) if us else (shares - 1)
                fill = calc_buy_fill(cand["price"], shares, is_us=us, fx_rate=fx)
            if not fill or fill["totalCost"] > pt["cash"]:
                continue
            pt["cash"] = round(pt["cash"] - fill["totalCost"], 2)
            pt["totalFees"] += fill["fee"]
            pt["positions"][cand["code"]] = {
                "code": cand["code"], "name": cand["name"], "market": "US" if us else "TW",
                "currency": "USD" if us else "TWD", "kind": cand["kind"],
                "shares": fill["shares"], "avgCost": fill["fillPrice"], "highPrice": fill["fillPrice"],
                "lastPrice": cand["price"], "entryFxRate": fx, "entryFee": fill["fee"],
                "costTwd": fill["totalCost"], "entryTime": now_iso, "entryDate": active_date, "halfTpDone": False,
            }
            m_tag = "[美股]" if us else "[台股]"
            pt["trades"].insert(0, {
                "id": f"PY{int(time.time())}_{cand['code']}",
                "ts": now_iso, "date": active_date, "market": "US" if us else "TW",
                "currency": "USD" if us else "TWD", "fxRate": fx,
                "side": "BUY", "tag": "買進", "code": cand["code"], "name": cand["name"],
                "shares": fill["shares"], "price": fill["fillPrice"], "gross": fill["gross"],
                "fee": fill["fee"], "tax": 0, "net": -fill["totalCost"],
                "realizedPnl": None, "realizedPnlPct": None,
                "reason": f"{m_tag} 全市場掃描評分 +{sc}（{'、'.join(rsn[:3])}）",
            })
            actions += 1

    pt["trades"] = pt["trades"][:150]
    eq, mv = compute_equity(pt, price_map, fx_rate)
    pt["equityCurve"].append({"ts": now_iso, "date": active_date, "equity": eq, "cash": round(pt["cash"]), "marketValue": mv})
    pt["equityCurve"] = pt["equityCurve"][-200:]
    mkt_lbl = "＋".join([x for x in ("台股盤中" if tw_open else "", "美股盤中" if us_open else "") if x])
    pt["universeCount"] = len(candidates)
    pt["lastScanAt"] = now_iso
    pt["lastScanSummary"] = f"{mkt_lbl}背景掃描 {len(candidates)} 檔，執行 {actions} 筆交易"
    pt["updatedAt"] = now_iso
    save_state(pt)
    print(f"[{now_iso}] {mkt_lbl} 掃描 {len(candidates)} 檔 | 成交 {actions} 筆 | 總淨值 NT$ {eq:,} ({(eq/INITIAL_CASH-1)*100:+.2f}%) | 匯率 {fx_rate:.2f}")

    if rebuild_private:
        try:
            sys.path.insert(0, str(ROOT / "scripts"))
            import build as dash_build
            snap = dash_build.load_base_snap()
            dash_build.build_target("private", snap, proxy_url="https://tw-stock-relay.sgoylo0932.workers.dev")
        except Exception as e:
            print(f"[warn] 私人版重建略過：{e}")
    return pt


def main() -> None:
    p = argparse.ArgumentParser(description="平行宇宙的我 — 私人版台美股背景自動模擬交易員")
    p.add_argument("--once", action="store_true", help="立即執行一次掃描")
    p.add_argument("--daemon", action="store_true", help="常駐背景排程模式（台美盤中自動掃描）")
    p.add_argument("--interval", type=int, default=300, help="掃描間隔秒數（預設 300 秒）")
    p.add_argument("--reset", action="store_true", help="重置虛擬資金為 50,000 元重新挑戰")
    p.add_argument("--no-rebuild", action="store_true", help="不自動重建私人版 HTML")
    args = p.parse_args()

    if args.reset:
        pt = create_initial_state()
        save_state(pt)
        print(f"已重置「{TRADER_NAME}」為本金 NT$ {INITIAL_CASH:,}（{STATE_FILE}）")
        return

    if args.daemon:
        print(f"=== {TRADER_NAME} 台美股背景自動交易啟動（每 {args.interval} 秒掃描；台股 09:00–13:30 / 美股 22:30–05:00）===")
        while True:
            try:
                run_once(rebuild_private=not args.no_rebuild)
            except Exception as e:
                print(f"[error] 掃描異常：{e}")
            time.sleep(max(30, args.interval))
    else:
        run_once(rebuild_private=not args.no_rebuild)


if __name__ == "__main__":
    main()
