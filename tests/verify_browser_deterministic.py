"""Deterministic Playwright E2E verification (100% offline/CI-safe using mocked network routes)."""
from __future__ import annotations

import argparse
import datetime as dt
import functools
import http.server
import json
import re
import socketserver
import sys
import tempfile
import threading
import time
import urllib.parse
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import build  # noqa: E402
import snapshot_fetcher as sf  # noqa: E402

EXPECTED_ORDER = [
    "TAIEX", "TX", "TPEX", "USDTWD", "2330", "2454", "3037", "5274", "2317",
    "0050", "0052", "00935", "00631L", "00685L", "00981A", "00403A", "00642U", "00632R",
]


def _serve_dir(directory: Path):
    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

    handler = functools.partial(QuietHandler, directory=str(directory))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def _make_deterministic_snap() -> tuple[dict, dict]:
    snap = build.load_base_snap()
    cal_file = ROOT / "data" / "tw_calendar.json"
    if cal_file.exists():
        cal = json.loads(cal_file.read_text(encoding="utf-8"))
    else:
        cal = {
            "source": "TWSE 官方休市行事曆（測試固定）",
            "status": "success",
            "coveredYears": [2025, 2026, 2027],
            "holidays": {"2026-01-01": "開國紀念日", "2026-12-25": "行憲紀念日", "2027-01-01": "開國紀念日"},
            "adHocClosures": {},
            "specialTradingDays": {},
        }
    snap["calendar"] = cal

    # Ensure deterministic directory & 65 daily bars ending on the latest expected trading day
    tp_now = dt.datetime.now(sf.TZ_TP)
    cur_d = tp_now.date()
    while sf.is_trading_day(cur_d.isoformat(), cal) is False:
        cur_d -= dt.timedelta(days=1)
    latest_d = cur_d.isoformat()

    snap["directory"] = [
        ["2303", "聯電", "twse"],
        ["2881", "富邦金", "twse"],
        ["2408", "南亞科", "twse"],
    ]

    # Build 65 deterministic daily bars for every default card
    for code, c in (snap.get("cards") or {}).items():
        base_px = 38200.0 if code in ("TAIEX", "TX") else (300.0 if code == "TPEX" else (32.5 if code == "USDTWD" else 100.0))
        bars = []
        d_iter = cur_d - dt.timedelta(days=100)
        for idx in range(65):
            while sf.is_trading_day(d_iter.isoformat(), cal) is False:
                d_iter += dt.timedelta(days=1)
            px = round(base_px + idx * (1.2 if base_px > 1000 else 0.15), 2)
            bars.append([d_iter.isoformat(), px - 0.5, px + 1.0, px - 1.0, px, 10000 + idx * 10])
            d_iter += dt.timedelta(days=1)
        bars[-1][0] = latest_d
        c["bars"] = bars
        c["quote"] = {"close": bars[-1][4], "open": bars[-1][1], "high": bars[-1][2], "low": bars[-1][3],
                      "volume": 50000, "change": 1.0, "change_abs": 1.0,
                      "update_time": int(dt.datetime.fromisoformat(f"{latest_d}T13:30:00+08:00").timestamp())}
        c["news"] = [{"title": f"{code} 確定性測試新聞", "link": "https://example.com/news", "date": f"{latest_d} 12:00:00", "source": "鉅亨網"}]

    snap["allEtfNav"] = snap.get("allEtfNav") or {}
    snap["allEtfNav"]["0050"] = {"nav": 90.0, "date": latest_d, "time": "13:30:00", "premiumFile": 1.5}
    if "0050" in snap.get("cards", {}):
        snap["cards"]["0050"]["etfNav"] = snap["allEtfNav"]["0050"]
        snap["cards"]["0050"]["quote"]["close"] = 91.35

    nc = sf.near_contract(tp_now, cal)
    snap["builtAt"] = f"{latest_d}T20:00:00+08:00"
    snap["buildCompletedAt"] = f"{latest_d}T20:00:10+08:00"
    snap["buildStatus"] = "complete"
    return snap, {"latest_d": latest_d, "nc": nc, "tp_now": tp_now}


def _read_night(page) -> dict[str, str]:
    out = {}
    for code in ("TX", "2330", "0050"):
        back = page.locator(f'[data-card="{code}"] .flip-back')
        out[code] = back.inner_text().strip() if back.count() else ""
    return out


def verify_mode(mode: str, out_dir: Path, tmp_dir: Path) -> None:
    snap, ctx_info = _make_deterministic_snap()
    latest_d = ctx_info["latest_d"]
    nc = ctx_info["nc"]
    mock_proxy = "https://mock-relay.local"
    out_html = tmp_dir / mode / "index.html"
    sample_priv = {"holdings": [{"code": "0050", "shares": 43755, "cost": 80.0, "hedge": False, "breakeven": 11.15}], "cash": 50000, "targetExposurePct": [75, 85]}
    build.build_target(mode, snap, proxy_url=mock_proxy, out_path=out_html, portfolio_override=sample_priv if mode == "private" else None)
    if mode == "public":
        build.assert_public_privacy(out_html.read_text(encoding="utf-8"))

    httpd, port = _serve_dir(out_html.parent)
    url = f"http://127.0.0.1:{port}/index.html"

    scan_counter = {"n": 0}
    relay_requests: list[str] = []
    finmind_calls: list[str] = []
    translate_calls: list[str] = []
    day_ts = int(dt.datetime.fromisoformat(f"{latest_d}T13:30:00+08:00").timestamp())
    night_base_ts = int(dt.datetime.fromisoformat(f"{latest_d}T21:00:00+08:00").timestamp())

    def handle_route(route):
        req_url = route.request.url
        if req_url.startswith(f"http://127.0.0.1:{port}"):
            route.continue_()
            return

        # 1. Direct FinMind fallback path (if ever called without proxy) -> 403
        if "api.finmindtrade.com" in req_url:
            finmind_calls.append(req_url)
            route.fulfill(status=403, content_type="application/json", body=json.dumps({"status": 403, "msg": "rate limit mocked"}))
            return

        # 2. TradingView global/scan & symbol -> deterministic incrementing night ticks
        if "scanner.tradingview.com" in req_url:
            scan_counter["n"] += 1
            k = scan_counter["n"]
            n_ts = night_base_ts + k * 15
            tx_sym = f"TAIFEX:TXF{nc['tvMonth']}{nc['y']}"
            cdf_sym = f"TAIFEX:CDF{nc['tvMonth']}{nc['y']}"
            nyf_sym = f"TAIFEX:NYF{nc['tvMonth']}{nc['y']}"
            ccf_sym = f"TAIFEX:CCF{nc['tvMonth']}{nc['y']}"

            def _row(px, chg_abs, chg_pct, ts):
                return [px, px - chg_abs, px + 5, px - 5, 12000 + k * 100, chg_pct, chg_abs, ts,
                        px - 1, px - 2, px - 3, 65.0, 58.0, 1.2, 0.8, px + 10, px - 10, px + 20, px - 20]

            rows_map = {
                "TWSE:IX0001": _row(38250.0 + k, 150.0, 0.39, day_ts),
                "TPEX:IX0043": _row(301.5, 2.5, 0.84, day_ts),
                "FX_IDC:USDTWD": _row(32.51, 0.02, 0.06, day_ts),
                "TWSE:2330": _row(2135.0, 15.0, 0.71, day_ts),
                "TWSE:2454": _row(1520.0, 10.0, 0.66, day_ts),
                "TWSE:3037": _row(182.5, 2.5, 1.39, day_ts),
                "TPEX:5274": _row(4200.0, 50.0, 1.20, day_ts),
                "TWSE:2317": _row(215.0, 1.5, 0.70, day_ts),
                "TWSE:0050": _row(91.35, 0.85, 0.94, day_ts),
                "TWSE:0052": _row(198.2, 1.2, 0.61, day_ts),
                "TWSE:00935": _row(23.15, 0.25, 1.09, day_ts),
                "TWSE:00631L": _row(245.5, 3.5, 1.45, day_ts),
                "TWSE:00685L": _row(128.4, 1.8, 1.42, day_ts),
                "TWSE:00981A": _row(18.55, 0.15, 0.82, day_ts),
                "TWSE:00403A": _row(16.22, 0.12, 0.75, day_ts),
                "TWSE:00642U": _row(17.10, -0.10, -0.58, day_ts),
                "TWSE:00632R": _row(8.52, -0.08, -0.93, day_ts),
                "TWSE:2408": _row(318.0, 8.0, 2.58, day_ts),
                "TWSE:2303": _row(52.4, 0.4, 0.77, day_ts),
                "TWSE:2881": _row(92.1, 0.6, 0.66, day_ts),
                tx_sym: _row(39100 + k * 5, 370 + k * 5, round((370 + k * 5) / 38730 * 100, 2), n_ts),
                cdf_sym: _row(2150 + k, 15 + k, round((15 + k) / 2135 * 100, 2), n_ts),
                nyf_sym: _row(91.55 + k * 0.05, 0.90 + k * 0.05, 1.02, n_ts),
                ccf_sym: _row(52.8, 0.4, 0.76, n_ts),
                "TVC:SOX": _row(5210.0, 40.0, 0.77, day_ts),
                "NASDAQ:IXIC": _row(20150.0, 120.0, 0.60, day_ts),
                "TVC:VIX": _row(16.5, -0.8, -4.62, day_ts),
                "TVC:DXY": _row(104.2, -0.1, -0.10, day_ts),
                "TVC:USOIL": _row(70.5, 0.5, 0.71, day_ts),
                "CME_MINI:NQ1!": _row(22150.0, 110.0, 0.50, n_ts),
                "NYSE:TSM": _row(205.0, 2.5, 1.23, day_ts),
                "TVC:US02Y": _row(4.21, -0.02, -0.47, day_ts),
                "TVC:US10Y": _row(4.35, -0.03, -0.68, day_ts),
                "TVC:US30Y": _row(4.55, -0.02, -0.44, day_ts),
            }
            if "/symbol?" in req_url:
                sym = urllib.parse.parse_qs(urllib.parse.urlparse(req_url).query).get("symbol", ["TWSE:2408"])[0]
                arr = rows_map.get(sym, _row(100.0, 1.0, 1.01, day_ts))
                cols = ["close", "open", "high", "low", "volume", "change", "change_abs", "update_time",
                        "SMA5", "SMA10", "SMA20", "Stoch.K", "Stoch.D", "MACD.macd", "MACD.signal", "BB.upper", "BB.lower", "High.3M", "Low.3M"]
                obj = {c_name: arr[idx] for idx, c_name in enumerate(cols)}
                obj["description"] = sym
                route.fulfill(status=200, content_type="application/json", body=json.dumps(obj))
                return
            data = [{"s": s, "d": d} for s, d in rows_map.items()]
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"data": data}))
            return

        # 3. Mock relay endpoints
        if req_url.startswith(mock_proxy):
            relay_requests.append(req_url)
            parsed = urllib.parse.urlparse(req_url)
            qs = urllib.parse.parse_qs(parsed.query)
            if parsed.path == "/api/finmind":
                finmind_calls.append(req_url)
                route.fulfill(status=200, content_type="application/json", body=json.dumps({
                    "ok": False, "status": "error", "sourceTier": "unavailable", "httpStatus": 402,
                    "source": "FinMind API v4", "error": "Requests reach the upper limit", "data": [],
                }, ensure_ascii=False))
                return
            if parsed.path == "/api/sentiment":
                raw_body = route.request.post_data or "{}"
                items = (json.loads(raw_body) or {}).get("items") or []
                res_map = {}
                for it in items:
                    k = str(it.get("key") or "")
                    t = str(it.get("text") or "")
                    if "聯準會" in t or "Fed" in t:
                        res_map[k] = {"sentiment": "bullish", "reason": "利率持穩", "by": "ai"}
                    elif "關稅" in t or "tariff" in t.lower() or "surge" in t.lower() or "oil" in t.lower():
                        res_map[k] = {"sentiment": "bearish", "reason": "成本上升", "by": "ai"}
                    else:
                        res_map[k] = {"sentiment": "neutral", "reason": "一般快訊", "by": "ai"}
                route.fulfill(status=200, content_type="application/json", body=json.dumps({
                    "ok": True, "status": "ok", "source": "Workers AI (mock)", "results": res_map,
                }, ensure_ascii=False))
                return
            if parsed.path == "/api/translate":
                q_text = qs.get("q", [""])[0]
                translate_calls.append(q_text)
                if "Fed" in q_text:
                    route.fulfill(status=200, content_type="application/json", body=json.dumps({
                        "ok": True, "status": "ok", "httpStatus": 200,
                        "source": "MyMemory Translate", "translatedText": "聯準會維持利率不變",
                    }, ensure_ascii=False))
                else:
                    route.fulfill(status=200, content_type="application/json", body=json.dumps({
                        "ok": False, "status": "error", "httpStatus": 429,
                        "source": "MyMemory Translate", "translatedText": None, "error": "MyMemory 限流警示",
                    }, ensure_ascii=False))
                return
            if parsed.path == "/api/kline5m":
                code = qs.get("code", ["TX"])[0]
                t0 = int(dt.datetime.fromisoformat(f"{latest_d}T09:00:00+08:00").timestamp())
                if code == "TPEX":
                    # Specifically test TWSE MIS close-only fallback mode
                    bars = [[t0 + i * 300, None, None, None, round(298.5 + i * 0.1, 2), 1000] for i in range(25)]
                    body = {"code": "TPEX", "source": "證交所 MIS 櫃買分時（僅收盤價，非完整 OHLC）",
                            "ohlcMode": "close-only", "completeness": "close-only",
                            "fetchedAt": f"{latest_d}T13:35:00+08:00", "bars": bars}
                else:
                    bars = [[t0 + i * 300, 39000 + i, 39015 + i, 38990 + i, 39008 + i, 500 + i] for i in range(25)]
                    body = {"code": code, "source": "期交所 MIS 即時 5分K",
                            "ohlcMode": "ohlc", "completeness": "complete",
                            "fetchedAt": f"{latest_d}T13:35:00+08:00", "bars": bars}
                route.fulfill(status=200, content_type="application/json", body=json.dumps(body, ensure_ascii=False))
                return
            if parsed.path == "/api/etf-nav":
                route.fulfill(status=200, content_type="application/json", body=json.dumps({
                    "fetchedAt": f"{latest_d}T13:30:05+08:00",
                    "map": {"0050": {"nav": 90.0, "date": latest_d, "time": "13:30:00", "premiumFile": 1.5}},
                }))
                return
            if parsed.path == "/api/flash":
                pub = "Fri, 18 Dec 2026 11:50:00 GMT"
                route.fulfill(status=200, content_type="application/json", body=json.dumps({
                    "at": f"{latest_d} 20:00",
                    "jin": [{"id": "j1", "time": f"{latest_d} 19:50:00", "content": "台積電先進製程產能滿載，AI晶片需求強勁", "important": True}],
                    "fj": [
                        {"title": "Fed holds rates steady", "link": "https://example.com/fj1", "pubDate": pub},
                        {"title": "Fed  holds  rates steady", "link": "https://example.com/fj2", "pubDate": pub},
                        {"title": "Oil surges on supply disruption", "link": "https://example.com/fj3", "pubDate": pub},
                    ],
                }, ensure_ascii=False))
                return
            if parsed.path == "/api/tx-day":
                route.fulfill(status=200, content_type="application/json", body=json.dumps({
                    "found": True, "close": 38950, "open": 38800, "high": 39010, "low": 38760,
                    "volume": 95000, "date": latest_d, "update_time": day_ts, "source": "期交所日盤",
                }, ensure_ascii=False))
                return
            if parsed.path == "/api/foreign-oi":
                route.fulfill(status=200, content_type="application/json", body=json.dumps({"date": latest_d, "net": -41200}))
                return
            if parsed.path == "/api/cnn":
                route.fulfill(status=200, content_type="application/json", body=json.dumps({"found": True, "score": 38.5, "rating": "fear", "timestamp": f"{latest_d}T13:00:00Z"}))
                return
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"map": {}}))
            return

        # 4. TWSE / ER-API / TDCC / CDN
        if "open.er-api.com" in req_url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"rates": {"TWD": 32.50}, "time_last_update_utc": "Fri, 18 Dec 2026 12:00:00 +0000"}))
            return
        if "raw.githubusercontent.com" in req_url and "paper_trader_state.json" in req_url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps({
                "version": 4, "traderName": "巴肥特", "riskProfile": "aggressive",
                "initialCash": 50000, "targetEquity": 100000, "challengeDays": 5,
                "startDate": latest_d, "tradingDaysUsed": [], "status": "running",
                "cash": 50000, "peakEquity": 50000, "positions": {}, "trades": [],
                "equityCurve": [{"ts": f"{latest_d}T09:00:00+08:00", "date": latest_d, "equity": 50000, "cash": 50000, "marketValue": 0}],
                "cooldowns": {}, "totalFees": 0, "totalTax": 0, "wins": 0, "losses": 0, "realizedPnl": 0,
                "lastFxRate": 32.5, "lastScanAt": f"{latest_d}T13:30:00+08:00", "lastScanSummary": "雲端測試同步完成",
                "updatedAt": f"{latest_d}T13:30:00+08:00", "source": "github_actions",
            }, ensure_ascii=False))
            return
        if "twse.com.tw" in req_url or "tdcc.com.tw" in req_url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"stat": "OK", "date": latest_d.replace("-", ""), "data": [], "tables": []}))
            return
        route.fulfill(status=200, content_type="text/javascript", body="")

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-TW")
            page = ctx.new_page()
            page.route("**/*", handle_route)
            errors = []
            console_errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_selector('#cardgrid [data-card="00632R"]', timeout=15000)
            time.sleep(2.0)

            codes = page.eval_on_selector_all("#cardgrid [data-card]", "els => els.map(e => e.dataset.card)")
            assert codes == EXPECTED_ORDER, f"Order mismatch: {codes}"
            assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Desktop overflow"

            body_text = page.locator("body").inner_text()
            if mode == "private":
                assert "43,755" in body_text and "11.15" in body_text
            else:
                assert "43,755" not in body_text and "11.15" not in body_text
                assert "登入" not in body_text and "註冊" not in body_text

            # Check slim front V2 summary, dynamic plain-Chinese reasoning, 100% Prob Sum, and full disclosure inside <details>
            scen_txt = page.locator("#scenario").inner_text()
            assert "V2 A-logistic" in scen_txt and "60.52%" in scen_txt and "特徵" in scen_txt and "尚未正式驗證" in scen_txt, f"Missing slim V2 summary: {scen_txt[:450]}"
            assert "±0.5%" in scen_txt, f"Missing ±0.5% point band: {scen_txt[:450]}"
            narr_txt = page.locator("#scenario .scen-narr").inner_text().strip()
            assert len(narr_txt) >= 12, f"Missing scenario plain-Chinese narrative: {narr_txt}"
            factor_cnt = page.locator("#scenario .scen-factor").count()
            assert factor_cnt >= 1, f"Expected at least 1 dynamic factor card, got {factor_cnt}"
            probs_sum = page.evaluate("""() => {
              const txt = document.querySelector('#scenario .legend')?.innerText || '';
              const nums = [...txt.matchAll(/(\\d+(?:\\.\\d+)?)%/g)].map(m => Number(m[1]));
              return {count: nums.length, sum: nums.reduce((a, b) => a + b, 0)};
            }""")
            assert probs_sum["count"] == 3 and 99.7 <= probs_sum["sum"] <= 100.3, f"Invalid scenario prob sum: {probs_sum}"
            page.click("#scenario details summary")
            time.sleep(0.2)
            scen_det = page.locator("#scenario details").inner_text()
            assert "V2 Opus 5.5 A-logistic" in scen_det and "70.6%" in scen_det, f"Missing V2 details: {scen_det[:450]}"
            assert "歷史 Walk-Forward 回測結果，尚未完成正式模型驗證。" in scen_det
            assert "74.56%" in scen_det and "48.78%" in scen_det and "41 筆" in scen_det, f"Missing V1 historical comparison: {scen_det[:500]}"
            assert "P3-B Candidate 18F" in scen_det and "P3-B Candidate 12F" in scen_det and "Expanding Base-Rate" in scen_det
            assert "維持未驗證" in scen_det
            page.click("#scenario details summary")

            # Check TPEX close-only intraday K-line rendering (must NOT fabricate OHLC)
            page.click('[data-card="TPEX"] [data-detail="TPEX"]')
            page.wait_for_selector("#detail-kchart .kchart-canvas", timeout=8000)
            page.click('#detail-kchart [data-ktf="5m"]')
            page.wait_for_selector("#detail-kchart .kchart-canvas", timeout=8000)
            time.sleep(0.3)
            tpex_ohlc = page.locator("#detail-kchart [data-kohlc]").inner_text()
            assert "僅收盤價走勢" in tpex_ohlc, f"Missing TPEX close-only warning: {tpex_ohlc}"
            assert "開 " not in tpex_ohlc and "高 " not in tpex_ohlc, f"Fake OHLC appeared on close-only TPEX: {tpex_ohlc}"
            page.click('#drawer [data-close]')
            time.sleep(0.2)

            # Check Verify panel -> FinMind 402 MUST render degraded (triangle) with fallback success, NOT green OK
            page.click("#verify-summary")
            page.wait_for_selector("#verifybody h3", timeout=5000)
            vb_txt = page.locator("#verifybody").inner_text()
            assert "✓ FinMind" not in vb_txt and "✓ 正常 FinMind" not in vb_txt, f"FinMind 402 falsely marked green OK: {vb_txt[:500]}"
            assert any(k in vb_txt for k in ("△ FinMind", "✕ FinMind", "△ 降級 FinMind", "✕ 錯誤 FinMind")), f"Missing degraded/error status for FinMind: {vb_txt[:500]}"
            assert "替代成功" in vb_txt, f"Missing separate fallbackSuccessAt label on degraded FinMind: {vb_txt[:800]}"
            page.click("#verify-summary")

            # Check P2-B dedup & rate-limit fallback: show original English + inline Translate button (never 翻譯暫缺)
            flash_txt = page.locator("#flashbody").inner_text()
            assert "聯準會維持利率不變" in flash_txt, f"Missing translated FJ headline: {flash_txt}"
            assert "翻譯暫缺" not in flash_txt, f"Should show original headline instead of 翻譯暫缺: {flash_txt}"
            assert page.locator("#flashbody .tr-btn").count() >= 1, "Missing inline translate button (.tr-btn)"
            assert not ("利多 0・" in flash_txt and "・利空 0" in flash_txt), f"Flash sentiment must not be all-neutral: {flash_txt[:220]}"
            assert len(finmind_calls) == 1, f"Expected single FinMind probe before cooldown, got {len(finmind_calls)}"
            assert len(translate_calls) <= 2, f"Duplicate English title was not deduplicated: {translate_calls}"
            for ru in relay_requests:
                assert not any(sec in ru for sec in ("43755", "11.15", "50000", "portfolio", "holdings")), (
                    f"Private portfolio leaked in relay request URL: {ru}"
                )

            # Night flip & 2 consecutive auto-refresh rounds + verify ZERO vertical clipping on .flip-back
            page.click("#allnight")
            time.sleep(0.6)
            assert page.locator("#cardgrid .flip-inner.flipped").count() == 3
            clipped = page.eval_on_selector_all(
                "#cardgrid .flip-inner.flipped .flip-back",
                "els => els.filter(e => e.scrollHeight > e.clientHeight + 2).map(e => ({h:e.clientHeight, sh:e.scrollHeight}))",
            )
            assert not clipped, f"Night card back face is clipped vertically: {clipped}"
            t0 = _read_night(page)
            page.select_option("#interval", "5")
            time.sleep(5.8)
            t1 = _read_night(page)
            time.sleep(5.8)
            t2 = _read_night(page)
            assert t1 != t0 and t2 != t1, "Night quotes did not change across 2 deterministic refresh rounds"

            # Add stock (2408) -> delete/restore 18
            page.click("#add-stock")
            page.wait_for_selector("#add-search", timeout=8000)
            page.fill("#add-search", "2408")
            page.wait_for_selector('[data-add="2408"]', timeout=5000)
            page.click('[data-add="2408"]')
            page.wait_for_selector('[data-card="2408"]', timeout=8000)
            page.click("#restore-default")
            time.sleep(0.3)
            restored = page.eval_on_selector_all("#cardgrid [data-card]", "els => els.map(e => e.dataset.card)")
            assert restored == EXPECTED_ORDER

            # Verify 巴肥特 virtual trader panel & custom capital/target inputs in both public and private modes
            assert page.locator("#sec-paper-trader").count() == 1, f"Missing #sec-paper-trader in {mode}"
            pt_txt = page.locator("#sec-paper-trader").inner_text()
            assert "巴肥特" in pt_txt, f"Missing 巴肥特 in {mode} paper trader panel"
            assert page.locator("#pt-init-cash").count() == 1 and page.locator("#pt-target-equity").count() == 1, "Missing custom capital/target inputs"

            # Desktop screenshot
            out_dir.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(out_dir / f"det_{mode}_desktop.png"), full_page=False)

            # Mobile 390px overflow check
            mctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, locale="zh-TW")
            mp = mctx.new_page()
            mp.route("**/*", handle_route)
            mp.on("pageerror", lambda e: errors.append(str(e)))
            mp.goto(url, wait_until="domcontentloaded")
            mp.wait_for_selector('#cardgrid [data-card="TX"]', timeout=12000)
            time.sleep(1.5)
            assert not mp.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Mobile 390px overflow"
            mp.screenshot(path=str(out_dir / f"det_{mode}_mobile.png"), full_page=False)

            assert not errors, f"Page JS errors detected: {errors}"
            assert not console_errors, f"Console errors detected: {console_errors}"
            print(
                f"[deterministic:{mode}] PASS | scan_calls={scan_counter['n']} | finmind_calls={len(finmind_calls)} "
                f"| translate_calls={len(translate_calls)} | relay_reqs={len(relay_requests)} | 0 errors | desktop+mobile OK"
            )
            browser.close()
    finally:
        httpd.shutdown()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", default=str(ROOT / "test-results" / "screenshots"))
    args = ap.parse_args()
    out_dir = Path(args.out_dir)
    with tempfile.TemporaryDirectory() as td:
        tmp_path = Path(td)
        for mode in ("private", "public"):
            verify_mode(mode, out_dir, tmp_path)


if __name__ == "__main__":
    main()
