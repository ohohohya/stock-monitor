"""Calendar-aware post-build contract gate for Taiwan Stock Dashboard SNAP & public HTML."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "scripts"))

import build  # noqa: E402
from snapshot_fetcher import TZ_TP, expected_spot_date, is_trading_day, next_trading_day  # noqa: E402

ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def extract_snap_from_html(html: str) -> dict:
    m = re.search(r"<script>window\.__DASHBOARD_SNAP__\s*=\s*(\{.*?\});</script>", html, flags=re.S)
    if not m:
        raise ValueError("Missing window.__DASHBOARD_SNAP__ in HTML")
    return json.loads(m.group(1))


def _check_series_continuity(name: str, dates: list[str], cal: dict | None, tail: int = 5) -> list[str]:
    clean = [str(d).strip() for d in dates if d and ISO_DATE_RE.match(str(d).strip())]
    if len(clean) < 2:
        return [f"{name}: insufficient history ({len(clean)} date(s))"]
    recent = clean[-tail:]
    errs: list[str] = []
    for prev_d, cur_d in zip(recent, recent[1:]):
        if cur_d <= prev_d:
            errs.append(f"{name}: non-ascending dates {prev_d} -> {cur_d}")
            continue
        exp_next = next_trading_day(prev_d, cal, include_self=False)
        if exp_next != cur_d:
            errs.append(f"{name}: trading-day gap between {prev_d} and {cur_d} (expected {exp_next})")
    return errs


def _last_bar_date(card: dict | None) -> str | None:
    if not isinstance(card, dict):
        return None
    bars = [b for b in (card.get("bars") or []) if isinstance(b, list) and b and ISO_DATE_RE.match(str(b[0]))]
    if bars:
        return str(bars[-1][0])
    q_d = (card.get("quote") or {}).get("date")
    return str(q_d) if q_d and ISO_DATE_RE.match(str(q_d)) else None


def validate_snap_contract(
    snap: dict,
    *,
    html: str | None = None,
    cal: dict | None = None,
    now: dt.datetime | None = None,
    offline_base: bool = False,
) -> dict:
    errors: list[str] = []
    warnings: list[str] = []

    # (c) Public privacy isolation
    if html is not None:
        try:
            build.assert_public_privacy(html)
        except AssertionError as e:
            errors.append(f"privacy: {e}")
    else:
        if "portfolio" in snap or "defaultPortfolio" in snap:
            errors.append("privacy: portfolio key found in SNAP")
        raw_json = json.dumps(snap, ensure_ascii=False)
        for marker in build.PRIVATE_UNIQUE:
            if marker in raw_json:
                errors.append(f"privacy: marker {marker!r} found in SNAP")

    cal_obj = cal or snap.get("calendar")
    tp_now = (now or dt.datetime.now(TZ_TP)).astimezone(TZ_TP)
    today_ds = tp_now.date().isoformat()
    exp_spot = expected_spot_date(now=tp_now, cal=cal_obj, cutoff_hm=(16, 30))
    st_today = is_trading_day(today_ds, cal_obj)
    today_is_trading = st_today is True or (st_today is None and tp_now.date().weekday() < 5)
    in_intraday_window = today_is_trading and (8, 45) <= (tp_now.hour, tp_now.minute) < (13, 30)
    in_publish_window = today_is_trading and (13, 30) <= (tp_now.hour, tp_now.minute) < (16, 30)

    cards = snap.get("cards") or {}
    foi = snap.get("foreignOi") or []
    p0_dates = {
        "TAIEX": _last_bar_date(cards.get("TAIEX")),
        "TX": _last_bar_date(cards.get("TX")),
        "instDetail": (snap.get("instDetail") or {}).get("date"),
        "foreignOi": foi[-1].get("date") if foi and isinstance(foi[-1], dict) else None,
        "sector.latestDate": (snap.get("sector") or {}).get("latestDate"),
    }

    # (a) P0 post-market date presence, freshness, and cross-source alignment
    for key, val in p0_dates.items():
        if not val or not ISO_DATE_RE.match(str(val)):
            if offline_base and key == "instDetail" and (snap.get("instTotal") or []):
                warnings.append("offline-base: instDetail absent (using instTotal continuity check)")
            else:
                errors.append(f"P0 missing/invalid date: {key}={val!r}")

    valid_p0 = {k: str(v) for k, v in p0_dates.items() if v and ISO_DATE_RE.match(str(v))}
    if not offline_base and valid_p0:
        if in_publish_window or in_intraday_window:
            allowed = {exp_spot, today_ds}
            for k, d in valid_p0.items():
                if d < exp_spot:
                    errors.append(f"P0 stale: {k}={d} < expected {exp_spot}")
                elif d not in allowed:
                    warnings.append(f"P0 unexpected date during {'intraday' if in_intraday_window else 'publish'} window: {k}={d}")
            if len(set(valid_p0.values())) > 1:
                lbl = "intraday" if in_intraday_window else "publish-window"
                warnings.append(f"P0 partial {lbl} split ({tp_now.strftime('%H:%M')} TPE): {valid_p0}")
        else:
            for k, d in valid_p0.items():
                if d < exp_spot:
                    errors.append(f"P0 stale: {k}={d} < expected {exp_spot}")
                elif d > exp_spot and not (today_is_trading and d == today_ds):
                    warnings.append(f"P0 ahead of expected {exp_spot}: {k}={d}")
            if len(set(valid_p0.values())) > 1:
                errors.append(f"P0 cross-source date mismatch: {valid_p0}")

    # (b) No intermediate trading-day gaps in recent 5 entries
    foi_dates = [r.get("date") for r in foi if isinstance(r, dict)]
    inst_total_dates = [r[0] for r in (snap.get("instTotal") or []) if isinstance(r, list) and r]
    tsmc_inst_dates = [r[0] for r in ((cards.get("2330") or {}).get("inst") or []) if isinstance(r, list) and r]
    taiex_bar_dates = [b[0] for b in ((cards.get("TAIEX") or {}).get("bars") or []) if isinstance(b, list) and b]
    tx_bar_dates = [b[0] for b in ((cards.get("TX") or {}).get("bars") or []) if isinstance(b, list) and b]

    errors.extend(_check_series_continuity("foreignOi", foi_dates, cal_obj, tail=5))
    errors.extend(_check_series_continuity("instTotal", inst_total_dates, cal_obj, tail=5))
    errors.extend(_check_series_continuity("2330.inst", tsmc_inst_dates, cal_obj, tail=5))
    errors.extend(_check_series_continuity("TAIEX.bars", taiex_bar_dates, cal_obj, tail=5))
    errors.extend(_check_series_continuity("TX.bars", tx_bar_dates, cal_obj, tail=5))

    return {
        "ok": len(errors) == 0,
        "expectedSpotDate": exp_spot,
        "inPublishWindow": in_publish_window,
        "p0Dates": p0_dates,
        "errors": errors,
        "warnings": warnings,
    }


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Validate Taiwan Stock Dashboard SNAP contract.")
    src = p.add_mutually_exclusive_group(required=True)
    src.add_argument("--html", type=Path, help="Path to built public index.html")
    src.add_argument("--snap", type=Path, help="Path to SNAP JSON file")
    p.add_argument("--calendar", type=Path, default=ROOT / "data" / "tw_calendar.json", help="Path to tw_calendar.json")
    p.add_argument("--now", default=None, help="Override current timestamp (ISO-8601, e.g. 2026-12-19T12:00:00+08:00)")
    p.add_argument("--offline-base", action="store_true", help="Relaxed mode for offline base_snap checks")
    p.add_argument("--warn-only", action="store_true", help="Exit 0 even if contract errors are found")
    args = p.parse_args(argv)

    html_txt: str | None = None
    if args.html:
        html_txt = args.html.read_text(encoding="utf-8")
        snap = extract_snap_from_html(html_txt)
    else:
        snap = json.loads(args.snap.read_text(encoding="utf-8"))

    cal = None
    if args.calendar and args.calendar.exists():
        cal = json.loads(args.calendar.read_text(encoding="utf-8"))

    now_dt = None
    if args.now:
        now_dt = dt.datetime.fromisoformat(args.now)
        if now_dt.tzinfo is None:
            now_dt = now_dt.replace(tzinfo=TZ_TP)

    res = validate_snap_contract(snap, html=html_txt, cal=cal, now=now_dt, offline_base=args.offline_base)
    status = "PASS" if res["ok"] else ("WARN" if args.warn_only else "FAIL")
    print(f"[SNAP-CONTRACT] {status} | expectedSpotDate={res['expectedSpotDate']} | p0={res['p0Dates']}")
    for w in res["warnings"]:
        print(f"  WARN: {w}")
    for e in res["errors"]:
        print(f"  ERR:  {e}")
    return 0 if (res["ok"] or args.warn_only) else 1


if __name__ == "__main__":
    raise SystemExit(main())
