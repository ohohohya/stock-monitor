"""Virtual stock & futures trader ('巴肥特' Pro v4).

Supports:
- TW Spot (odd-lots, 09:00-13:30 TPE)
- TAIFEX Micro-TAIEX Futures TMF (Day 08:45-13:45 & After-Hours/Night 15:00-05:00 TPE, LONG/SHORT)
- US Stocks & Leveraged/Inverse ETFs (fractional, 09:30-16:00 ET)
- Option B Aggressive Challenge Mode (default) + Conservative toggle + Pyramiding (+1.0R add-on)
100% paper trading, zero real brokerage APIs.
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
WORKER_URL = "https://tw-stock-relay.sgoylo0932.workers.dev"
TZ_TP = dt.timezone(dt.timedelta(hours=8))
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"

TRADER_NAME = "巴肥特"
STRATEGY_VERSION = "Pro v4 (方案B進取+加碼+微台日夜盤)"
INITIAL_CASH = 50000
TARGET_EQUITY = 100000
MIN_INITIAL_CASH = 10000
MAX_INITIAL_CASH = 100000000
MAX_TARGET_EQUITY = 1000000000
CHALLENGE_DAYS = 5
FEE_RATE = 0.001425
FEE_DISC = 0.28
US_FEE_RATE = 0.001
SLIPPAGE = 0.001
STOP_LOSS_PCT = -3.5
LEV_US_STOP_LOSS_PCT = -5.0
TRAIL_ACTIVATE_R = 1.5
TRAIL_PULLBACK_PCT = 2.5
MAX_POSITIONS = 3
COOLDOWN_SEC = 1800
DEFAULT_FX = 33.0

# 2026 TAIFEX official Micro-TAIEX Futures (TMF 微型臺指期貨) specs
TMF_MULT = 10
TMF_INIT_MARGIN = 35050
TMF_MAINT_MARGIN = 26900
TMF_FEE = 15
TMF_TAX_RATE = 0.00002
TMF_SLIP_PTS = 2
TMF_MIN_STOP_PTS = 120
TMF_MAX_STOP_PTS = 260
TMF_DEFAULT_STOP_PTS = 180

RISK_PROFILES = {
    "aggressive": {
        "key": "aggressive",
        "label": "方案B 進取快打檔",
        "riskPerTradePct": 4.5,
        "maxPortfolioHeatPct": 14.0,
        "maxNetLeverage": 2.8,
        "maxSinglePosPct": 0.50,
        "maxLevPosPct": 0.45,
        "minScore": 1.6,
        "trailActivateR": 1.0,
        "halfTpR": 2.2,
        "pyramidAtR": 1.0,
        "allowPyramid": True,
        "cooldownSec": 600,
        "futBreakevenPts": 80,
        "futTrailActivatePts": 150,
        "futTrailPullbackPts": 50,
        "futTpPts": 300,
        "ddDefensivePct": 10.0,
        "ddBreakerPct": 20.0,
    },
    "conservative": {
        "key": "conservative",
        "label": "穩健專業檔",
        "riskPerTradePct": 2.0,
        "maxPortfolioHeatPct": 6.5,
        "maxNetLeverage": 1.8,
        "maxSinglePosPct": 0.38,
        "maxLevPosPct": 0.28,
        "minScore": 2.2,
        "trailActivateR": 1.5,
        "halfTpR": 2.0,
        "pyramidAtR": 99.0,
        "allowPyramid": False,
        "cooldownSec": 1800,
        "futBreakevenPts": 140,
        "futTrailActivatePts": 240,
        "futTrailPullbackPts": 80,
        "futTpPts": 450,
        "ddDefensivePct": 5.0,
        "ddBreakerPct": 10.0,
    },
}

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
    ("NVDA", "輝達", "NASDAQ:NVDA", "us_stock", 1, "US_SEMI_LONG"),
    ("TSM", "台積電ADR", "NYSE:TSM", "us_stock", 1, "US_SEMI_LONG"),
    ("AVGO", "博通", "NASDAQ:AVGO", "us_stock", 1, "US_SEMI_LONG"),
    ("AMD", "超微", "NASDAQ:AMD", "us_stock", 1, "US_SEMI_LONG"),
    ("MU", "美光", "NASDAQ:MU", "us_stock", 1, "US_SEMI_LONG"),
    ("ARM", "安謀", "NASDAQ:ARM", "us_stock", 1, "US_SEMI_LONG"),
    ("ASML", "艾司摩爾", "NASDAQ:ASML", "us_stock", 1, "US_SEMI_LONG"),
    ("PLTR", "Palantir", "NASDAQ:PLTR", "us_stock", 1, "US_AI_SW"),
    ("MRVL", "邁威爾", "NASDAQ:MRVL", "us_stock", 1, "US_SEMI_LONG"),
    ("SMCI", "美超微", "NASDAQ:SMCI", "us_stock", 1, "US_AI_HW"),
    ("META", "Meta", "NASDAQ:META", "us_stock", 1, "US_MEGA"),
    ("MSFT", "微軟", "NASDAQ:MSFT", "us_stock", 1, "US_MEGA"),
    ("GOOGL", "Alphabet", "NASDAQ:GOOGL", "us_stock", 1, "US_MEGA"),
    ("AMZN", "亞馬遜", "NASDAQ:AMZN", "us_stock", 1, "US_MEGA"),
    ("AAPL", "蘋果", "NASDAQ:AAPL", "us_stock", 1, "US_MEGA"),
    ("TSLA", "特斯拉", "NASDAQ:TSLA", "us_stock", 1, "US_EV"),
    ("COIN", "Coinbase", "NASDAQ:COIN", "us_stock", 1, "US_CRYPTO"),
    ("MSTR", "Strategy", "NASDAQ:MSTR", "us_stock", 1, "US_CRYPTO"),
    ("QQQ", "那斯達克100 ETF", "NASDAQ:QQQ", "us_etf", 1, "US_INDEX_LONG"),
    ("SPY", "標普500 ETF", "AMEX:SPY", "us_etf", 1, "US_INDEX_LONG"),
    ("SOXL", "費半3倍做多", "AMEX:SOXL", "us_etf", 3, "US_TECH_LEV_LONG"),
    ("SOXS", "費半3倍做空", "AMEX:SOXS", "us_etf", -3, "US_TECH_LEV_SHORT"),
    ("TQQQ", "那指3倍做多", "NASDAQ:TQQQ", "us_etf", 3, "US_TECH_LEV_LONG"),
    ("SQQQ", "那指3倍做空", "NASDAQ:SQQQ", "us_etf", -3, "US_TECH_LEV_SHORT"),
    ("NVDL", "輝達2倍做多", "NASDAQ:NVDL", "us_etf", 2, "US_TECH_LEV_LONG"),
]
US_META = {u[0]: u for u in US_UNIVERSE}
US_LEV_CODES = {"SOXL", "SOXS", "TQQQ", "SQQQ", "NVDL"}
US_INVERSE_CODES = {"SOXS", "SQQQ"}
TW_LEV_MAP = {"00631L": 2, "00685L": 2, "00632R": -1}

PRO_TV_COLS = [
    "name", "close", "change", "open", "high", "low", "volume",
    "ATR", "VWAP", "RSI", "MACD.macd", "MACD.signal", "SMA20", "relative_volume_10d_calc",
]


def get_risk_profile(pt: dict | str) -> dict:
    mode = pt if isinstance(pt, str) else str(pt.get("riskProfile") or "aggressive")
    return RISK_PROFILES.get(mode, RISK_PROFILES["aggressive"])


def is_futures(code: str, market: str = "", kind: str = "") -> bool:
    return market == "TW_FUT" or kind == "futures" or str(code or "").strip() == "TMF"


def is_us_market(code: str, market: str = "", kind: str = "") -> bool:
    if is_futures(code, market, kind):
        return False
    if market == "US" or str(kind or "").startswith("us"):
        return True
    return bool(re.match(r"^[A-Z]{1,6}$", str(code or "").strip()))


def is_etf_code(code: str, kind: str = "") -> bool:
    if kind in ("etf", "us_etf"):
        return True
    return bool(re.match(r"^00\d{3,4}[A-Z]?$", str(code or "").strip(), re.I))


def get_leverage(code: str, direction: str = "LONG") -> int:
    c = str(code or "").strip()
    if c == "TMF":
        return -3 if direction == "SHORT" else 3
    if c in US_META:
        return US_META[c][4]
    return TW_LEV_MAP.get(c, 1)


def get_corr_group(code: str, direction: str = "LONG") -> str:
    c = str(code or "").strip()
    if c == "TMF":
        return "TW_FUT_SHORT" if direction == "SHORT" else "TW_FUT_LONG"
    if c in US_META:
        return US_META[c][5]
    if c in ("00631L", "00685L"):
        return "TW_INDEX_LEV_LONG"
    if c == "00632R":
        return "TW_INDEX_SHORT"
    if c in ("0050", "0052"):
        return "TW_INDEX_LONG"
    return f"TW_{c}"


def is_leveraged(code: str) -> bool:
    return abs(get_leverage(code)) >= 2


def calc_dynamic_stop_pct(cand: dict) -> float:
    px = float(cand.get("price") or 0)
    atr = float(cand.get("atr") or 0)
    lev = is_leveraged(cand.get("code", ""))
    fallback = abs(LEV_US_STOP_LOSS_PCT) if lev else abs(STOP_LOSS_PCT)
    if px <= 0 or atr <= 0:
        return fallback
    raw = (1.5 * atr / px) * 100.0
    return round(max(3.5 if lev else 2.5, min(8.0 if lev else 6.0, raw)), 2)


def calc_atr_budget(equity: float, cash: float, cand: dict, risk_pct: float, prof: dict) -> tuple[int, float, str]:
    stop_pct = calc_dynamic_stop_pct(cand)
    risk_twd = equity * (risk_pct / 100.0)
    by_risk = round(risk_twd / (stop_pct / 100.0))
    single_cap = round(equity * (prof["maxLevPosPct"] if is_leveraged(cand.get("code", "")) else prof["maxSinglePosPct"]))
    budget = max(0, min(int(cash), by_risk, single_cap))
    binding = "單筆上限" if budget == single_cap else ("ATR風控" if budget == by_risk else "可用現金")
    return budget, stop_pct, binding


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


def normalize_initial_cash(val: int | float | None) -> int:
    try:
        n = int(round(float(val)))
    except Exception:
        return INITIAL_CASH
    if n < MIN_INITIAL_CASH:
        return INITIAL_CASH
    return min(MAX_INITIAL_CASH, n)


def normalize_target_equity(val: int | float | None, init_cash: int) -> int:
    base = normalize_initial_cash(init_cash)
    try:
        n = int(round(float(val))) if val is not None else 0
    except Exception:
        n = 0
    if n <= base:
        return min(MAX_TARGET_EQUITY, base * 2)
    return min(MAX_TARGET_EQUITY, n)


def create_initial_state(
    start_date: str | None = None,
    risk_profile: str = "aggressive",
    initial_cash: int = INITIAL_CASH,
    target_equity: int | None = None,
    source: str = "python_daemon",
) -> dict:
    now_tp = dt.datetime.now(TZ_TP)
    sd = start_date or now_tp.date().isoformat()
    iso = now_tp.isoformat(timespec="seconds")
    init_c = normalize_initial_cash(initial_cash)
    tgt_eq = normalize_target_equity(target_equity, init_c)
    return {
        "version": 4,
        "strategyVersion": STRATEGY_VERSION,
        "riskProfile": risk_profile if risk_profile in RISK_PROFILES else "aggressive",
        "traderName": TRADER_NAME,
        "initialCash": init_c,
        "targetEquity": tgt_eq,
        "challengeDays": CHALLENGE_DAYS,
        "startDate": sd,
        "tradingDaysUsed": [],
        "status": "running",
        "cash": init_c,
        "peakEquity": init_c,
        "positions": {},
        "trades": [],
        "equityCurve": [{"ts": iso, "date": sd, "equity": init_c, "cash": init_c, "marketValue": 0}],
        "cooldowns": {},
        "totalFees": 0,
        "totalTax": 0,
        "wins": 0,
        "losses": 0,
        "realizedPnl": 0,
        "lastFxRate": DEFAULT_FX,
        "lastScanAt": None,
        "lastScanSummary": "待背景掃描（Pro v4：台股＋微台日夜盤期貨＋美股）",
        "universeCount": 0,
        "updatedAt": iso,
        "source": source,
    }


def load_state(
    state_file: Path = STATE_FILE,
    initial_cash: int = INITIAL_CASH,
    target_equity: int | None = None,
    source: str = "python_daemon",
) -> dict:
    if state_file.exists():
        try:
            data = json.loads(state_file.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("cash"), (int, float)):
                data.setdefault("riskProfile", "aggressive")
                data["traderName"] = TRADER_NAME
                data["initialCash"] = normalize_initial_cash(data.get("initialCash", INITIAL_CASH))
                data["targetEquity"] = normalize_target_equity(data.get("targetEquity"), data["initialCash"])
                return data
        except Exception:
            pass
    return create_initial_state(initial_cash=initial_cash, target_equity=target_equity, source=source)


def save_state(pt: dict, state_file: Path = STATE_FILE) -> None:
    state_file.parent.mkdir(parents=True, exist_ok=True)
    state_file.write_text(json.dumps(pt, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")


def calc_futures_open(price: float, contracts: int, direction: str = "LONG") -> dict | None:
    if price <= 0 or contracts < 1:
        return None
    is_short = direction == "SHORT"
    fill_px = round(price - TMF_SLIP_PTS if is_short else price + TMF_SLIP_PTS, 2)
    notional = round(fill_px * TMF_MULT * contracts)
    fee = TMF_FEE * contracts
    tax = max(1, math.floor(notional * TMF_TAX_RATE))
    margin = TMF_INIT_MARGIN * contracts
    return {"fillPrice": fill_px, "contracts": contracts, "direction": "SHORT" if is_short else "LONG", "margin": margin, "fee": fee, "tax": tax, "totalOutlay": margin + fee + tax}


def calc_futures_close(price: float, contracts: int, direction: str = "LONG", slip: int = TMF_SLIP_PTS) -> dict | None:
    if price <= 0 or contracts < 1:
        return None
    is_short = direction == "SHORT"
    fill_px = round(price + slip if is_short else price - slip, 2)
    notional = round(fill_px * TMF_MULT * contracts)
    fee = TMF_FEE * contracts
    tax = max(1, math.floor(notional * TMF_TAX_RATE))
    return {"fillPrice": fill_px, "contracts": contracts, "fee": fee, "tax": tax, "closeCost": fee + tax}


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


def fetch_flash_sentiment() -> tuple[int, int]:
    try:
        j = _get_json(f"{WORKER_URL}/api/flash", timeout=8)
        items = j.get("items") or []
        return sum(1 for it in items[:15] if it.get("sent") == "bull"), sum(1 for it in items[:15] if it.get("sent") == "bear")
    except Exception:
        return 0, 0


def fetch_taifex_tmf_live(is_night: bool) -> dict | None:
    """Fetch official TAIFEX Micro-TAIEX Futures (TMF) live quote for Day (MarketType=0) or Night (MarketType=1)."""
    payload = {
        "MarketType": "1" if is_night else "0",
        "SymbolType": "F",
        "KindID": "1",
        "CID": "TMF",
        "ExpireMonth": "",
        "RowSize": "全部",
        "PageNo": "",
        "SortColumn": "",
        "AscDesc": "A",
    }
    try:
        j = _get_json("https://mis.taifex.com.tw/futures/api/getQuoteList", timeout=8, post_data=payload)
        rows = j.get("RtData", {}).get("QuoteList") or []
        suffix = "-M" if is_night else "-F"
        row = next((r for r in rows if str(r.get("SymbolID", "")).startswith("TMF") and str(r.get("SymbolID", "")).endswith(suffix) and _num(r.get("CLastPrice"))), None)
        if not row:
            row = next((r for r in rows if str(r.get("SymbolID", "")).startswith("TMF") and "-" in str(r.get("SymbolID", "")) and not str(r.get("SymbolID", "")).endswith("-S") and _num(r.get("CLastPrice"))), None)
        if not row:
            return None
        px = _num(row.get("CLastPrice"))
        ref = _num(row.get("CRefPrice"))
        if not px or px <= 0:
            return None
        chg_pct = round(((px - ref) / ref) * 100, 2) if (ref and ref > 0) else 0.0
        return {
            "code": "TMF", "name": "微型臺指期貨", "market": "TW_FUT", "kind": "futures",
            "price": px, "changePct": chg_pct, "high": _num(row.get("CHighPrice")) or px,
            "low": _num(row.get("CLowPrice")) or px, "isNight": is_night,
            "symbolId": row.get("SymbolID"),
        }
    except Exception as e:
        print(f"[warn] 微台指報價抓取異常：{e}")
        return None


DYN_TV_COLS = [
    "name", "description", "close", "change", "open", "high", "low", "volume",
    "ATR", "VWAP", "RSI", "MACD.macd", "MACD.signal", "SMA20", "relative_volume_10d_calc", "Value.Traded",
]


def fetch_tv_dynamic_scan(market: str, limit: int = 35) -> list[dict]:
    """Scan entire US (NASDAQ/NYSE/AMEX) or TW (TWSE/TPEx) market via TradingView free scanner."""
    is_us = market == "america"
    flt = (
        [
            {"left": "exchange", "operation": "in_range", "right": ["NASDAQ", "NYSE", "AMEX"]},
            {"left": "type", "operation": "in_range", "right": ["stock", "fund"]},
            {"left": "close", "operation": "greater", "right": 5},
            {"left": "Value.Traded", "operation": "greater", "right": 100_000_000},
            {"left": "change", "operation": "in_range", "right": [0.8, 18.0]},
        ]
        if is_us
        else [
            {"left": "type", "operation": "in_range", "right": ["stock", "fund"]},
            {"left": "close", "operation": "greater", "right": 10},
            {"left": "Value.Traded", "operation": "greater", "right": 100_000_000},
            {"left": "change", "operation": "in_range", "right": [0.5, 8.5]},
        ]
    )
    payload = {
        "filter": flt,
        "columns": DYN_TV_COLS,
        "sort": {"sortBy": "relative_volume_10d_calc" if is_us else "Value.Traded", "sortOrder": "desc"},
        "range": [0, limit],
    }
    out: list[dict] = []
    try:
        j = _get_json(f"https://scanner.tradingview.com/{market}/scan", timeout=12, post_data=payload)
        for row in j.get("data") or []:
            sym = str(row.get("s") or "")
            d = row.get("d") or []
            if len(d) < 16 or d[2] is None:
                continue
            code = str(d[0] or "").strip().upper()
            if not code:
                continue
            if is_us and not re.match(r"^[A-Z]{1,6}$", code):
                continue
            if not is_us and not re.match(r"^\d{4,6}[A-Z]?$", code):
                continue
            close = float(d[2])
            if close <= 0:
                continue
            desc = str(d[1] or code).strip()
            out.append({
                "code": code,
                "name": desc[:20] if desc else code,
                "tvSymbol": sym,
                "market": "US" if is_us else "TW",
                "kind": ("us_etf" if "ETF" in desc.upper() else "us_stock") if is_us else ("etf" if is_etf_code(code) else "stock"),
                "price": close,
                "changePct": round(float(d[3] or 0.0), 2),
                "open": d[4], "high": d[5], "low": d[6], "volume": d[7] or 0,
                "atr": d[8], "vwap": d[9], "rsi": d[10], "macd": d[11], "macdSig": d[12],
                "sma20": d[13], "rvol": d[14],
                "amt1Yi": round(float(d[15] or 0.0) / 1e8, 2) if not is_us else 0.0,
            })
    except Exception as e:
        print(f"[warn] TradingView 全市場動態掃描({market})異常：{e}")
    return out


def fetch_us_live_candidates(held_positions: dict | None = None, include_dynamic: bool = True) -> tuple[list[dict], dict[str, float], float, dict]:
    tickers = [u[2] for u in US_UNIVERSE] + ["FX_IDC:USDTWD", "TVC:SOX", "TVC:VIX"]
    meta_by_tv = {u[2]: u for u in US_UNIVERSE}
    held_tv_by_sym: dict[str, tuple[str, str, str]] = {}
    for code, pos in (held_positions or {}).items():
        if not is_us_market(code, pos.get("market", ""), pos.get("kind", "")):
            continue
        if any(u[0] == code for u in US_UNIVERSE):
            continue
        tv_s = str(pos.get("tvSymbol") or "").strip()
        cand_syms = [tv_s] if tv_s else [f"NASDAQ:{code}", f"NYSE:{code}", f"AMEX:{code}"]
        for s in cand_syms:
            if s and s not in tickers:
                tickers.append(s)
                held_tv_by_sym[s] = (code, pos.get("name", code), pos.get("kind", "us_stock"))

    payload = {"symbols": {"tickers": tickers}, "columns": PRO_TV_COLS}
    candidates: list[dict] = []
    seen_codes: set[str] = set()
    price_map: dict[str, float] = {}
    fx_rate = DEFAULT_FX
    macro = {"qqqChg": 0.0, "soxChg": 0.0, "vix": 18.0}
    try:
        j = _get_json("https://scanner.tradingview.com/global/scan", timeout=12, post_data=payload)
        for row in j.get("data") or []:
            sym = row.get("s")
            d = row.get("d") or []
            if len(d) < 14 or d[1] is None:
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
            if sym == "TVC:VIX":
                macro["vix"] = close
                continue
            if sym in meta_by_tv:
                code, name, _, kind, _, _ = meta_by_tv[sym]
            elif sym in held_tv_by_sym:
                code, name, kind = held_tv_by_sym[sym]
            else:
                continue
            if code == "QQQ":
                macro["qqqChg"] = chg
            price_map[code] = close
            if code not in seen_codes:
                seen_codes.add(code)
                candidates.append({
                    "code": code, "name": name, "tvSymbol": sym, "market": "US", "kind": kind,
                    "price": close, "changePct": round(chg, 2),
                    "open": d[3], "high": d[4], "low": d[5], "volume": d[6] or 0,
                    "atr": d[7], "vwap": d[8], "rsi": d[9], "macd": d[10], "macdSig": d[11],
                    "sma20": d[12], "rvol": d[13],
                })
    except Exception as e:
        print(f"[warn] 美股報價抓取異常：{e}")

    if include_dynamic:
        for dc in fetch_tv_dynamic_scan("america", limit=35):
            code = dc["code"]
            price_map.setdefault(code, dc["price"])
            if code not in seen_codes:
                seen_codes.add(code)
                candidates.append(dc)
    return candidates, price_map, fx_rate, macro


def fetch_twse_mis_quotes(codes: list[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    uniq = list(dict.fromkeys([c.strip() for c in codes if c.strip() and not is_us_market(c) and not is_futures(c)]))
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
                    "price": z, "prevClose": y, "open": _num(m.get("o")), "high": _num(m.get("h")), "low": _num(m.get("l")),
                    "changePct": round(chg_pct, 2), "volume": _num(m.get("v")) or 0,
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
    seed_codes = [c for c in held_codes if not is_us_market(c) and not is_futures(c)] + [c for c, _, _ in CORE_ETFS] + [x["code"] for x in day_all[:45]]
    live_map = fetch_twse_mis_quotes(seed_codes)

    tv_extra: dict[str, dict] = {}
    try:
        tv_syms = [f"TWSE:{c}" for c in list(live_map.keys())[:45]]
        if tv_syms:
            j = _get_json("https://scanner.tradingview.com/global/scan", timeout=10, post_data={"symbols": {"tickers": tv_syms}, "columns": PRO_TV_COLS})
            for row in j.get("data") or []:
                sym = str(row.get("s") or "")
                d = row.get("d") or []
                if sym.startswith("TWSE:") and len(d) >= 14:
                    tv_extra[sym[5:]] = {"atr": d[7], "vwap": d[8], "rsi": d[9], "rvol": d[13]}
    except Exception:
        pass

    meta_by_code = {x["code"]: x for x in day_all}
    for c, nm, kd in CORE_ETFS:
        meta_by_code.setdefault(c, {"code": c, "name": nm, "kind": kd, "instAmtYi": 0.0})

    candidates: list[dict] = []
    seen_tw: set[str] = set()
    price_map: dict[str, float] = {}
    for code, q in live_map.items():
        m = meta_by_code.get(code, {"name": q["name"], "kind": "etf" if is_etf_code(code) else "stock", "instAmtYi": 0.0})
        ex = tv_extra.get(code, {})
        price_map[code] = q["price"]
        seen_tw.add(code)
        candidates.append({
            "code": code, "name": m.get("name") or q["name"], "tvSymbol": f"TWSE:{code}", "market": "TW",
            "kind": m.get("kind") or ("etf" if is_etf_code(code) else "stock"),
            "price": q["price"], "changePct": q["changePct"], "open": q.get("open"), "high": q.get("high"), "low": q.get("low"),
            "amt1Yi": m.get("instAmtYi", 0.0), "atr": ex.get("atr"), "vwap": ex.get("vwap"), "rsi": ex.get("rsi"), "rvol": ex.get("rvol"),
        })
    # Merge full-market TW (TWSE + TPEx) high-liquidity momentum leaders from TradingView
    for dc in fetch_tv_dynamic_scan("taiwan", limit=35):
        code = dc["code"]
        if code in meta_by_code and meta_by_code[code].get("name"):
            dc["name"] = meta_by_code[code]["name"]
        price_map.setdefault(code, dc["price"])
        if code not in seen_tw:
            seen_tw.add(code)
            candidates.append(dc)
    return candidates, price_map


def score_futures(cand: dict, macro: dict) -> tuple[float, str | None, list[str]]:
    px = float(cand.get("price") or 0)
    if px <= 0:
        return -99.0, None, []
    chg = float(cand.get("changePct") or 0)
    hi = float(cand.get("high") or px)
    lo = float(cand.get("low") or px)
    clv = (px - lo) / (hi - lo) if hi > lo else 0.5
    qqq = float(macro.get("qqqChg", 0.0))
    sox = float(macro.get("soxChg", 0.0))
    flash_net = int(macro.get("flashBull", 0)) - int(macro.get("flashBear", 0))
    is_night = bool(cand.get("isNight"))

    l_sc = s_sc = 0.0
    l_rsn: list[str] = []
    s_rsn: list[str] = []

    if 0.4 <= chg <= 2.8:
        l_sc += 1.6
        l_rsn.append(f"{'夜盤' if is_night else '日盤'}偏多動能+{chg:.2f}%")
    if clv >= 0.65 and chg > 0:
        l_sc += 0.7
        l_rsn.append(f"高檔強勢(CLV {clv*100:.0f}%)")
    if is_night and (qqq >= 0.7 or sox >= 1.2):
        l_sc += 1.1
        l_rsn.append(f"美股順風(QQQ {qqq:+.1f}%)")
    if flash_net >= 2:
        l_sc += 0.5
        l_rsn.append("快訊偏多")

    if -2.8 <= chg <= -0.4:
        s_sc += 1.6
        s_rsn.append(f"{'夜盤' if is_night else '日盤'}偏空動能{chg:.2f}%")
    if clv <= 0.35 and chg < 0:
        s_sc += 0.7
        s_rsn.append(f"低檔弱勢(CLV {clv*100:.0f}%)")
    if is_night and (qqq <= -0.7 or sox <= -1.2):
        s_sc += 1.1
        s_rsn.append(f"美股轉空(QQQ {qqq:.1f}%)")
    if flash_net <= -2:
        s_sc += 0.5
        s_rsn.append("快訊偏空")

    if l_sc >= s_sc and l_sc >= 2.2:
        return round(l_sc, 2), "LONG", l_rsn
    if s_sc > l_sc and s_sc >= 2.2:
        return round(s_sc, 2), "SHORT", s_rsn
    return -99.0, None, ["微台指方向訊號未達門檻"]


def score_candidate(cand: dict, macro: dict) -> tuple[float, list[str], str | None]:
    if is_futures(cand.get("code", ""), cand.get("market", ""), cand.get("kind", "")):
        sc, d, rsn = score_futures(cand, macro)
        return sc, rsn, d

    px = float(cand.get("price") or 0)
    chg = float(cand.get("changePct") or 0)
    us = is_us_market(cand.get("code", ""), cand.get("market", ""), cand.get("kind", ""))
    if (us and px < 2) or (not us and (px < 10 or chg >= 9.4 or chg <= -9.4)):
        return -99.0, ["漲跌停鎖死或低價略過"], None

    score = 0.0
    reasons: list[str] = []
    lev = is_leveraged(cand.get("code", ""))
    vwap = float(cand["vwap"]) if cand.get("vwap") else None
    open_px = float(cand["open"]) if cand.get("open") else None
    high_px = float(cand["high"]) if cand.get("high") else None
    low_px = float(cand["low"]) if cand.get("low") else None
    rvol = float(cand["rvol"]) if cand.get("rvol") else None
    flash_net = int(macro.get("flashBull", 0)) - int(macro.get("flashBear", 0))

    if high_px and low_px and high_px > low_px:
        clv = (px - low_px) / (high_px - low_px)
        if clv < 0.35 and chg > 1.0:
            return -99.0, [f"長上影線出貨(CLV {clv*100:.0f}%)拒追"], None
        if clv >= 0.72:
            score += 0.6
            reasons.append(f"收盤強度佳(CLV {clv*100:.0f}%)")

    if vwap and vwap > 0:
        vwap_dev = ((px / vwap) - 1) * 100
        if vwap_dev > (6.0 if lev else 4.5):
            return -99.0, [f"高於VWAP +{vwap_dev:.1f}%過熱拒追"], None
        if 0 <= vwap_dev <= 2.2:
            score += 0.7
            reasons.append(f"貼近VWAP(+{vwap_dev:.1f}%)")
        elif vwap_dev < -0.5:
            score -= 0.8

    if open_px and open_px > 0:
        from_open = ((px / open_px) - 1) * 100
        if from_open > (8.5 if lev else 6.5):
            return -99.0, [f"自開盤急衝+{from_open:.1f}%防追高"], None

    if rvol and rvol > 0:
        if rvol >= 1.3:
            score += 0.8
            reasons.append(f"量能放大({rvol:.1f}x)")
        elif rvol < 0.55:
            score -= 0.6

    if us:
        qqq_chg = float(macro.get("qqqChg", 0.0))
        sox_chg = float(macro.get("soxChg", 0.0))
        us_bear = qqq_chg <= -1.2 or sox_chg <= -2.0
        above_sma20 = cand.get("sma20") is not None and px > float(cand["sma20"])
        macd_bull = cand.get("macd") is not None and cand.get("macdSig") is not None and float(cand["macd"]) > float(cand["macdSig"])
        rsi = float(cand["rsi"]) if cand.get("rsi") is not None else None

        if cand["code"] in US_INVERSE_CODES:
            if us_bear and chg >= 1.5:
                if chg > 14.0 and not vwap:
                    return -99.0, [f"反向ETF已飆漲+{chg:.1f}%拒追"], None
                score += 2.6
                reasons.append(f"美股轉弱(QQQ {qqq_chg:.1f}%)反向避險+{chg:.1f}%")
                if above_sma20:
                    score += 0.7
                    reasons.append("站上20日線")
                if flash_net <= -2:
                    score += 0.7
                    reasons.append("國際快訊偏空共振")
            else:
                return -99.0, ["美股未明顯轉空"], None
        else:
            if us_bear and chg < 1.5:
                return -99.0, ["美股偏空略過弱勢多單"], None
            if 1.2 <= chg <= 8.5:
                score += 1.6
                reasons.append(f"盤中強勢+{chg:.1f}%")
            elif chg > 8.5:
                score -= 0.8
            elif chg < -2.0:
                score -= 1.5
            if above_sma20:
                score += 0.9
                reasons.append("站上MA20")
            if macd_bull:
                score += 0.8
                reasons.append("MACD偏多")
            if rsi is not None and 52 <= rsi <= 72:
                score += 0.7
                reasons.append(f"RSI {round(rsi)}健康強勢")
            elif rsi is not None and rsi > 78:
                score -= 1.2
            if cand["code"] in US_LEV_CODES and qqq_chg >= 0.8 and chg >= 1.5:
                score += 1.0
                reasons.append("美股多頭啟動槓桿")
            if flash_net >= 2:
                score += 0.5
                reasons.append("快訊偏多")
            elif flash_net <= -3:
                score -= 0.9
        return round(score, 2), reasons, "LONG"

    if 1.2 <= chg <= 6.5:
        score += 1.6
        reasons.append(f"盤中強勢+{chg:.1f}%")
    elif chg > 7.5:
        return -99.0, [f"台股漲幅+{chg:.1f}%過熱拒追"], None
    elif chg < -2.0:
        score -= 1.5
    amt = float(cand.get("amt1Yi") or 0.0)
    if amt >= 3.0:
        score += 1.8
        reasons.append(f"法人大買{amt:.1f}億")
    elif amt >= 1.0:
        score += 1.1
        reasons.append(f"法人買超{amt:.1f}億")
    if cand.get("code") in ("00631L", "00685L") and chg >= 1.0:
        score += 1.1
        reasons.append("正2槓桿動能轉強")
    if flash_net <= -3:
        score -= 0.9
    return round(score, 2), reasons, "LONG"


def compute_portfolio_metrics(pt: dict, price_map: dict[str, float], fx_rate: float) -> dict:
    prof = get_risk_profile(pt)
    mv = 0
    open_risk_twd = 0
    net_eff_twd = 0
    spot_net_eff_twd = 0
    maint_req = 0
    groups: dict[str, str] = {}
    for pos in pt.get("positions", {}).values():
        px = float(price_map.get(pos["code"], pos.get("lastPrice", pos["avgCost"])))
        if is_futures(pos["code"], pos.get("market", ""), pos.get("kind", "")):
            sign = -1 if pos.get("direction") == "SHORT" else 1
            mult = int(pos.get("multiplier") or TMF_MULT)
            raw_pnl = round((px - pos["avgCost"]) * sign * mult * pos["shares"])
            est = calc_futures_close(px, pos["shares"], pos.get("direction", "LONG"), slip=0)
            margin_locked = int(pos.get("marginLocked") or (TMF_INIT_MARGIN * pos["shares"]))
            val = max(0, margin_locked + raw_pnl - (est["closeCost"] if est else 23 * pos["shares"]))
            stop_px = float(pos.get("stopPrice") or (pos["avgCost"] + TMF_DEFAULT_STOP_PTS if sign < 0 else pos["avgCost"] - TMF_DEFAULT_STOP_PTS))
            open_risk_twd += round(max(0.0, (px - stop_px) * sign) * mult * pos["shares"])
            net_eff_twd += round(px * mult * pos["shares"] * sign)
            maint_req += TMF_MAINT_MARGIN * pos["shares"]
            groups[get_corr_group(pos["code"], pos.get("direction", "LONG"))] = pos["code"]
            mv += val
            continue

        us = is_us_market(pos["code"], pos.get("market", ""), pos.get("kind", ""))
        est = calc_sell_fill(px, pos["shares"], pos["code"], pos.get("kind", ""), is_us=us, fx_rate=fx_rate)
        val = est["netProceeds"] if est else round(px * pos["shares"] * (fx_rate if us else 1.0))
        stop_pct = float(pos.get("stopPct") or (abs(LEV_US_STOP_LOSS_PCT) if pos["code"] in US_LEV_CODES else abs(STOP_LOSS_PCT)))
        stop_px = float(pos.get("stopPrice") or round(pos["avgCost"] * (1 - stop_pct / 100.0), 2))
        open_risk_twd += round(max(0.0, (px - stop_px) * pos["shares"]) * (fx_rate if us else 1.0))
        net_eff_twd += val * get_leverage(pos["code"])
        spot_net_eff_twd += val * get_leverage(pos["code"])
        groups[get_corr_group(pos["code"])] = pos["code"]
        mv += val

    eq = round(pt["cash"] + mv)
    peak = max(int(pt.get("peakEquity") or INITIAL_CASH), eq)
    dd_pct = round(((peak - eq) / peak) * 100.0, 2) if peak > 0 else 0.0
    risk_mode = "circuit_breaker" if dd_pct >= prof["ddBreakerPct"] else ("defensive" if dd_pct >= prof["ddDefensivePct"] else "normal")
    return {
        "equity": eq, "mv": round(mv), "peakEquity": peak, "ddPct": dd_pct, "riskMode": risk_mode,
        "heatPct": round((open_risk_twd / eq) * 100.0, 2) if eq > 0 else 0.0,
        "netLev": round(net_eff_twd / eq, 2) if eq > 0 else 0.0,
        "spotNetLev": round(spot_net_eff_twd / eq, 2) if eq > 0 else 0.0,
        "maintReq": maint_req, "groups": groups,
    }


def run_once(rebuild_private: bool = True, state_file: Path = STATE_FILE, source: str = "python_daemon") -> dict:
    now_utc = dt.datetime.now(dt.timezone.utc)
    now_tp = now_utc.astimezone(TZ_TP)
    now_iso = now_tp.isoformat(timespec="seconds")
    tw_today = now_tp.date().isoformat()
    tw_mins = now_tp.hour * 60 + now_tp.minute
    is_today_tr = is_tw_trading_day(now_tp.date())
    is_yest_tr = is_tw_trading_day(now_tp.date() - dt.timedelta(days=1))
    tw_open = is_today_tr and (540 <= tw_mins <= 810)
    fut_day = is_today_tr and (525 <= tw_mins <= 825)
    fut_night = (is_today_tr and tw_mins >= 900) or (is_yest_tr and tw_mins < 300)
    fut_open = fut_day or fut_night
    us_open, us_date, us_mins = get_us_session(now_utc)

    pt = load_state(state_file, source=source)
    prof = get_risk_profile(pt)
    pt["source"] = source
    pt["version"] = 4
    pt["strategyVersion"] = STRATEGY_VERSION
    if pt.get("status") != "running":
        pt["lastScanAt"] = now_iso
        pt["lastScanSummary"] = f"目前狀態為 {pt.get('status')}，略過自動下單"
        save_state(pt, state_file)
        return pt

    if not tw_open and not us_open and not fut_open:
        pt["lastScanAt"] = now_iso
        pt["lastScanSummary"] = "台股、微台指日夜盤與美股均休市中（微台夜盤 15:00 開盤）"
        pt["updatedAt"] = now_iso
        save_state(pt, state_file)
        print(f"[{now_iso}] 休市待機 | 模式 {prof['label']} | 現金 NT$ {round(pt['cash']):,}")
        return pt

    active_date = tw_today if (tw_open or fut_open) else us_date
    if active_date not in pt["tradingDaysUsed"]:
        pt["tradingDaysUsed"].append(active_date)
        pt["tradingDaysUsed"].sort()

    held_codes = list(pt["positions"].keys())
    candidates: list[dict] = []
    price_map: dict[str, float] = {}
    fx_rate = float(pt.get("lastFxRate") or DEFAULT_FX)
    flash_bull, flash_bear = fetch_flash_sentiment()
    macro = {"qqqChg": 0.0, "soxChg": 0.0, "vix": 18.0, "flashBull": flash_bull, "flashBear": flash_bear}

    if fut_open:
        tmf_c = fetch_taifex_tmf_live(is_night=fut_night and not fut_day)
        if tmf_c:
            candidates.append(tmf_c)
            price_map["TMF"] = tmf_c["price"]
    if tw_open:
        tw_c, tw_p = fetch_tw_candidates(held_codes)
        candidates.extend(tw_c)
        price_map.update(tw_p)
    if us_open or fut_night:
        us_c, us_p, live_fx, us_macro = fetch_us_live_candidates(pt.get("positions"), include_dynamic=us_open)
        if us_open:
            candidates.extend(us_c)
        price_map.update(us_p)
        fx_rate = live_fx
        macro.update(us_macro)
    pt["lastFxRate"] = fx_rate

    day_num = len(pt["tradingDaysUsed"])
    tw_final = tw_open and day_num >= pt.get("challengeDays", CHALLENGE_DAYS) and tw_mins >= 800
    fut_final = fut_day and day_num >= pt.get("challengeDays", CHALLENGE_DAYS) and tw_mins >= 815
    us_final = us_open and day_num >= pt.get("challengeDays", CHALLENGE_DAYS) and us_mins >= 945
    tw_pre_close = tw_open and tw_mins >= 795
    us_pre_close = us_open and us_mins >= 930
    actions = 0

    pre_m = compute_portfolio_metrics(pt, price_map, fx_rate)

    # 1. Exits & Option B Pyramiding
    for code in list(pt["positions"].keys()):
        pos = pt["positions"][code]
        fut = is_futures(code, pos.get("market", ""), pos.get("kind", ""))
        us = is_us_market(code, pos.get("market", ""), pos.get("kind", ""))
        if (fut and not fut_open) or (us and not us_open) or (not fut and not us and not tw_open):
            continue
        px = price_map.get(code)
        if not px or px <= 0:
            continue
        pos["lastPrice"] = px

        if fut:
            direction = pos.get("direction", "LONG")
            sign = -1 if direction == "SHORT" else 1
            pos["bestPrice"] = min(pos.get("bestPrice", pos["avgCost"]), px) if sign < 0 else max(pos.get("bestPrice", pos["avgCost"]), px)
            stop_px = float(pos.get("stopPrice") or (pos["avgCost"] + TMF_DEFAULT_STOP_PTS if sign < 0 else pos["avgCost"] - TMF_DEFAULT_STOP_PTS))
            best_pts = (pos["bestPrice"] - pos["avgCost"]) * sign
            cur_pts = (px - pos["avgCost"]) * sign
            if best_pts >= prof.get("futBreakevenPts", 80):
                be_px = pos["avgCost"] - 15 if sign < 0 else pos["avgCost"] + 15
                if (sign > 0 and be_px > stop_px) or (sign < 0 and be_px < stop_px):
                    pos["stopPrice"] = be_px
                    stop_px = be_px
            trail_pull = prof.get("futTrailPullbackPts", 50)
            trail_px = min(pos["avgCost"] - 15, pos["bestPrice"] + trail_pull) if sign < 0 else max(pos["avgCost"] + 15, pos["bestPrice"] - trail_pull)

            tag = reason = None
            if pre_m["equity"] <= TMF_MAINT_MARGIN * pos["shares"]:
                tag, reason = "斷頭強平", f"總權益低於維持保證金({TMF_MAINT_MARGIN * pos['shares']:,})觸發強制平倉"
            elif fut_final:
                tag, reason = "結算", f"第 {day_num} 交易日期貨尾盤結算"
            elif (sign > 0 and px <= stop_px) or (sign < 0 and px >= stop_px):
                is_be = best_pts >= prof.get("futBreakevenPts", 80)
                tag = "保本出場" if is_be else "停損"
                reason = f"微台指觸及{'上移保本線' if is_be else '停損線'} {stop_px:.0f}"
            elif best_pts >= prof.get("futTrailActivatePts", 150) and ((sign > 0 and px <= trail_px) or (sign < 0 and px >= trail_px)):
                tag, reason = "移動停利", f"微台指曾浮盈 +{best_pts:.0f} 點，回測鎖利線 {trail_px:.0f} 出場"
            elif cur_pts >= prof.get("futTpPts", 300):
                tag, reason = "獲利了結", f"微台指獲利達 +{cur_pts:.0f} 點落袋"

            if tag:
                fill = calc_futures_close(px, pos["shares"], direction)
                if fill:
                    margin_rel = int(pos.get("marginLocked") or (TMF_INIT_MARGIN * pos["shares"]))
                    raw_pnl = round((fill["fillPrice"] - pos["avgCost"]) * sign * TMF_MULT * pos["shares"])
                    pnl = raw_pnl - fill["closeCost"] - int(pos.get("entryFee", 0)) - int(pos.get("entryTax", 0))
                    pnl_pct = round((pnl / margin_rel) * 100, 2) if margin_rel > 0 else 0.0
                    cash_ret = max(0, margin_rel + raw_pnl - fill["closeCost"])
                    pt["cash"] = round(pt["cash"] + cash_ret, 2)
                    pt["totalFees"] += fill["fee"]
                    pt["totalTax"] += fill["tax"]
                    pt["realizedPnl"] = round(pt.get("realizedPnl", 0) + pnl, 2)
                    pt["wins" if pnl >= 0 else "losses"] = pt.get("wins" if pnl >= 0 else "losses", 0) + 1
                    del pt["positions"][code]
                    if tag in ("停損", "斷頭強平"):
                        cd_sec = prof.get("cooldownSec", COOLDOWN_SEC)
                        pt.setdefault("cooldowns", {})[code] = int((time.time() + cd_sec) * 1000)
                    pt["trades"].insert(0, {
                        "id": f"PYF{int(time.time())}", "ts": now_iso, "date": active_date, "market": "TW_FUT",
                        "currency": "TWD", "fxRate": 1.0, "side": "SELL", "tag": tag, "code": "TMF", "name": "微型臺指期貨",
                        "shares": pos["shares"], "price": fill["fillPrice"], "gross": margin_rel, "fee": fill["fee"],
                        "tax": fill["tax"], "net": cash_ret, "realizedPnl": pnl, "realizedPnlPct": pnl_pct, "reason": reason,
                    })
                    actions += 1
            continue

        pos["highPrice"] = max(pos.get("highPrice", pos["avgCost"]), px)
        stop_pct = float(pos.get("stopPct") or (abs(LEV_US_STOP_LOSS_PCT) if code in US_LEV_CODES else abs(STOP_LOSS_PCT)))
        stop_px = float(pos.get("stopPrice") or round(pos["avgCost"] * (1 - stop_pct / 100.0), 2))
        r_unit = max(0.01, pos["avgCost"] - stop_px)
        cur_r = (px - pos["avgCost"]) / r_unit
        peak_r = (pos["highPrice"] - pos["avgCost"]) / r_unit
        atr_val = float(pos.get("atr") or 0)
        trail_px = max(pos["avgCost"] * 1.003, (pos["highPrice"] - atr_val) if atr_val > 0 else (pos["highPrice"] * (1 - TRAIL_PULLBACK_PCT / 100.0)))

        tag = reason = None
        sell_sh = pos["shares"]
        if (us and us_final) or (not us and tw_final):
            tag, reason = "結算", f"第 {day_num} 交易日尾盤自動結算清倉"
        elif px <= stop_px:
            tag, reason = "停損", f"觸及 ATR 動態停損線 {stop_px:.2f}（-{stop_pct:.1f}% / -1.0R）"
        elif peak_r >= prof.get("trailActivateR", TRAIL_ACTIVATE_R) and px <= trail_px:
            tag, reason = "移動停利", f"曾達 +{peak_r:.1f}R，回測移動保本線 {trail_px:.2f} 鎖利出場"
        elif not pos.get("halfTpDone") and cur_r >= prof["halfTpR"] and (pos["shares"] >= 0.04 if us else pos["shares"] >= 2):
            sell_sh = round(pos["shares"] / 2, 4) if us else (pos["shares"] // 2)
            tag, reason = "分批停利", f"單筆獲利達 +{cur_r:.1f}R，先停利半數並上移保本"
        elif (us and us_pre_close) or (not us and tw_pre_close):
            mkt_lbl = "美股" if us else "台股"
            if cur_r < 0.8:
                tag, reason = "尾盤換現", f"{mkt_lbl}收盤前動能不足（{cur_r:+.1f}R < +0.8R），主動平倉回收現金給下一時區市場"
            else:
                m_rot = compute_portfolio_metrics(pt, price_map, fx_rate)
                mkt_mv = sum(
                    float(p["shares"]) * float(price_map.get(c2, p.get("lastPrice", p["avgCost"]))) * (fx_rate if us else 1.0)
                    for c2, p in pt["positions"].items()
                    if not is_futures(c2, p.get("market", ""), p.get("kind", "")) and is_us_market(c2, p.get("market", ""), p.get("kind", "")) == us
                )
                if not pos.get("halfTpDone") and m_rot["equity"] > 0 and (mkt_mv / m_rot["equity"]) > 0.50 and (pos["shares"] >= 0.04 if us else pos["shares"] >= 2):
                    sell_sh = round(pos["shares"] / 2, 4) if us else (pos["shares"] // 2)
                    tag, reason = "尾盤減碼留強", f"{mkt_lbl}尾盤浮盈 +{cur_r:.1f}R 留強不滿倉，先減碼半數回收資金並上移保本"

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
                pt["wins" if pnl >= 0 else "losses"] = pt.get("wins" if pnl >= 0 else "losses", 0) + 1
                if sell_sh >= pos["shares"] - 1e-6:
                    del pt["positions"][code]
                else:
                    pos["shares"] = round(pos["shares"] - sell_sh, 4) if us else (pos["shares"] - sell_sh)
                    pos["costTwd"] = max(0, total_cost - cost_basis)
                    pos["halfTpDone"] = True
                    pos["stopPrice"] = max(stop_px, round(pos["avgCost"] * 1.002, 2))
                if tag == "停損":
                    cd_sec = prof.get("cooldownSec", COOLDOWN_SEC)
                    pt.setdefault("cooldowns", {})[code] = int((time.time() + cd_sec) * 1000)
                pt["trades"].insert(0, {
                    "id": f"PY{int(time.time())}_{code}", "ts": now_iso, "date": active_date,
                    "market": "US" if us else "TW", "currency": "USD" if us else "TWD", "fxRate": fx_rate if us else 1.0,
                    "side": "SELL", "tag": tag, "code": code, "name": pos.get("name", code),
                    "shares": sell_sh, "price": fill["fillPrice"], "gross": fill["gross"], "fee": fill["fee"],
                    "tax": fill["tax"], "net": fill["netProceeds"], "realizedPnl": pnl, "realizedPnlPct": pnl_pct, "reason": reason,
                })
                actions += 1
        elif prof["allowPyramid"] and not pos.get("pyramided") and cur_r >= prof["pyramidAtR"] and pt["cash"] >= 3000:
            m_py = compute_portfolio_metrics(pt, price_map, fx_rate)
            add_budget = min(int(pt["cash"]), round(int(pos.get("costTwd") or 10000) * 0.5))
            if m_py["riskMode"] == "normal" and add_budget >= 2500 and (m_py["mv"] / max(1, m_py["equity"])) < 0.88:
                fx = fx_rate if us else 1.0
                unit_twd = px * (1 + SLIPPAGE) * fx * (1 + (US_FEE_RATE if us else FEE_RATE * FEE_DISC))
                add_sh = math.floor(((add_budget - 5) / unit_twd) * 10000) / 10000 if us else int((add_budget - 2) // unit_twd)
                fill = calc_buy_fill(px, add_sh, is_us=us, fx_rate=fx) if add_sh >= (0.01 if us else 1) else None
                if fill and fill["totalCost"] <= pt["cash"]:
                    pt["cash"] = round(pt["cash"] - fill["totalCost"], 2)
                    pt["totalFees"] += fill["fee"]
                    tot_sh = round(pos["shares"] + fill["shares"], 4) if us else (pos["shares"] + fill["shares"])
                    new_avg = round(((pos["avgCost"] * pos["shares"]) + (fill["fillPrice"] * fill["shares"])) / tot_sh, 2)
                    pos["shares"] = tot_sh
                    pos["avgCost"] = new_avg
                    pos["costTwd"] = int(pos.get("costTwd") or 0) + fill["totalCost"]
                    pos["entryFee"] = int(pos.get("entryFee") or 0) + fill["fee"]
                    pos["pyramided"] = True
                    pos["stopPrice"] = max(stop_px, round(new_avg * 1.002, 2))
                    pt["trades"].insert(0, {
                        "id": f"PYP{int(time.time())}_{code}", "ts": now_iso, "date": active_date,
                        "market": "US" if us else "TW", "currency": "USD" if us else "TWD", "fxRate": fx,
                        "side": "BUY", "tag": "盈利加碼", "code": code, "name": pos.get("name", code),
                        "shares": fill["shares"], "price": fill["fillPrice"], "gross": fill["gross"], "fee": fill["fee"],
                        "tax": 0, "net": -fill["totalCost"], "realizedPnl": None, "realizedPnlPct": None,
                        "reason": f"浮盈達 +{cur_r:.1f}R 啟動方案B順勢盈利加碼（停損同步上移至保本）",
                    })
                    actions += 1

    if (tw_final or us_final or fut_final) and not pt["positions"]:
        pt["status"] = "completed"

    # 2. Entries across TW Spot, US Spot/ETF, and TAIFEX TMF Day & Night
    now_ms = int(time.time() * 1000)
    allow_tw = tw_open and tw_mins < 795
    allow_us = us_open and us_mins < 930
    allow_fut = (fut_day and tw_mins < 810) or (fut_night and (tw_mins >= 900 or tw_mins < 280))
    blocked = 0

    if pt["status"] == "running" and (allow_tw or allow_us or allow_fut) and len(pt["positions"]) < MAX_POSITIONS and pt["cash"] >= 3000:
        ranked = []
        for c in candidates:
            fut = is_futures(c["code"], c.get("market", ""), c.get("kind", ""))
            us = is_us_market(c["code"], c.get("market", ""), c.get("kind", ""))
            if (fut and not allow_fut) or (us and not allow_us) or (not fut and not us and not allow_tw):
                continue
            if c["code"] in pt["positions"] or pt.get("cooldowns", {}).get(c["code"], 0) > now_ms:
                continue
            sc, rsn, direction = score_candidate(c, macro)
            if sc >= prof.get("minScore", 2.2):
                ranked.append((sc, rsn, c, us, fut, direction or "LONG"))
        ranked.sort(key=lambda x: x[0], reverse=True)

        for sc, rsn, cand, us, fut, direction in ranked:
            if len(pt["positions"]) >= MAX_POSITIONS or pt["cash"] < 3000:
                break
            m = compute_portfolio_metrics(pt, price_map, fx_rate)
            if m["riskMode"] == "circuit_breaker":
                blocked += 1
                break

            if fut:
                if pt["cash"] < TMF_INIT_MARGIN + 3000 or (m["heatPct"] + (TMF_DEFAULT_STOP_PTS * TMF_MULT / max(1, m["equity"])) * 100) > prof["maxPortfolioHeatPct"]:
                    blocked += 1
                    continue
                fill = calc_futures_open(cand["price"], 1, direction)
                if not fill or fill["totalOutlay"] > pt["cash"]:
                    continue
                stop_px = round(fill["fillPrice"] + TMF_DEFAULT_STOP_PTS if direction == "SHORT" else fill["fillPrice"] - TMF_DEFAULT_STOP_PTS, 2)
                pt["cash"] = round(pt["cash"] - fill["totalOutlay"], 2)
                pt["totalFees"] += fill["fee"]
                pt["totalTax"] += fill["tax"]
                pt["positions"]["TMF"] = {
                    "code": "TMF", "name": "微型臺指期貨", "market": "TW_FUT", "currency": "TWD", "kind": "futures",
                    "direction": direction, "multiplier": TMF_MULT, "shares": 1, "avgCost": fill["fillPrice"],
                    "highPrice": fill["fillPrice"], "bestPrice": fill["fillPrice"], "lastPrice": cand["price"],
                    "marginLocked": fill["margin"], "stopPts": TMF_DEFAULT_STOP_PTS, "stopPrice": stop_px,
                    "entryFee": fill["fee"], "entryTax": fill["tax"], "entryTime": now_iso, "entryDate": active_date,
                    "halfTpDone": False, "pyramided": False,
                }
                sess_lbl = "微台夜盤" if cand.get("isNight") else "微台日盤"
                pt["trades"].insert(0, {
                    "id": f"PYF{int(time.time())}", "ts": now_iso, "date": active_date, "market": "TW_FUT",
                    "currency": "TWD", "fxRate": 1.0, "side": "SHORT" if direction == "SHORT" else "BUY",
                    "tag": "期貨放空" if direction == "SHORT" else "期貨做多", "code": "TMF", "name": "微型臺指期貨",
                    "shares": 1, "price": fill["fillPrice"], "gross": fill["margin"], "fee": fill["fee"],
                    "tax": fill["tax"], "net": -fill["totalOutlay"], "realizedPnl": None, "realizedPnlPct": None,
                    "reason": f"[{sess_lbl}] Pro評分+{sc}｜{'放空' if direction == 'SHORT' else '做多'} 1 口（保證金 {TMF_INIT_MARGIN:,}）｜{'、'.join(rsn[:3])}",
                })
                actions += 1
                continue

            if m["equity"] > 0 and m["mv"] / m["equity"] >= 0.90:
                break
            risk_pct = prof["riskPerTradePct"] * (0.5 if (m["riskMode"] == "defensive" or macro["vix"] >= 28) else 1.0)
            budget, stop_pct, binding = calc_atr_budget(m["equity"], pt["cash"], cand, risk_pct, prof)
            if budget < 2500:
                continue
            grp = get_corr_group(cand["code"])
            if is_leveraged(cand["code"]) and grp in m["groups"]:
                blocked += 1
                continue
            max_lev = min(1.4, prof["maxNetLeverage"] * 0.5) if m["riskMode"] == "defensive" else prof["maxNetLeverage"]
            proj_lev = abs(m.get("spotNetLev", 0.0) + (budget * get_leverage(cand["code"])) / max(1, m["equity"]))
            new_heat = ((budget * (stop_pct / 100.0)) / max(1, m["equity"])) * 100.0
            if proj_lev > max_lev or (m["heatPct"] + new_heat) > prof["maxPortfolioHeatPct"]:
                blocked += 1
                continue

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
            stop_px = round(fill["fillPrice"] * (1 - stop_pct / 100.0), 2)
            pt["cash"] = round(pt["cash"] - fill["totalCost"], 2)
            pt["totalFees"] += fill["fee"]
            pt["positions"][cand["code"]] = {
                "code": cand["code"], "name": cand["name"], "tvSymbol": cand.get("tvSymbol"), "market": "US" if us else "TW",
                "currency": "USD" if us else "TWD", "kind": cand["kind"],
                "shares": fill["shares"], "avgCost": fill["fillPrice"], "highPrice": fill["fillPrice"],
                "lastPrice": cand["price"], "atr": round(float(cand["atr"]), 2) if cand.get("atr") else None,
                "stopPct": stop_pct, "stopPrice": stop_px,
                "entryFxRate": fx, "entryFee": fill["fee"], "costTwd": fill["totalCost"],
                "entryTime": now_iso, "entryDate": active_date, "halfTpDone": False, "pyramided": False,
            }
            m_tag = "[美股]" if us else "[台股]"
            pt["trades"].insert(0, {
                "id": f"PY{int(time.time())}_{cand['code']}", "ts": now_iso, "date": active_date,
                "market": "US" if us else "TW", "currency": "USD" if us else "TWD", "fxRate": fx,
                "side": "BUY", "tag": "買進", "code": cand["code"], "name": cand["name"],
                "shares": fill["shares"], "price": fill["fillPrice"], "gross": fill["gross"], "fee": fill["fee"],
                "tax": 0, "net": -fill["totalCost"], "realizedPnl": None, "realizedPnlPct": None,
                "reason": f"{m_tag} Pro評分+{sc}｜ATR停損-{stop_pct}%（{binding}）｜{'、'.join(rsn[:3])}",
            })
            actions += 1

    pt["trades"] = pt["trades"][:150]
    m_end = compute_portfolio_metrics(pt, price_map, fx_rate)
    pt["peakEquity"] = m_end["peakEquity"]
    pt["equityCurve"].append({"ts": now_iso, "date": active_date, "equity": m_end["equity"], "cash": round(pt["cash"]), "marketValue": m_end["mv"]})
    pt["equityCurve"] = pt["equityCurve"][-200:]
    mkt_lbl = "＋".join([x for x in ("台股盤中" if tw_open else "", "微台日盤" if fut_day else ("微台夜盤" if fut_night else ""), "美股盤中" if us_open else "") if x])
    pt["universeCount"] = len(candidates)
    pt["lastScanAt"] = now_iso
    blk_note = f"（風控攔截 {blocked} 檔）" if blocked else ""
    pt["lastScanSummary"] = f"{mkt_lbl} {prof['label']}掃描 {len(candidates)} 檔，成交 {actions} 筆{blk_note}｜熱度 {m_end['heatPct']}%｜淨槓桿 {m_end['netLev']:+.2f}x"
    pt["updatedAt"] = now_iso
    init_c = normalize_initial_cash(pt.get("initialCash", INITIAL_CASH))
    save_state(pt, state_file)
    print(f"[{now_iso}] {mkt_lbl} 掃描 {len(candidates)} 檔 | 成交 {actions} 筆 | 淨值 NT$ {m_end['equity']:,} ({(m_end['equity']/init_c-1)*100:+.2f}%) | 熱度 {m_end['heatPct']}% | 淨槓桿 {m_end['netLev']:+.2f}x")

    if rebuild_private:
        try:
            sys.path.insert(0, str(ROOT / "scripts"))
            import build as dash_build
            snap = dash_build.load_base_snap()
            dash_build.build_target("private", snap, proxy_url=WORKER_URL)
        except Exception as e:
            print(f"[warn] 私人版重建略過：{e}")
    return pt


def main() -> None:
    p = argparse.ArgumentParser(description="巴肥特 Pro v4 — 台美股＋微台日夜盤期貨自動虛擬交易員")
    p.add_argument("--once", action="store_true", help="立即執行一次掃描")
    p.add_argument("--daemon", action="store_true", help="常駐背景排程模式（台美股＋微台日夜盤自動掃描）")
    p.add_argument("--interval", type=int, default=300, help="掃描間隔秒數（預設 300 秒）")
    p.add_argument("--mode", choices=["aggressive", "conservative"], help="切換風險模式（aggressive=方案B進取 / conservative=穩健）")
    p.add_argument("--reset", action="store_true", help="重置虛擬資金重新挑戰")
    p.add_argument("--initial-cash", type=int, default=None, help="初始本金（台幣，預設 50000）")
    p.add_argument("--target-equity", type=int, default=None, help="目標金額（台幣，預設初始本金 2 倍）")
    p.add_argument("--state-file", type=Path, default=STATE_FILE, help="狀態 JSON 路徑")
    p.add_argument("--source", default="python_daemon", help="狀態來源標記（python_daemon / github_actions）")
    p.add_argument("--no-rebuild", action="store_true", help="不自動重建私人版 HTML")
    args = p.parse_args()

    st_file = args.state_file if args.state_file.is_absolute() else (ROOT / args.state_file)

    if args.reset:
        init_c = normalize_initial_cash(args.initial_cash if args.initial_cash is not None else INITIAL_CASH)
        tgt_eq = normalize_target_equity(args.target_equity, init_c)
        pt = create_initial_state(risk_profile=args.mode or "aggressive", initial_cash=init_c, target_equity=tgt_eq, source=args.source)
        save_state(pt, st_file)
        print(f"已重置「{TRADER_NAME}」為本金 NT$ {init_c:,} → 目標 NT$ {tgt_eq:,}（模式：{get_risk_profile(pt)['label']}）")
        return

    if args.mode:
        pt = load_state(st_file, source=args.source)
        pt["riskProfile"] = args.mode
        save_state(pt, st_file)
        print(f"已切換風險模式為：{get_risk_profile(pt)['label']}")

    if args.daemon:
        print(f"=== {TRADER_NAME} Pro v4 背景自動交易啟動（每 {args.interval} 秒掃描；台股 09:00–13:30 / 微台日盤 08:45–13:45 / 微台夜盤 15:00–05:00 / 美股 22:30–05:00）===")
        while True:
            try:
                run_once(rebuild_private=not args.no_rebuild, state_file=st_file, source=args.source)
            except Exception as e:
                print(f"[error] 掃描異常：{e}")
            time.sleep(max(30, args.interval))
    else:
        run_once(rebuild_private=not args.no_rebuild, state_file=st_file, source=args.source)


if __name__ == "__main__":
    main()
