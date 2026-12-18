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


def _normalize_ts_ms(val) -> int | None:
    if val is None or val == "":
        return None
    if isinstance(val, (int, float)):
        v = float(val)
        if v >= 1e12:
            return int(round(v))
        if v >= 1e9:
            return int(round(v * 1000))
        return None
    s = str(val).strip()
    if not s:
        return None
    if re.fullmatch(r"\d{10,13}", s):
        n = int(s)
        return n if len(s) >= 12 else n * 1000
    if re.fullmatch(r"\d{4}[-/]\d{1,2}[-/]\d{1,2}", s) or re.fullmatch(r"\d{8}", s):
        return None
    try:
        parsed = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=TZ_TP)
        return int(round(parsed.timestamp() * 1000))
    except Exception:
        return None


def _is_newer_or_equal_quote(existing: dict | None, incoming: dict | None) -> bool:
    if not incoming or incoming.get("close") is None:
        return False
    if not existing or existing.get("close") is None:
        return True
    in_ts = _normalize_ts_ms(incoming.get("marketTimestamp") or incoming.get("update_time"))
    ex_ts = _normalize_ts_ms(existing.get("marketTimestamp") or existing.get("update_time"))
    if in_ts is not None and ex_ts is not None:
        return in_ts >= ex_ts
    if in_ts is None and ex_ts is not None:
        return False
    in_d = str(incoming.get("date") or "").strip()
    ex_d = str(existing.get("date") or "").strip()
    if in_d and ex_d:
        return in_d >= ex_d
    return True


def _record_source_meta(
    snap: dict,
    key: str,
    source: str,
    status: str,
    *,
    data_date: str | None = None,
    market_ts: int | None = None,
    fallback_source: str | None = None,
    error: str | None = None,
    last_success_override: str | None = None,
) -> None:
    meta_map = snap.setdefault("sourceMeta", {})
    prev = meta_map.get(key) or {}
    now_iso = dt.datetime.now(TZ_TP).isoformat()
    if status == "ok":
        last_ok = last_success_override or now_iso
    else:
        last_ok = last_success_override if last_success_override is not None else prev.get("lastSuccessAt")
    meta_map[key] = {
        "source": source,
        "status": status,
        "marketTimestamp": market_ts if market_ts is not None else (prev.get("marketTimestamp") if status != "ok" else None),
        "fetchedAt": now_iso,
        "dataDate": data_date or prev.get("dataDate"),
        "lastSuccessAt": last_ok,
        "fallbackSource": fallback_source,
        "error": error if status != "ok" else None,
    }


def refresh_snap(snap: dict) -> dict:
    snap["builtAt"] = dt.datetime.now(TZ_TP).isoformat()
    snap["buildCompletedAt"] = None
    snap["buildStatus"] = "in_progress"
    snap.setdefault("sourceMeta", {})

    cal = fetch_tw_trading_calendar(cache_file=CALENDAR_CACHE_FILE)
    snap["calendar"] = cal
    cal_st = "ok" if cal.get("status") == "success" else ("degraded" if cal.get("status") == "degraded" else "error")
    _record_source_meta(
        snap, "calendar", cal.get("source", "TWSE 官方休市行事曆"), cal_st,
        data_date=f"{max(cal['coveredYears'])}-12-31" if cal.get("coveredYears") else None,
        fallback_source="本機 tw_calendar.json 快取" if cal_st == "degraded" else None,
        error=cal.get("error"),
        last_success_override=cal.get("lastSuccessfulFetch"),
    )
    nc = near_contract(cal=cal)
    try:
        dir_rows = fetch_directory()
        if dir_rows:
            snap["directory"] = dir_rows
            _record_source_meta(snap, "directory", "證交所/櫃買股名錄", "ok", data_date=dt.datetime.now(TZ_TP).date().isoformat())
        else:
            _record_source_meta(snap, "directory", "證交所/櫃買股名錄", "unavailable", fallback_source="保留舊快照清單", error="回傳空清單")
    except Exception as e:
        _record_source_meta(snap, "directory", "證交所/櫃買股名錄", "error", fallback_source="保留舊快照清單", error=str(e)[:180])

    try:
        all_navs = fetch_etf_nav(None)
        if all_navs:
            snap["allEtfNav"] = {k: {"nav": v["nav"], "date": v["date"], "time": v["time"], "premiumFile": v["premiumFile"]} for k, v in all_navs.items()}
            for code, nav in all_navs.items():
                if code in snap.get("cards", {}):
                    snap["cards"][code]["etfNav"] = nav
            nav_dates = sorted(str(v.get("date") or "") for v in all_navs.values() if v.get("date"))
            _record_source_meta(snap, "etfNav", "證交所 MIS ETF 預估淨值", "ok", data_date=nav_dates[-1] if nav_dates else None)
        else:
            _record_source_meta(snap, "etfNav", "證交所 MIS ETF 預估淨值", "unavailable", fallback_source="保留舊快照淨值", error="未取得有效淨值")
    except Exception as e:
        _record_source_meta(snap, "etfNav", "證交所 MIS ETF 預估淨值", "error", fallback_source="保留舊快照淨值", error=str(e)[:180])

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
            _record_source_meta(snap, "twseT86", "證交所三大法人 T86", "ok", data_date=d_inst)
        else:
            _record_source_meta(snap, "twseT86", "證交所三大法人 T86", "unavailable", fallback_source="保留舊快照法人", error="無最新 T86 資料")
    except Exception as e:
        _record_source_meta(snap, "twseT86", "證交所三大法人 T86", "error", fallback_source="保留舊快照法人", error=str(e)[:180])

    try:
        inst_d = fetch_bfi82u()
        if inst_d:
            snap["instDetail"] = inst_d
            totals = snap.setdefault("instTotal", [])
            if not totals or totals[-1][0] < inst_d["date"]:
                totals.append([inst_d["date"], inst_d["totalYi"]])
            elif totals[-1][0] == inst_d["date"]:
                totals[-1][1] = inst_d["totalYi"]
            _record_source_meta(snap, "bfi82u", "證交所三大法人買賣金額 BFI82U", "ok", data_date=inst_d.get("date"))
        else:
            _record_source_meta(snap, "bfi82u", "證交所三大法人買賣金額 BFI82U", "unavailable", fallback_source="保留舊快照", error="無 BFI82U 資料")
    except Exception as e:
        _record_source_meta(snap, "bfi82u", "證交所三大法人買賣金額 BFI82U", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        ms = fetch_twse_market_stats()
        if ms:
            snap["marketStats"] = ms
            _record_source_meta(snap, "marketStats", "證交所大盤統計 MI_INDEX", "ok", data_date=dt.datetime.now(TZ_TP).date().isoformat())
        else:
            _record_source_meta(snap, "marketStats", "證交所大盤統計 MI_INDEX", "unavailable", fallback_source="保留舊快照", error="無 MI_INDEX 統計")
    except Exception as e:
        _record_source_meta(snap, "marketStats", "證交所大盤統計 MI_INDEX", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        oi_live = fetch_taifex_foreign_oi()
        if oi_live:
            foi = snap.setdefault("foreignOi", [])
            if not foi or foi[-1]["date"] < oi_live["date"]:
                foi.append(oi_live)
            elif foi[-1]["date"] == oi_live["date"]:
                foi[-1] = oi_live
            _record_source_meta(snap, "foreignOi", "期交所外資台指期未平倉", "ok", data_date=oi_live.get("date"))
        else:
            _record_source_meta(snap, "foreignOi", "期交所外資台指期未平倉", "unavailable", fallback_source="保留舊快照", error="未取得外資未平倉")
    except Exception as e:
        _record_source_meta(snap, "foreignOi", "期交所外資台指期未平倉", "error", fallback_source="保留舊快照", error=str(e)[:180])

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
            _record_source_meta(snap, "sector", "板塊輪動 20 日法人資金流", "ok", data_date=sec.get("latestDate"))
        else:
            _record_source_meta(snap, "sector", "板塊輪動 20 日法人資金流", "unavailable", fallback_source="保留舊快照", error="未產生板塊資料")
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
            _record_source_meta(snap, "twseClose", "證交所全部收盤價", "ok", data_date=ds2)
        else:
            _record_source_meta(snap, "twseClose", "證交所全部收盤價", "unavailable", fallback_source="保留舊快照", error="無最新收盤資料")
    except Exception as e:
        _record_source_meta(snap, "sector", "板塊輪動 20 日法人資金流", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        idx_fx = fetch_index_fx_daily_bars()
        latest_fx_d = None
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
                if not latest_fx_d or row[0] > latest_fx_d:
                    latest_fx_d = row[0]
            card["bars"] = [by_d[d] for d in sorted(by_d)][-145:]
        _record_source_meta(
            snap, "indexFxBars", "指數/台匯歷史日線", "ok" if idx_fx else "unavailable",
            data_date=latest_fx_d, fallback_source="保留舊快照" if not idx_fx else None,
            error=None if idx_fx else "未取得歷史日線",
        )
    except Exception as e:
        _record_source_meta(snap, "indexFxBars", "指數/台匯歷史日線", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        bars_5m = fetch_intraday_5m(list(snap.get("cards", {}).keys()))
        if bars_5m:
            snap["intraday5m"] = bars_5m
            _record_source_meta(snap, "intraday5m", "5 分 K 盤中明細", "ok", data_date=dt.datetime.now(TZ_TP).date().isoformat())
        else:
            _record_source_meta(snap, "intraday5m", "5 分 K 盤中明細", "unavailable", fallback_source="保留舊快照", error="無 5 分 K 資料")
    except Exception as e:
        _record_source_meta(snap, "intraday5m", "5 分 K 盤中明細", "error", fallback_source="保留舊快照", error=str(e)[:180])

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
        max_tv_ts = None
        for code, sym in tv_map.items():
            if sym in quotes and code in snap["cards"]:
                q_new = quotes[sym]
                if _is_newer_or_equal_quote(snap["cards"][code].get("quote"), q_new):
                    snap["cards"][code]["quote"] = q_new
                t_ms = _normalize_ts_ms(q_new.get("update_time"))
                if t_ms and (max_tv_ts is None or t_ms > max_tv_ts):
                    max_tv_ts = t_ms
        for code, sym in fut_syms.items():
            if sym in quotes and code in snap["cards"]:
                q_fut = {**quotes[sym], "symbol": sym.split(":")[1], "contract": nc["ym"], "expiry": nc["expiry"]}
                if _is_newer_or_equal_quote(snap["cards"][code].get("futQuote"), q_fut):
                    snap["cards"][code]["futQuote"] = q_fut
                t_ms = _normalize_ts_ms(q_fut.get("update_time"))
                if t_ms and (max_tv_ts is None or t_ms > max_tv_ts):
                    max_tv_ts = t_ms
        for k, sym in risk_syms.items():
            if sym in quotes:
                if _is_newer_or_equal_quote((snap.get("risk") or {}).get(k), quotes[sym]):
                    snap.setdefault("risk", {})[k] = quotes[sym]
        tv_d = dt.datetime.fromtimestamp(max_tv_ts / 1000, TZ_TP).date().isoformat() if max_tv_ts else None
        _record_source_meta(
            snap, "tvQuotes", "TradingView Scanner", "ok" if quotes else "unavailable",
            data_date=tv_d, market_ts=max_tv_ts,
            fallback_source="保留舊快照報價" if not quotes else None,
            error=None if quotes else "TradingView 回傳空報價",
        )
    except Exception as e:
        _record_source_meta(snap, "tvQuotes", "TradingView Scanner", "error", fallback_source="保留舊快照報價", error=str(e)[:180])

    try:
        tx_day = fetch_taifex_tx_day(nc)
        if tx_day and "TX" in snap.get("cards", {}):
            tx_card = snap["cards"]["TX"]
            if _is_newer_or_equal_quote(tx_card.get("quote"), tx_day):
                tx_card["quote"] = tx_day
                bars = tx_card.setdefault("bars", [])
                day_bar = [tx_day["date"], tx_day["open"], tx_day["high"], tx_day["low"], tx_day["close"], tx_day["volume"]]
                if bars and bars[-1][0] == tx_day["date"]:
                    bars[-1] = day_bar
                elif not bars or bars[-1][0] < tx_day["date"]:
                    bars.append(day_bar)
            _record_source_meta(
                snap, "txDay", "期交所台指期日盤 MIS", "ok",
                data_date=tx_day.get("date"), market_ts=_normalize_ts_ms(tx_day.get("update_time")),
            )
        else:
            _record_source_meta(snap, "txDay", "期交所台指期日盤 MIS", "unavailable", fallback_source="保留舊快照", error="無期交所日盤回應")
    except Exception as e:
        _record_source_meta(snap, "txDay", "期交所台指期日盤 MIS", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        m_live = fetch_twse_margin()
        if m_live:
            snap["margin"] = m_live
            _record_source_meta(snap, "margin", "證交所融資餘額與維持率 MI_MARGN", "ok", data_date=m_live.get("date"))
        else:
            _record_source_meta(snap, "margin", "證交所融資餘額與維持率 MI_MARGN", "unavailable", fallback_source="保留舊快照", error="無 MI_MARGN 資料")
    except Exception as e:
        _record_source_meta(snap, "margin", "證交所融資餘額與維持率 MI_MARGN", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        cnn = fetch_cnn_fg()
        if cnn:
            snap["cnn"] = cnn
            _record_source_meta(snap, "cnn", "CNN Fear & Greed", "ok", data_date=dt.datetime.now(TZ_TP).date().isoformat())
        else:
            _record_source_meta(snap, "cnn", "CNN Fear & Greed", "unavailable", fallback_source="保留舊快照", error="未取得 CNN 指數")
    except Exception as e:
        _record_source_meta(snap, "cnn", "CNN Fear & Greed", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        flash = fetch_flash_snapshot()
        if flash and (flash.get("jin") or flash.get("fj")):
            snap["flash"] = flash
            _record_source_meta(snap, "flash", "金十與 FinancialJuice 快訊", "ok", data_date=dt.datetime.now(TZ_TP).date().isoformat())
        else:
            _record_source_meta(snap, "flash", "金十與 FinancialJuice 快訊", "unavailable", fallback_source="保留舊快照", error="無快訊項目")
    except Exception as e:
        _record_source_meta(snap, "flash", "金十與 FinancialJuice 快訊", "error", fallback_source="保留舊快照", error=str(e)[:180])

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
        _record_source_meta(
            snap, "etfDetails", "ETF 成分股明細", "ok" if etf_live else "unavailable",
            data_date=tp_today if etf_live else None, fallback_source="保留舊快照成分" if not etf_live else None,
        )
    except Exception as e:
        _record_source_meta(snap, "etfDetails", "ETF 成分股明細", "error", fallback_source="保留舊快照成分", error=str(e)[:180])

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
            _record_source_meta(snap, "qfiis", "證交所外資持股比率 MI_QFIIS", "ok", data_date=qfiis.get("date"))
        else:
            _record_source_meta(snap, "qfiis", "證交所外資持股比率 MI_QFIIS", "unavailable", fallback_source="保留舊快照", error="無 MI_QFIIS 資料")
    except Exception as e:
        _record_source_meta(snap, "qfiis", "證交所外資持股比率 MI_QFIIS", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        tp_today = dt.datetime.now(TZ_TP).date().isoformat()
        ex_map = fetch_twse_exdiv()
        for code, c in (snap.get("cards") or {}).items():
            if c.get("exDiv") and str(c["exDiv"].get("date", "")) < tp_today:
                c["exDiv"] = None
            if code in ex_map:
                c["exDiv"] = ex_map[code]
        _record_source_meta(snap, "exDiv", "證交所除權息預告 TWT48U", "ok", data_date=tp_today)
    except Exception as e:
        _record_source_meta(snap, "exDiv", "證交所除權息預告 TWT48U", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        news_codes = [k for k, c in (snap.get("cards") or {}).items() if k[0].isdigit()]
        news_mp = fetch_watch_news(news_codes)
        for code, c in (snap.get("cards") or {}).items():
            if code in news_mp:
                c["news"] = news_mp[code]
            elif code[0].isdigit():
                c["news"] = []
        _record_source_meta(snap, "watchNews", "鉅亨網自選新聞", "ok" if news_mp else "unavailable", data_date=dt.datetime.now(TZ_TP).date().isoformat())
    except Exception as e:
        _record_source_meta(snap, "watchNews", "鉅亨網自選新聞", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        np_live = fetch_night_prev(nc)
        if np_live:
            snap["nightPrev"] = np_live
            _record_source_meta(snap, "nightPrev", "期交所上一夜盤統計", "ok", data_date=np_live.get("date"))
        else:
            _record_source_meta(snap, "nightPrev", "期交所上一夜盤統計", "unavailable", fallback_source="保留舊快照", error="無上一夜盤統計")
    except Exception as e:
        _record_source_meta(snap, "nightPrev", "期交所上一夜盤統計", "error", fallback_source="保留舊快照", error=str(e)[:180])

    statuses = [m.get("status") for m in (snap.get("sourceMeta") or {}).values() if isinstance(m, dict)]
    if not statuses or all(s == "error" for s in statuses):
        snap["buildStatus"] = "failed"
    elif any(s in ("error", "degraded") for s in statuses):
        snap["buildStatus"] = "partial"
    else:
        snap["buildStatus"] = "complete"
    snap["buildCompletedAt"] = dt.datetime.now(TZ_TP).isoformat()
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
