"""Build standalone Private and Public Taiwan Stock Dashboard HTML files."""
from __future__ import annotations

import argparse, datetime as dt, json, re
from pathlib import Path
from snapshot_fetcher import (
    DEFAULT_NIGHT_MAP, TZ_TP, fetch_bfi82u, fetch_cnn_fg, fetch_directory,
    fetch_etf_details, fetch_etf_nav, fetch_flash_snapshot,
    fetch_index_fx_daily_bars, fetch_intraday_5m, fetch_night_prev,
    fetch_taifex_foreign_oi, fetch_taifex_tx_day, fetch_tv_batch,
    fetch_tw_trading_calendar, fetch_twse_close_all, fetch_twse_exdiv, fetch_twse_margin,
    fetch_twse_market_stats, fetch_twse_qfiis, fetch_twse_t86,
    fetch_watch_news, near_contract, rebuild_sector_exact_20d,
)

ROOT = Path(__file__).resolve().parent.parent
BASE_SNAP_FILE = ROOT / "data" / "base_snap.json"
CALENDAR_CACHE_FILE = ROOT / "data" / "tw_calendar.json"
HANDOFF_HTML = Path(r"G:\ai\stock-dashboard-handoff\公開版-index.html")
PRIVATE_UNIQUE = ["43755", "43,755", "移動保本線 11.15", "權值市值型 ETF"]
PRIVATE_NUMBERS = ["43755", "43,755", "8.67", "91.25", "10.94", "11.15"]


def load_base_snap() -> dict:
    if BASE_SNAP_FILE.exists():
        snap = json.loads(BASE_SNAP_FILE.read_text(encoding="utf-8"))
        snap["nightMap"] = DEFAULT_NIGHT_MAP
        if not snap.get("calendar") and CALENDAR_CACHE_FILE.exists():
            try:
                snap["calendar"] = json.loads(CALENDAR_CACHE_FILE.read_text(encoding="utf-8"))
            except Exception:
                pass
        return snap
    txt = HANDOFF_HTML.read_text(encoding="utf-8")
    m = re.search(r"const SNAP = (\{.*?\});\nconst DEFAULT_WATCH", txt, re.S)
    if not m:
        raise RuntimeError("Cannot locate SNAP JSON in handoff HTML")
    snap = json.loads(m.group(1))
    snap["nightMap"] = DEFAULT_NIGHT_MAP
    return snap


def refresh_snap(snap: dict) -> dict:
    snap["builtAt"] = dt.datetime.now(TZ_TP).isoformat()
    cal = fetch_tw_trading_calendar(cache_file=CALENDAR_CACHE_FILE)
    snap["calendar"] = cal
    nc = near_contract(cal=cal)
    try:
        dir_rows = fetch_directory()
        if dir_rows:
            snap["directory"] = dir_rows
    except Exception:
        pass
    try:
        all_navs = fetch_etf_nav(None)
        if all_navs:
            snap["allEtfNav"] = {k: {"nav": v["nav"], "date": v["date"], "time": v["time"], "premiumFile": v["premiumFile"]} for k, v in all_navs.items()}
            for code, nav in all_navs.items():
                if code in snap.get("cards", {}):
                    snap["cards"][code]["etfNav"] = nav
    except Exception:
        pass
    try:
        all_inst = fetch_twse_t86()
        if all_inst:
            snap["allInst"] = all_inst
            d_inst = all_inst["date"]
            for code, vals in all_inst["map"].items():
                card = snap.get("cards", {}).get(code)
                if card is not None:
                    inst_arr = card.setdefault("inst", [])
                    row = [d_inst, vals[0], vals[1], vals[2]]
                    if not inst_arr or inst_arr[-1][0] < d_inst:
                        inst_arr.append(row)
                    elif inst_arr[-1][0] == d_inst:
                        inst_arr[-1] = row
                    if len(inst_arr) > 15:
                        del inst_arr[:-15]
    except Exception:
        pass
    try:
        inst_d = fetch_bfi82u()
        if inst_d:
            snap["instDetail"] = inst_d
            totals = snap.setdefault("instTotal", [])
            if not totals or totals[-1][0] < inst_d["date"]:
                totals.append([inst_d["date"], inst_d["totalYi"]])
            elif totals[-1][0] == inst_d["date"]:
                totals[-1][1] = inst_d["totalYi"]
    except Exception:
        pass
    try:
        ms = fetch_twse_market_stats()
        if ms:
            snap["marketStats"] = ms
    except Exception:
        pass
    try:
        oi_live = fetch_taifex_foreign_oi()
        if oi_live:
            foi = snap.setdefault("foreignOi", [])
            if not foi or foi[-1]["date"] < oi_live["date"]:
                foi.append(oi_live)
            elif foi[-1]["date"] == oi_live["date"]:
                foi[-1] = oi_live
    except Exception:
        pass
    try:
        sec, chp, day_bars, day_inst, recon_info = rebuild_sector_exact_20d(
            snap.get("sector"), snap.get("chip"), ROOT / "data" / "sector_cache"
        )
        if sec:
            inst_d = snap.get("instDetail")
            if inst_d and inst_d.get("date") == sec.get("latestDate"):
                recon_info["twseOfficialYi"] = {"foreign": inst_d["foreignYi"], "trust": inst_d["trustYi"]}
                sec["reconciliation"] = recon_info
            else:
                sec["reconciliation"] = {}
            snap["sector"] = sec
        if chp:
            snap["chip"] = chp
        for ds, lots_mp in sorted(day_inst.items()):
            snap["allInst"] = {"date": ds, "map": lots_mp}
            for code, vals in lots_mp.items():
                card = snap.get("cards", {}).get(code)
                if card is not None:
                    inst_arr = card.setdefault("inst", [])
                    row = [ds, vals[0], vals[1], vals[2]]
                    if not inst_arr or inst_arr[-1][0] < ds:
                        inst_arr.append(row)
                    elif inst_arr[-1][0] == ds:
                        inst_arr[-1] = row
                    if len(inst_arr) > 20:
                        del inst_arr[:-20]
        for ds, ohlcv_mp in sorted(day_bars.items()):
            for code, bar in ohlcv_mp.items():
                card = snap.get("cards", {}).get(code)
                if card is not None and code[0].isdigit():
                    bars = card.setdefault("bars", [])
                    row = [ds, bar[0], bar[1], bar[2], bar[3], bar[4]]
                    if not bars or bars[-1][0] < ds:
                        bars.append(row)
                    elif bars[-1][0] == ds:
                        bars[-1] = row
        # Also append latest TWSE trading day bar if newer than sector (e.g. post-15:00 before T86 updates)
        latest_cls = fetch_twse_close_all()
        if latest_cls and latest_cls.get("ohlcv"):
            ds2 = latest_cls["date"]
            for code, bar in latest_cls["ohlcv"].items():
                card = snap.get("cards", {}).get(code)
                if card is not None and code[0].isdigit():
                    bars = card.setdefault("bars", [])
                    row = [ds2, bar[0], bar[1], bar[2], bar[3], bar[4]]
                    if not bars or bars[-1][0] < ds2:
                        bars.append(row)
                    elif bars[-1][0] == ds2:
                        bars[-1] = row
    except Exception:
        pass
    try:
        idx_fx = fetch_index_fx_daily_bars()
        for code, new_rows in idx_fx.items():
            card = snap.get("cards", {}).get(code)
            if card is None:
                continue
            by_d = {b[0]: b for b in (card.get("bars") or []) if b and b[0]}
            for row in new_rows:
                old_row = by_d.get(row[0])
                if len(row) >= 6 and row[5] is None and old_row and len(old_row) >= 6:
                    row = [*row[:5], old_row[5]]
                by_d[row[0]] = row
            card["bars"] = [by_d[d] for d in sorted(by_d)][-145:]
    except Exception:
        pass
    try:
        bars_5m = fetch_intraday_5m(list(snap.get("cards", {}).keys()))
        if bars_5m:
            snap["intraday5m"] = bars_5m
    except Exception:
        pass
    try:
        tv_map = {"TAIEX": "TWSE:IX0001", "TPEX": "TPEX:IX0043", "USDTWD": "FX_IDC:USDTWD"}
        for code, c in snap.get("cards", {}).items():
            if code not in tv_map and code != "TX":
                tv_map[code] = ("TPEX:" if code == "5274" else "TWSE:") + code
        risk_syms = {"sox": "TVC:SOX", "ixic": "NASDAQ:IXIC", "vix": "TVC:VIX", "dxy": "TVC:DXY", "wti": "TVC:USOIL",
                     "nq": "CME_MINI:NQ1!", "tsm": "NYSE:TSM", "y2": "TVC:US02Y", "y10": "TVC:US10Y", "y30": "TVC:US30Y"}
        fut_syms = {"TX": f"TAIFEX:TXF{nc['tvMonth']}{nc['y']}"}
        for code, info in DEFAULT_NIGHT_MAP.items():
            fut_syms[code] = f"TAIFEX:{info['fut']}{nc['tvMonth']}{nc['y']}"
        quotes = fetch_tv_batch(list(tv_map.values()) + list(risk_syms.values()) + list(fut_syms.values()))
        for code, sym in tv_map.items():
            if sym in quotes and code in snap["cards"]:
                snap["cards"][code]["quote"] = quotes[sym]
        for code, sym in fut_syms.items():
            if sym in quotes and code in snap["cards"]:
                snap["cards"][code]["futQuote"] = {**quotes[sym], "symbol": sym.split(":")[1], "contract": nc["ym"], "expiry": nc["expiry"]}
        for k, sym in risk_syms.items():
            if sym in quotes:
                snap.setdefault("risk", {})[k] = quotes[sym]
    except Exception:
        pass
    try:
        tx_day = fetch_taifex_tx_day(nc)
        if tx_day and "TX" in snap.get("cards", {}):
            tx_card = snap["cards"]["TX"]
            tx_card["quote"] = tx_day
            bars = tx_card.setdefault("bars", [])
            day_bar = [tx_day["date"], tx_day["open"], tx_day["high"], tx_day["low"], tx_day["close"], tx_day["volume"]]
            if bars and bars[-1][0] == tx_day["date"]:
                bars[-1] = day_bar
            elif not bars or bars[-1][0] < tx_day["date"]:
                bars.append(day_bar)
    except Exception:
        pass
    try:
        m_live = fetch_twse_margin()
        if m_live:
            snap["margin"] = m_live
    except Exception:
        pass
    try:
        cnn = fetch_cnn_fg()
        if cnn:
            snap["cnn"] = cnn
    except Exception:
        pass
    try:
        flash = fetch_flash_snapshot()
        if flash and (flash.get("jin") or flash.get("fj")):
            snap["flash"] = flash
    except Exception:
        pass
    try:
        etf_codes = list((snap.get("etf") or {}).keys())
        etf_live = fetch_etf_details(etf_codes)
        tp_today = dt.datetime.now(TZ_TP).date().isoformat()
        for code, new_d in etf_live.items():
            old_d = (snap.get("etf") or {}).get(code) or {}
            merged_d = {**old_d}
            for k, v in new_d.items():
                if v is not None and v != [] or k in ("nextExDate",):
                    merged_d[k] = v
            if merged_d.get("nextExDate") and merged_d["nextExDate"] < tp_today:
                merged_d["nextExDate"] = None
            snap.setdefault("etf", {})[code] = merged_d
    except Exception:
        pass
    try:
        qfiis = fetch_twse_qfiis()
        if qfiis and qfiis.get("map"):
            qmp = qfiis["map"]
            for code, ch in (snap.get("chip") or {}).items():
                if code in qmp:
                    ch["foreignHoldPct"] = qmp[code]
            sec_obj = snap.get("sector") or {}
            for grp_k in ("official", "thematic"):
                for sec in sec_obj.get(grp_k) or []:
                    for con in sec.get("constituents") or []:
                        if con.get("code") in qmp:
                            con["foreignHoldPct"] = qmp[con["code"]]
    except Exception:
        pass
    try:
        tp_today = dt.datetime.now(TZ_TP).date().isoformat()
        ex_map = fetch_twse_exdiv()
        for code, c in (snap.get("cards") or {}).items():
            if c.get("exDiv") and str(c["exDiv"].get("date", "")) < tp_today:
                c["exDiv"] = None
            if code in ex_map:
                c["exDiv"] = ex_map[code]
    except Exception:
        pass
    try:
        news_codes = [k for k, c in (snap.get("cards") or {}).items() if k[0].isdigit()]
        news_mp = fetch_watch_news(news_codes)
        for code, c in (snap.get("cards") or {}).items():
            if code in news_mp:
                c["news"] = news_mp[code]
            elif code[0].isdigit():
                c["news"] = []
    except Exception:
        pass
    try:
        np_live = fetch_night_prev(nc)
        if np_live:
            snap["nightPrev"] = np_live
    except Exception:
        pass
    return snap


def assert_public_privacy(html: str) -> None:
    for marker in PRIVATE_UNIQUE:
        if marker in html:
            raise AssertionError(f"Privacy leak in public build: found {marker!r}")
    snap_m = re.search(r"<script>window\.__DASHBOARD_SNAP__\s*=\s*(\{.*?\});</script>", html, flags=re.S)
    if not snap_m:
        raise AssertionError("Missing __DASHBOARD_SNAP__ in public build")
    snap_obj = json.loads(snap_m.group(1))
    if "portfolio" in snap_obj or "defaultPortfolio" in snap_obj:
        raise AssertionError("Privacy leak: portfolio key found in __DASHBOARD_SNAP__")
    non_snap = re.sub(r"<script>window\.__DASHBOARD_SNAP__\s*=.*?;</script>", "", html, flags=re.S)
    for marker in PRIVATE_NUMBERS:
        if marker in non_snap:
            raise AssertionError(f"Privacy leak outside SNAP in public build: found {marker!r}")
    cfg_m = re.search(r"<script>window\.__DASHBOARD_CONFIG__\s*=\s*(\{.*?\});</script>", html)
    if not cfg_m:
        raise AssertionError("Missing __DASHBOARD_CONFIG__ in public build")
    cfg = json.loads(cfg_m.group(1))
    if cfg.get("mode") != "public" or cfg.get("defaultPortfolio") is not None:
        raise AssertionError("Public config must have mode=public and defaultPortfolio=null")


def build_target(target: str, snap: dict, proxy_url: str = "", out_path: Path | None = None, portfolio_override: dict | None = None) -> Path:
    tpl = (ROOT / "frontend" / "template.html").read_text(encoding="utf-8")
    css = (ROOT / "frontend" / "styles.css").read_text(encoding="utf-8")
    core_js = (ROOT / "frontend" / "finance_core.js").read_text(encoding="utf-8")
    js = (ROOT / "frontend" / "app.js").read_text(encoding="utf-8")
    is_priv = target == "private"
    priv_file = ROOT / "data" / "private_portfolio.json"
    if is_priv:
        default_portfolio = portfolio_override if portfolio_override is not None else json.loads(priv_file.read_text(encoding="utf-8"))
    else:
        default_portfolio = None
    cfg = {
        "mode": target,
        "title": "台灣股票儀表板（私人版）" if is_priv else "台灣股票儀表板",
        "storageKey": f"tw-stock-dashboard-{target}-v2",
        "portfolioStorageKey": f"tw-stock-portfolio-{target}-v2",
        "scenarioLockStorageKey": "tw-stock-scenario-locks-v2" if is_priv else None,
        "defaultPortfolio": default_portfolio,
        "enableScenarioLock": is_priv,
        "enableLatestJsonImport": is_priv,
        "defaultPortfolioOpen": is_priv,
        "proxyBase": proxy_url.strip().rstrip("/"),
    }
    html = (tpl.replace("<!--INLINE_TITLE-->", f"<title>{cfg['title']}</title>")
               .replace("<!--INLINE_CSS-->", f"<style>\n{css}\n</style>")
               .replace("<!--INLINE_CONFIG-->", f"<script>window.__DASHBOARD_CONFIG__ = {json.dumps(cfg, ensure_ascii=False)};</script>")
               .replace("<!--INLINE_SNAP-->", f"<script>window.__DASHBOARD_SNAP__ = {json.dumps(snap, ensure_ascii=False)};</script>")
               .replace("<!--INLINE_CORE_JS-->", f"<script>\n{core_js}\n</script>")
               .replace("<!--INLINE_JS-->", f"<script>\n{js}\n</script>"))
    if not is_priv:
        assert_public_privacy(html)
    out = out_path if out_path is not None else (ROOT / "dist" / target / "index.html")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    return out


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--target", choices=["private", "public", "both"], default="private")
    p.add_argument("--offline", action="store_true")
    p.add_argument("--proxy-url", default="", help="Cloudflare Worker relay base URL")
    args = p.parse_args()
    snap = load_base_snap()
    if not args.offline:
        snap = refresh_snap(snap)
    for t in (["private", "public"] if args.target == "both" else [args.target]):
        out = build_target(t, snap, proxy_url=args.proxy_url)
        print(f"Built {t}: {out} ({out.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
