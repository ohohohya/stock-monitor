"""Build standalone Private and Public Taiwan Stock Dashboard HTML files."""
from __future__ import annotations

import argparse, datetime as dt, json, re
from pathlib import Path
from snapshot_fetcher import (
    DEFAULT_NIGHT_MAP, TZ_TP, expected_spot_date, fetch_bfi82u, fetch_cnn_fg,
    fetch_directory, fetch_etf_details, fetch_etf_nav, fetch_flash_snapshot,
    fetch_index_fx_daily_bars, fetch_intraday_5m, fetch_night_prev,
    fetch_taifex_foreign_oi, fetch_taifex_tx_day, fetch_tv_batch,
    fetch_tw_trading_calendar, fetch_twse_close_all, fetch_twse_exdiv,
    fetch_twse_margin, fetch_twse_market_stats, fetch_twse_qfiis,
    fetch_twse_t86, fetch_watch_news, near_contract, next_trading_day,
    rebuild_sector_exact_20d,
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


def _tpex_codes_from_snap(snap: dict) -> set[str]:
    return {
        str(r[0]).strip()
        for r in (snap.get("directory") or [])
        if isinstance(r, list) and len(r) >= 3 and str(r[2]).strip().lower() == "tpex" and str(r[0]).strip()
    }


def _merge_card_inst(card: dict, ds: str, vals: list | tuple, max_len: int = 20) -> None:
    if not ds or not vals or len(vals) < 3:
        return
    by_d = {r[0]: r for r in (card.get("inst") or []) if isinstance(r, list) and r and r[0]}
    by_d[ds] = [ds, vals[0], vals[1], vals[2]]
    card["inst"] = [by_d[d] for d in sorted(by_d)][-max_len:]


def _merge_card_bar(card: dict, row: list, max_len: int = 145) -> None:
    if not row or not row[0]:
        return
    by_d = {b[0]: b for b in (card.get("bars") or []) if isinstance(b, list) and b and b[0]}
    by_d[row[0]] = row
    card["bars"] = [by_d[d] for d in sorted(by_d)][-max_len:]


def _extract_iso_date(val) -> str | None:
    if not val:
        return None
    s = str(val).strip()
    m = re.match(r"^(\d{4}-\d{2}-\d{2})", s)
    if m:
        return m.group(1)
    m_roc = re.search(r"(\d{2,3})年(\d{1,2})月(\d{1,2})日", s)
    if m_roc:
        return f"{int(m_roc.group(1)) + 1911}-{int(m_roc.group(2)):02d}-{int(m_roc.group(3)):02d}"
    ts_ms = _normalize_ts_ms(s)
    if ts_ms is not None:
        return dt.datetime.fromtimestamp(ts_ms / 1000, TZ_TP).date().isoformat()
    return None


def refresh_snap(snap: dict, now: dt.datetime | None = None) -> dict:
    tp_now = (now or dt.datetime.now(TZ_TP)).astimezone(TZ_TP)
    tp_today = tp_now.date().isoformat()
    snap["builtAt"] = tp_now.isoformat()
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
    nc = near_contract(now=tp_now, cal=cal)
    try:
        dir_rows = fetch_directory()
        if dir_rows:
            snap["directory"] = dir_rows
            _record_source_meta(snap, "directory", "證交所/櫃買股名錄", "ok", data_date=tp_today)
        else:
            _record_source_meta(snap, "directory", "證交所/櫃買股名錄", "unavailable", fallback_source="保留舊快照清單", error="回傳空清單")
    except Exception as e:
        _record_source_meta(snap, "directory", "證交所/櫃買股名錄", "error", fallback_source="保留舊快照清單", error=str(e)[:180])

    tpex_codes = _tpex_codes_from_snap(snap)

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
                    _merge_card_inst(card, d_inst, vals, max_len=20)
            _record_source_meta(snap, "twseT86", "證交所三大法人 T86", "ok", data_date=d_inst)
        else:
            _record_source_meta(snap, "twseT86", "證交所三大法人 T86", "unavailable", fallback_source="保留舊快照法人", error="無最新 T86 資料")
    except Exception as e:
        _record_source_meta(snap, "twseT86", "證交所三大法人 T86", "error", fallback_source="保留舊快照法人", error=str(e)[:180])

    try:
        inst_d = fetch_bfi82u()
        if inst_d:
            snap["instDetail"] = inst_d
            by_d = {
                str(r[0]): r[1]
                for r in (snap.get("instTotal") or [])
                if isinstance(r, list) and len(r) >= 2 and r[0]
            }
            prev_last = max(by_d) if by_d else None
            latest_inst_d = inst_d["date"]
            by_d[latest_inst_d] = inst_d["totalYi"]
            # Backfill any missing trading days between previous base_snap last date and latest_inst_d
            if prev_last and prev_last < latest_inst_d:
                cur_d = next_trading_day(prev_last, cal, include_self=False)
                gap_days: list[str] = []
                while cur_d < latest_inst_d and len(gap_days) < 15:
                    if cur_d not in by_d:
                        gap_days.append(cur_d)
                    cur_d = next_trading_day(cur_d, cal, include_self=False)
                for gd in gap_days:
                    try:
                        bfi_gap = fetch_bfi82u(gd.replace("-", ""))
                        if bfi_gap and bfi_gap.get("date") == gd and bfi_gap.get("totalYi") is not None:
                            by_d[gd] = bfi_gap["totalYi"]
                    except Exception:
                        pass
            snap["instTotal"] = [[d, by_d[d]] for d in sorted(by_d)][-20:]
            _record_source_meta(snap, "bfi82u", "證交所三大法人買賣金額 BFI82U", "ok", data_date=latest_inst_d)
        else:
            _record_source_meta(snap, "bfi82u", "證交所三大法人買賣金額 BFI82U", "unavailable", fallback_source="保留舊快照", error="無 BFI82U 資料")
    except Exception as e:
        _record_source_meta(snap, "bfi82u", "證交所三大法人買賣金額 BFI82U", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        ms = fetch_twse_market_stats()
        if ms:
            snap["marketStats"] = ms
            ms_date = None
            for t in ms:
                if isinstance(t, dict):
                    ms_date = _extract_iso_date(t.get("date")) or _extract_iso_date(t.get("title"))
                    if ms_date:
                        break
            _record_source_meta(snap, "marketStats", "證交所大盤統計 MI_INDEX", "ok", data_date=ms_date)
        else:
            _record_source_meta(snap, "marketStats", "證交所大盤統計 MI_INDEX", "unavailable", fallback_source="保留舊快照", error="無 MI_INDEX 統計")
    except Exception as e:
        _record_source_meta(snap, "marketStats", "證交所大盤統計 MI_INDEX", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        oi_live = fetch_taifex_foreign_oi(cal=cal)
        if oi_live:
            by_d = {
                str(r["date"]): {"date": str(r["date"]), "net": int(round(r["net"]))}
                for r in (snap.get("foreignOi") or [])
                if isinstance(r, dict) and r.get("date") and r.get("net") is not None
            }
            hist_rows = oi_live.get("history") if isinstance(oi_live.get("history"), list) and oi_live["history"] else [oi_live]
            for row in hist_rows:
                if isinstance(row, dict) and row.get("date") and row.get("net") is not None:
                    by_d[str(row["date"])] = {"date": str(row["date"]), "net": int(round(row["net"]))}
            if oi_live.get("date") and oi_live.get("net") is not None:
                by_d[str(oi_live["date"])] = {"date": str(oi_live["date"]), "net": int(round(oi_live["net"]))}
            snap["foreignOi"] = [by_d[d] for d in sorted(by_d)][-20:]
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
                    _merge_card_inst(card, ds, vals, max_len=20)
        for ds, ohlcv_mp in sorted(day_bars.items()):
            for code, bar in ohlcv_mp.items():
                card = snap.get("cards", {}).get(code)
                if card is not None and code[0].isdigit():
                    _merge_card_bar(card, [ds, bar[0], bar[1], bar[2], bar[3], bar[4]])
        # Also append latest TWSE trading day bar if newer than sector (e.g. post-15:00 before T86 updates)
        latest_cls = fetch_twse_close_all()
        if latest_cls and latest_cls.get("ohlcv"):
            ds2 = latest_cls["date"]
            for code, bar in latest_cls["ohlcv"].items():
                card = snap.get("cards", {}).get(code)
                if card is not None and code[0].isdigit():
                    _merge_card_bar(card, [ds2, bar[0], bar[1], bar[2], bar[3], bar[4]])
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
        bars_5m = fetch_intraday_5m(list(snap.get("cards", {}).keys()), tpex_codes=tpex_codes)
        if bars_5m:
            snap["intraday5m"] = bars_5m
            max_5m_ts = max(
                (int(b[0]) for v in bars_5m.values() for b in ((v or {}).get("bars") or []) if b and b[0]),
                default=None,
            )
            d_5m = dt.datetime.fromtimestamp(max_5m_ts, TZ_TP).date().isoformat() if max_5m_ts else None
            _record_source_meta(
                snap, "intraday5m", "5 分 K 盤中明細", "ok",
                data_date=d_5m, market_ts=max_5m_ts * 1000 if max_5m_ts else None,
            )
        else:
            _record_source_meta(snap, "intraday5m", "5 分 K 盤中明細", "unavailable", fallback_source="保留舊快照", error="無 5 分 K 資料")
    except Exception as e:
        _record_source_meta(snap, "intraday5m", "5 分 K 盤中明細", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        tv_map = {"TAIEX": "TWSE:IX0001", "TPEX": "TPEX:IX0043", "USDTWD": "FX_IDC:USDTWD"}
        for code, c in snap.get("cards", {}).items():
            if code not in tv_map and code != "TX":
                tv_map[code] = ("TPEX:" if code in tpex_codes else "TWSE:") + code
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
                existing_idx = next((i for i, b in enumerate(bars) if isinstance(b, list) and b and b[0] == tx_day["date"]), None)
                if existing_idx is None:
                    _merge_card_bar(tx_card, day_bar)
                elif len(bars[existing_idx]) < 8:
                    # Preserve 8-column official pure day-session bar from TAIFEX futDataDown (avoid MIS CTotalVolume overwrite)
                    bars[existing_idx] = day_bar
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
            cnn_ts = _normalize_ts_ms(cnn.get("timestamp"))
            cnn_d = _extract_iso_date(cnn.get("timestamp"))
            _record_source_meta(snap, "cnn", "CNN Fear & Greed", "ok", data_date=cnn_d, market_ts=cnn_ts)
        else:
            _record_source_meta(snap, "cnn", "CNN Fear & Greed", "unavailable", fallback_source="保留舊快照", error="未取得 CNN 指數")
    except Exception as e:
        _record_source_meta(snap, "cnn", "CNN Fear & Greed", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        flash = fetch_flash_snapshot()
        if flash and (flash.get("jin") or flash.get("fj")):
            snap["flash"] = flash
            f_dates = [
                d for d in (
                    [_extract_iso_date(it.get("time")) for it in (flash.get("jin") or []) if isinstance(it, dict)]
                    + [_extract_iso_date(flash.get("at"))]
                ) if d
            ]
            _record_source_meta(snap, "flash", "金十與 FinancialJuice 快訊", "ok", data_date=max(f_dates) if f_dates else None)
        else:
            _record_source_meta(snap, "flash", "金十與 FinancialJuice 快訊", "unavailable", fallback_source="保留舊快照", error="無快訊項目")
    except Exception as e:
        _record_source_meta(snap, "flash", "金十與 FinancialJuice 快訊", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        etf_codes = list((snap.get("etf") or {}).keys())
        etf_live = fetch_etf_details(etf_codes)
        etf_dates: list[str] = []
        for code, new_d in etf_live.items():
            old_d = (snap.get("etf") or {}).get(code) or {}
            merged_d = {**old_d}
            for k, v in new_d.items():
                if v is not None and v != [] or k in ("nextExDate",):
                    merged_d[k] = v
            if merged_d.get("aumYi") is not None:
                try:
                    merged_d["aumYi"] = round(float(merged_d["aumYi"]), 2)
                except (TypeError, ValueError):
                    pass
            if merged_d.get("nextExDate") and merged_d["nextExDate"] < tp_today:
                merged_d["nextExDate"] = None
            hd = _extract_iso_date(merged_d.get("holdingsDate"))
            if hd:
                etf_dates.append(hd)
            snap.setdefault("etf", {})[code] = merged_d
        # Normalize existing aumYi precision to 2 decimal places across all ETFs
        for etf_obj in (snap.get("etf") or {}).values():
            if isinstance(etf_obj, dict) and etf_obj.get("aumYi") is not None:
                try:
                    etf_obj["aumYi"] = round(float(etf_obj["aumYi"]), 2)
                except (TypeError, ValueError):
                    pass
        _record_source_meta(
            snap, "etfDetails", "ETF 成分股明細", "ok" if etf_live else "unavailable",
            data_date=max(etf_dates) if etf_dates else None,
            fallback_source="保留舊快照成分" if not etf_live else None,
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
        news_dates: list[str] = []
        for code, c in (snap.get("cards") or {}).items():
            if code in news_mp:
                c["news"] = news_mp[code]
                for it in news_mp[code]:
                    nd = _extract_iso_date(it.get("date")) if isinstance(it, dict) else None
                    if nd:
                        news_dates.append(nd)
            elif code[0].isdigit():
                c["news"] = []
        _record_source_meta(
            snap, "watchNews", "鉅亨網自選新聞", "ok" if news_mp else "unavailable",
            data_date=max(news_dates) if news_dates else None,
        )
    except Exception as e:
        _record_source_meta(snap, "watchNews", "鉅亨網自選新聞", "error", fallback_source="保留舊快照", error=str(e)[:180])

    try:
        np_live = fetch_night_prev(nc)
        if np_live:
            snap["nightPrev"] = np_live
            np_dates: list[str] = []
            for v in np_live.values():
                if not isinstance(v, dict):
                    continue
                for key in ("after", "position", "history"):
                    for row in v.get(key) or []:
                        if isinstance(row, dict) and row.get("date"):
                            np_dates.append(str(row["date"]))
            _record_source_meta(
                snap, "nightPrev", "期交所上一夜盤統計", "ok",
                data_date=max(np_dates) if np_dates else None,
            )
        else:
            _record_source_meta(snap, "nightPrev", "期交所上一夜盤統計", "unavailable", fallback_source="保留舊快照", error="無上一夜盤統計")
    except Exception as e:
        _record_source_meta(snap, "nightPrev", "期交所上一夜盤統計", "error", fallback_source="保留舊快照", error=str(e)[:180])

    # Auto-downgrade post-market sources to "stale" if their real dataDate lags expected_spot_date
    exp_spot = expected_spot_date(now=tp_now, cal=cal, cutoff_hm=(16, 30))
    exp_late = expected_spot_date(now=tp_now, cal=cal, cutoff_hm=(21, 0))
    post_market_keys = ("etfNav", "twseT86", "bfi82u", "marketStats", "foreignOi", "sector", "twseClose", "txDay", "indexFxBars")
    late_evening_keys = ("margin", "qfiis")
    meta_map = snap.get("sourceMeta") or {}
    for k in post_market_keys:
        m = meta_map.get(k)
        if isinstance(m, dict) and m.get("status") == "ok" and m.get("dataDate") and str(m["dataDate"]) < exp_spot:
            m["status"] = "stale"
            m["error"] = f"資料日期 {m['dataDate']} 落後預期交易日 {exp_spot}"
    for k in late_evening_keys:
        m = meta_map.get(k)
        if isinstance(m, dict) and m.get("status") == "ok" and m.get("dataDate") and str(m["dataDate"]) < exp_late:
            m["status"] = "stale"
            m["error"] = f"資料日期 {m['dataDate']} 落後預期交易日 {exp_late}"

    statuses = [m.get("status") for m in meta_map.values() if isinstance(m, dict)]
    if not statuses or all(s == "error" for s in statuses):
        snap["buildStatus"] = "failed"
    elif any(s in ("error", "degraded", "stale") for s in statuses):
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
    if "tw-stock-paper-trader-private" in html:
        raise AssertionError("Private PaperTrader storage key leaked into public HTML")


def build_target(target: str, snap: dict, proxy_url: str = "", out_path: Path | None = None, portfolio_override: dict | None = None) -> Path:
    tpl = (ROOT / "frontend" / "template.html").read_text(encoding="utf-8")
    css = (ROOT / "frontend" / "styles.css").read_text(encoding="utf-8")
    core_js = (ROOT / "frontend" / "finance_core.js").read_text(encoding="utf-8")
    js = (ROOT / "frontend" / "app.js").read_text(encoding="utf-8")
    is_priv = target == "private"
    pt_path = ROOT / "frontend" / "paper_trader.js"
    paper_js = pt_path.read_text(encoding="utf-8") if pt_path.exists() else ""
    pt_priv_file = ROOT / "data" / "paper_trader_state.json"
    pt_pub_file = ROOT / "data" / "public_paper_trader_state.json"
    pt_state_file = pt_priv_file if (is_priv and pt_priv_file.exists()) else pt_pub_file
    default_paper_trader = None
    if pt_state_file.exists():
        try:
            default_paper_trader = json.loads(pt_state_file.read_text(encoding="utf-8"))
        except Exception:
            default_paper_trader = None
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
        "enablePaperTrader": bool(paper_js),
        "paperTraderStorageKey": f"tw-stock-paper-trader-{target}-v1",
        "paperTraderCloudUrl": "https://raw.githubusercontent.com/ohohohya/stock-monitor/main/data/public_paper_trader_state.json",
        "defaultPaperTrader": default_paper_trader,
        "proxyBase": proxy_url.strip().rstrip("/"),
    }
    html = (tpl.replace("<!--INLINE_TITLE-->", f"<title>{cfg['title']}</title>")
               .replace("<!--INLINE_CSS-->", f"<style>\n{css}\n</style>")
               .replace("<!--INLINE_CONFIG-->", f"<script>window.__DASHBOARD_CONFIG__ = {json.dumps(cfg, ensure_ascii=False)};</script>")
               .replace("<!--INLINE_SNAP-->", f"<script>window.__DASHBOARD_SNAP__ = {json.dumps(snap, ensure_ascii=False)};</script>")
               .replace("<!--INLINE_CORE_JS-->", f"<script>\n{core_js}\n</script>")
               .replace("<!--INLINE_JS-->", f"<script>\n{js}\n</script>")
               .replace("<!--INLINE_PAPER_TRADER_JS-->", f"<script>\n{paper_js}\n</script>" if paper_js else ""))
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
