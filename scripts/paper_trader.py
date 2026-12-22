"""Local background virtual stock trader ('平行宇宙的我') for Taiwan stocks & ETFs.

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
SLIPPAGE = 0.001
STOP_LOSS_PCT = -3.5
TRAIL_ACTIVATE_PCT = 5.0
TRAIL_PULLBACK_PCT = 2.5
HALF_TP_PCT = 8.5
MAX_POSITIONS = 3
COOLDOWN_SEC = 1800

CORE_ETFS = [
    ("0050", "元大台灣50", "etf"),
    ("0052", "富邦科技", "etf"),
    ("00631L", "元大台灣50正2", "etf"),
    ("00685L", "群益臺灣加權正2", "etf"),
    ("00632R", "元大台灣50反1", "etf"),
    ("00981A", "主動統一台股增長", "etf"),
    ("00403A", "主動統一升級50", "etf"),
]


def is_etf_code(code: str, kind: str = "") -> bool:
    if kind == "etf":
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


def _get_json(url: str, timeout: int = 12, referer: str | None = None) -> dict | list:
    headers = {"User-Agent": UA}
    if referer:
        headers["Referer"] = referer
    req = urllib.request.Request(url, headers=headers)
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


def create_initial_state(start_date: str | None = None) -> dict:
    now_tp = dt.datetime.now(TZ_TP)
    sd = start_date or now_tp.date().isoformat()
    iso = now_tp.isoformat(timespec="seconds")
    return {
        "version": 1,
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
        "lastScanAt": None,
        "lastScanSummary": "待背景掃描",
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


def calc_buy_fill(price: float, shares: int) -> dict | None:
    if price <= 0 or shares < 1:
        return None
    fill_px = round(price * (1 + SLIPPAGE), 2)
    gross = round(fill_px * shares)
    fee = max(1, math.floor(gross * FEE_RATE * FEE_DISC))
    return {"fillPrice": fill_px, "shares": shares, "gross": gross, "fee": fee, "totalCost": gross + fee}


def calc_sell_fill(price: float, shares: int, code: str, kind: str = "") -> dict | None:
    if price <= 0 or shares < 1:
        return None
    tax_rate = 0.001 if is_etf_code(code, kind) else 0.003
    fill_px = round(price * (1 - SLIPPAGE), 2)
    gross = round(fill_px * shares)
    fee = max(1, math.floor(gross * FEE_RATE * FEE_DISC))
    tax = math.floor(gross * tax_rate)
    return {"fillPrice": fill_px, "shares": shares, "gross": gross, "fee": fee, "tax": tax, "netProceeds": max(0, gross - fee - tax)}


def fetch_twse_mis_quotes(codes: list[str]) -> dict[str, dict]:
    """Fetch live intraday prices from official TWSE MIS in batches of 35."""
    out: dict[str, dict] = {}
    uniq = list(dict.fromkeys([c.strip() for c in codes if c.strip()]))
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
                # Fallback to best bid/ask mid if z is '-' right after open
                if z is None:
                    b0 = _num(str(m.get("b") or "").split("_")[0])
                    a0 = _num(str(m.get("a") or "").split("_")[0])
                    z = b0 or a0 or y
                if not code or not z or z <= 0:
                    continue
                chg_pct = ((z / y) - 1) * 100 if (y and y > 0) else 0.0
                out[code] = {
                    "code": code,
                    "name": str(m.get("n") or code).strip(),
                    "price": z,
                    "prevClose": y,
                    "changePct": round(chg_pct, 2),
                    "volume": _num(m.get("v")) or 0,
                }
        except Exception:
            continue
    return out


def fetch_broad_market_candidates(held_codes: list[str]) -> tuple[list[dict], dict[str, float]]:
    """Build a broad Taiwan stock + ETF candidate list (any liquid ticker, not limited to 18 watchlist)."""
    inst_map: dict[str, float] = {}
    try:
        t86 = _get_json("https://www.twse.com.tw/rwd/zh/fund/T86?selectType=ALLBUT0999&response=json", timeout=12)
        if t86.get("stat") == "OK":
            for r in t86.get("data") or []:
                code = str(r[0] or "").strip()
                if not re.match(r"^\d{4,6}[A-Z]?$", code) or len(r) < 12:
                    continue
                net_sh = (_num(r[4]) or 0) + (_num(r[7]) or 0) + (_num(r[10]) or 0) + (_num(r[11]) or 0)
                inst_map[code] = net_sh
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
                if not close or close < 10 or vol < 500_000:  # >= 500 lots liquid filter
                    continue
                prev = close - chg
                chg_pct = (chg / prev * 100) if prev > 0 else 0.0
                inst_amt_yi = (inst_map.get(code, 0) * close) / 1e8
                day_all.append({
                    "code": code,
                    "name": str(r.get("Name") or code).strip(),
                    "kind": "etf" if is_etf_code(code) else "stock",
                    "close": close,
                    "chgPct": chg_pct,
                    "instAmtYi": round(inst_amt_yi, 2),
                })
    except Exception:
        pass

    # Select top 45 liquid institutional/momentum tickers + core ETFs + currently held positions
    day_all.sort(key=lambda x: (x["instAmtYi"] * 1.5 + max(-3.0, min(6.0, x["chgPct"]))), reverse=True)
    seed_codes = list(held_codes) + [c for c, _, _ in CORE_ETFS] + [x["code"] for x in day_all[:45]]
    live_map = fetch_twse_mis_quotes(seed_codes)

    meta_by_code = {x["code"]: x for x in day_all}
    for c, nm, kd in CORE_ETFS:
        meta_by_code.setdefault(c, {"code": c, "name": nm, "kind": kd, "instAmtYi": 0.0})

    candidates: list[dict] = []
    price_map: dict[str, float] = {}
    for code, q in live_map.items():
        m = meta_by_code.get(code, {"name": q["name"], "kind": "etf" if is_etf_code(code) else "stock", "instAmtYi": 0.0})
        px = q["price"]
        price_map[code] = px
        candidates.append({
            "code": code,
            "name": m.get("name") or q["name"],
            "kind": m.get("kind") or ("etf" if is_etf_code(code) else "stock"),
            "price": px,
            "changePct": q["changePct"],
            "amt1Yi": m.get("instAmtYi", 0.0),
            "volume": q.get("volume", 0),
        })
    return candidates, price_map


def score_candidate(cand: dict) -> tuple[float, list[str]]:
    px = cand.get("price", 0)
    chg = cand.get("changePct", 0)
    if px < 10 or chg >= 9.4 or chg <= -9.4:
        return -99.0, ["漲跌停鎖死或低價略過"]
    score = 0.0
    reasons: list[str] = []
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


def compute_equity(pt: dict, price_map: dict[str, float]) -> tuple[int, int]:
    mv = 0
    for pos in pt.get("positions", {}).values():
        px = price_map.get(pos["code"], pos.get("lastPrice", pos["avgCost"]))
        est = calc_sell_fill(px, pos["shares"], pos["code"], pos.get("kind", ""))
        mv += est["netProceeds"] if est else round(px * pos["shares"])
    return round(pt["cash"] + mv), round(mv)


def run_once(rebuild_private: bool = True) -> dict:
    now_tp = dt.datetime.now(TZ_TP)
    now_iso = now_tp.isoformat(timespec="seconds")
    today = now_tp.date().isoformat()
    mins = now_tp.hour * 60 + now_tp.minute
    tw_open = is_tw_trading_day(now_tp.date()) and (540 <= mins <= 810)

    pt = load_state()
    pt["source"] = "python_daemon"
    if pt.get("status") != "running":
        pt["lastScanAt"] = now_iso
        pt["lastScanSummary"] = f"目前狀態為 {pt.get('status')}，略過自動下單"
        save_state(pt)
        return pt

    if not tw_open:
        pt["lastScanAt"] = now_iso
        pt["lastScanSummary"] = "台股休市中（背景待機，09:00–13:30 自動掃描全市場）"
        pt["updatedAt"] = now_iso
        save_state(pt)
        print(f"[{now_iso}] 休市待機 | 總淨值估計 NT$ {round(pt['cash']):,}")
        return pt

    if today not in pt["tradingDaysUsed"]:
        pt["tradingDaysUsed"].append(today)
        pt["tradingDaysUsed"].sort()

    held_codes = list(pt["positions"].keys())
    candidates, price_map = fetch_broad_market_candidates(held_codes)
    day_num = len(pt["tradingDaysUsed"])
    final_close = day_num >= pt.get("challengeDays", CHALLENGE_DAYS) and mins >= 800
    actions = 0

    # 1. Exits
    for code in list(pt["positions"].keys()):
        pos = pt["positions"][code]
        px = price_map.get(code)
        if not px or px <= 0:
            continue
        pos["lastPrice"] = px
        pos["highPrice"] = max(pos.get("highPrice", pos["avgCost"]), px)
        gross_ret = (px / pos["avgCost"] - 1) * 100
        peak_ret = (pos["highPrice"] / pos["avgCost"] - 1) * 100
        pullback = (px / pos["highPrice"] - 1) * 100

        tag = reason = None
        sell_sh = pos["shares"]
        if final_close:
            tag, reason = "結算", f"第 {day_num} 交易日尾盤 13:20 自動結算清倉"
        elif gross_ret <= STOP_LOSS_PCT:
            tag, reason = "停損", f"觸及 {STOP_LOSS_PCT}% 硬停損紀律（現價 {px} vs 均價 {pos['avgCost']}）"
        elif peak_ret >= TRAIL_ACTIVATE_PCT and pullback <= -TRAIL_PULLBACK_PCT:
            tag, reason = "移動停利", f"曾衝高 +{peak_ret:.1f}%，回吐 {abs(pullback):.1f}% 觸發移動停利"
        elif not pos.get("halfTpDone") and gross_ret >= HALF_TP_PCT and pos["shares"] >= 2:
            tag, reason, sell_sh = "分批停利", f"單筆獲利 +{gross_ret:.1f}%，先停利半數鎖利", pos["shares"] // 2

        if tag:
            fill = calc_sell_fill(px, sell_sh, code, pos.get("kind", ""))
            if fill:
                ratio = sell_sh / pos["shares"]
                alloc_fee = round(pos.get("entryFee", 0) * ratio)
                cost_basis = round(pos["avgCost"] * sell_sh) + alloc_fee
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
                if sell_sh >= pos["shares"]:
                    del pt["positions"][code]
                else:
                    pos["shares"] -= sell_sh
                    pos["entryFee"] = max(0, pos.get("entryFee", 0) - alloc_fee)
                    pos["halfTpDone"] = True
                if tag == "停損":
                    pt.setdefault("cooldowns", {})[code] = int((time.time() + COOLDOWN_SEC) * 1000)
                pt["trades"].insert(0, {
                    "id": f"PY{int(time.time())}_{code}",
                    "ts": now_iso, "date": today, "side": "SELL", "tag": tag,
                    "code": code, "name": pos.get("name", code), "shares": sell_sh,
                    "price": fill["fillPrice"], "gross": fill["gross"], "fee": fill["fee"],
                    "tax": fill["tax"], "net": fill["netProceeds"],
                    "realizedPnl": pnl, "realizedPnlPct": pnl_pct, "reason": reason,
                })
                actions += 1

    if final_close:
        pt["status"] = "completed"

    # 2. Entries (before 13:15)
    now_ms = int(time.time() * 1000)
    if pt["status"] == "running" and mins < 795 and len(pt["positions"]) < MAX_POSITIONS and pt["cash"] >= 3000:
        ranked = []
        for c in candidates:
            if c["code"] in pt["positions"] or pt.get("cooldowns", {}).get(c["code"], 0) > now_ms:
                continue
            sc, rsn = score_candidate(c)
            if sc >= 2.2:
                ranked.append((sc, rsn, c))
        ranked.sort(key=lambda x: x[0], reverse=True)
        for sc, rsn, cand in ranked[: MAX_POSITIONS - len(pt["positions"])]:
            if pt["cash"] < 3000:
                break
            eq, mv = compute_equity(pt, price_map)
            if eq > 0 and mv / eq >= 0.88:
                break
            budget = min(pt["cash"], round(eq * 0.45))
            shares = int((budget - 2) // (cand["price"] * (1 + SLIPPAGE) * (1 + FEE_RATE * FEE_DISC)))
            if shares < 1:
                continue
            fill = calc_buy_fill(cand["price"], shares)
            while fill and fill["totalCost"] > pt["cash"] and shares > 1:
                shares -= 1
                fill = calc_buy_fill(cand["price"], shares)
            if not fill or fill["totalCost"] > pt["cash"]:
                continue
            pt["cash"] = round(pt["cash"] - fill["totalCost"], 2)
            pt["totalFees"] += fill["fee"]
            pt["positions"][cand["code"]] = {
                "code": cand["code"], "name": cand["name"], "kind": cand["kind"],
                "shares": shares, "avgCost": fill["fillPrice"], "highPrice": fill["fillPrice"],
                "lastPrice": cand["price"], "entryFee": fill["fee"],
                "entryTime": now_iso, "entryDate": today, "halfTpDone": False,
            }
            pt["trades"].insert(0, {
                "id": f"PY{int(time.time())}_{cand['code']}",
                "ts": now_iso, "date": today, "side": "BUY", "tag": "買進",
                "code": cand["code"], "name": cand["name"], "shares": shares,
                "price": fill["fillPrice"], "gross": fill["gross"], "fee": fill["fee"],
                "tax": 0, "net": -fill["totalCost"], "realizedPnl": None, "realizedPnlPct": None,
                "reason": f"全市場掃描評分 +{sc}（{'、'.join(rsn[:3])}）",
            })
            actions += 1

    pt["trades"] = pt["trades"][:150]
    eq, mv = compute_equity(pt, price_map)
    pt["equityCurve"].append({"ts": now_iso, "date": today, "equity": eq, "cash": round(pt["cash"]), "marketValue": mv})
    pt["equityCurve"] = pt["equityCurve"][-200:]
    pt["universeCount"] = len(candidates)
    pt["lastScanAt"] = now_iso
    pt["lastScanSummary"] = f"背景掃描 {len(candidates)} 檔，執行 {actions} 筆交易"
    pt["updatedAt"] = now_iso
    save_state(pt)
    print(f"[{now_iso}] 掃描 {len(candidates)} 檔 | 成交 {actions} 筆 | 總淨值 NT$ {eq:,} ({(eq/INITIAL_CASH-1)*100:+.2f}%)")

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
    p = argparse.ArgumentParser(description="平行宇宙的我 — 私人版背景全市場自動模擬交易員")
    p.add_argument("--once", action="store_true", help="立即執行一次掃描")
    p.add_argument("--daemon", action="store_true", help="常駐背景排程模式（盤中自動掃描）")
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
        print(f"=== {TRADER_NAME} 背景自動交易啟動（每 {args.interval} 秒掃描，僅於台股 09:00–13:30 下單）===")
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
