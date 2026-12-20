"""Playwright end-to-end verification for Private and Public builds."""
from __future__ import annotations

import argparse, datetime as dt, functools, http.server, json, re, socketserver, sys, threading, time, urllib.parse
from pathlib import Path
from playwright.sync_api import sync_playwright

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
TZ_TP = dt.timezone(dt.timedelta(hours=8))
EXPECTED_ORDER = [
    "TAIEX", "TX", "TPEX", "USDTWD", "2330", "2454", "3037", "5274", "2317",
    "0050", "0052", "00935", "00631L", "00685L", "00981A", "00403A", "00642U", "00632R",
]


def expected_last_trading_day(now: dt.datetime | None = None, cutoff_hm: tuple[int, int] = (16, 30)) -> str:
    """Compute the latest expected TWSE post-market trading day from data/tw_calendar.json."""
    cal_path = ROOT / "data" / "tw_calendar.json"
    cal = json.loads(cal_path.read_text(encoding="utf-8")) if cal_path.exists() else {}
    holidays = cal.get("holidays") or {}
    ad_hoc = cal.get("adHocClosures") or {}
    special = cal.get("specialTradingDays") or {}

    def _is_trading(d: dt.date) -> bool:
        ds = d.isoformat()
        if ds in special:
            return True
        if ds in holidays or ds in ad_hoc:
            return False
        return d.weekday() < 5

    tp_now = (now or dt.datetime.now(TZ_TP)).astimezone(TZ_TP)
    cur = tp_now.date()
    if _is_trading(cur) and (tp_now.hour, tp_now.minute) >= cutoff_hm:
        return cur.isoformat()
    cur -= dt.timedelta(days=1)
    for _ in range(30):
        if _is_trading(cur):
            return cur.isoformat()
        cur -= dt.timedelta(days=1)
    return tp_now.date().isoformat()


def serve_dir(directory: Path):
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(directory))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def read_night_snapshot(page) -> dict[str, dict]:
    out = {}
    for code in ("TX", "2330", "0050"):
        back = page.locator(f'[data-card="{code}"] .flip-back')
        out[code] = {
            "flipped": page.locator(f'[data-card="{code}"] .flip-inner.flipped').count() == 1,
            "price": back.locator(".price").inner_text().strip() if back.locator(".price").count() else "",
            "meta": back.locator(".js-night-meta, .tiny").first.inner_text().strip() if back.count() else "",
            "text": back.inner_text().strip() if back.count() else "",
        }
    return out


def verify(mode: str, out_dir: Path, proxy_url: str = "") -> None:
    dist_dir = ROOT / "dist" / mode
    out_dir.mkdir(parents=True, exist_ok=True)
    httpd, port = serve_dir(dist_dir)
    url = f"http://127.0.0.1:{port}/index.html"
    if proxy_url:
        url += "?proxy=" + urllib.parse.quote(proxy_url, safe="")
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-TW")
            page = ctx.new_page()
            errors = []
            console_errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_selector('#cardgrid [data-card="00632R"]', timeout=15000)
            time.sleep(3.5)

            codes = page.eval_on_selector_all("#cardgrid [data-card]", "els => els.map(e => e.dataset.card)")
            assert codes == EXPECTED_ORDER, f"Order mismatch: {codes}"
            overflow = page.evaluate("document.documentElement.scrollWidth > window.innerWidth")
            assert not overflow, "Desktop horizontal overflow detected"

            exp_day = expected_last_trading_day()
            body_text = page.locator("body").inner_text()
            assert "那斯達克指數" in page.locator("#riskgrid").inner_text(), "Missing Nasdaq in risk strip"
            prev_text = page.locator("#prevday").inner_text()
            assert "三大法人買賣超" in prev_text and "融資維持率" in prev_text, "Missing prevday overview"
            assert page.locator("#prevday h3").inner_text().strip() == "前一日市場與籌碼風控總覽", "Unexpected prevday heading text"
            assert "2026-12-14" not in prev_text, f"Stale 2026-12-14 date still in prevday: {prev_text}"
            m_oi = re.search(r"外資台指期未平倉（(202\d-\d{2}-\d{2})）", prev_text)
            assert m_oi and m_oi.group(1) >= exp_day, f"Stale foreignOi date in prevday (expected >= {exp_day}): {prev_text}"
            stale_cnt = page.locator("#prevday .date-stale").count()
            if stale_cnt > 0:
                bg = page.eval_on_selector("#prevday .date-stale", "e => getComputedStyle(e).backgroundColor")
                assert bg == "rgba(0, 0, 0, 0)", f"Stale date must be colored font only (no pill bg), got {bg}"
            assert "未證實" not in page.locator("#flashbody").inner_text(), "Unverified badge still shown"
            flash_txt = page.locator("#flashbody").inner_text()
            m_fl = re.search(r"抓取\s+(202\d-\d{2}-\d{2})", flash_txt)
            assert m_fl and m_fl.group(1) >= exp_day, f"Flash date still stale (expected >= {exp_day}): {flash_txt[:140]}"
            assert page.locator("#flashbody .flashitem").count() >= 1, "No flash items rendered"
            # Verify ETF compare & active ETF changes (dynamic valid date regex, zero tautologies)
            page.click('[data-aux="etf"]')
            page.wait_for_selector("#etfbody table", timeout=5000)
            etf_txt = page.locator("#etfbody").inner_text()
            m_00981 = re.search(r"00981A 主動式成分進出（(202\d-\d{2}-\d{2})", etf_txt)
            m_00403 = re.search(r"00403A 主動式成分進出（(202\d-\d{2}-\d{2})", etf_txt)
            assert m_00981 and m_00981.group(1) >= exp_day, f"00981A active date stale (expected >= {exp_day}): {etf_txt[:400]}"
            assert m_00403 and m_00403.group(1) >= exp_day, f"00403A active date stale (expected >= {exp_day}): {etf_txt[:400]}"
            card2330_txt = page.locator('[data-card="2330"]').inner_text()
            assert "外資/投信" in card2330_txt and "大戶日期" in card2330_txt, f"2330 card missing chip fields: {card2330_txt}"
            wn_txt = page.locator("#watchnews").inner_text()
            assert "2026-12-08" not in wn_txt, f"Stale 2026-12-08 news in watchnews: {wn_txt[:300]}"
            assert "鉅亨網" in wn_txt, f"Expected live Cnyes watchnews: {wn_txt[:300]}"
            page.click('[data-aux="etf"]')
            # Verify data audit summary & relay status
            page.click("#verify-summary")
            page.wait_for_selector("#verifybody h3", timeout=5000)
            vs_txt = page.locator("#verify-summary").inner_text()
            vb_txt = page.locator("#verifybody").inner_text()
            m_vs = re.search(r"(\d+)\s+通過・(\d+)\s+警告・(\d+)\s+未通過", vs_txt)
            assert m_vs, f"Unexpected verify summary format: {vs_txt}"
            n_pass, n_warn, n_fail = int(m_vs.group(1)), int(m_vs.group(2)), int(m_vs.group(3))
            print(f"[{mode}] verify={n_pass} pass / {n_warn} warn / {n_fail} fail | console_errors={len(console_errors)}")
            assert n_pass > 0 and n_fail == 0, f"Unexpected audit counts: {vs_txt}"
            assert "✕ 融資" not in vb_txt, f"False margin failure in verifybody: {vb_txt[:300]}"
            if proxy_url:
                assert "✓ 已連線" in page.locator("#relay-bar").inner_text(), "Relay bar did not show connected"
            page.click("#verify-summary")
            time.sleep(0.2)
            card0050_txt = page.locator('[data-card="0050"]').inner_text()
            assert any(k in card0050_txt for k in ("即時折溢價", "延遲折溢價", "收盤折溢價")), f"Missing ETF premium on 0050: {card0050_txt}"
            card5274 = page.locator('[data-card="5274"]').inner_text()
            assert "法人日期\n暫缺" not in card5274, f"5274 OTC inst still missing: {card5274}"
            # Verify TX front face is synced to current trading day (not stuck on multi-day stale 2026-12-15 snapshot)
            taiex_txt = page.locator('[data-card="TAIEX"]').inner_text()
            tx_txt = page.locator('[data-card="TX"]').inner_text()
            m_td = re.search(r"(202\d-\d{2}-\d{2})", taiex_txt)
            m_xd = re.search(r"(202\d-\d{2}-\d{2})", tx_txt)
            m_tp = re.search(r"\n([\d,]+\.?\d*)\s+[+\-−]", taiex_txt)
            m_xp = re.search(r"\n([\d,]+\.?\d*)\s+[+\-−]", tx_txt)
            assert m_td and m_xd and m_xd.group(1) == m_td.group(1), f"TX front date {m_xd and m_xd.group(1)} != TAIEX date {m_td and m_td.group(1)}"
            taiex_p = float(m_tp.group(1).replace(",", ""))
            tx_p = float(m_xp.group(1).replace(",", ""))
            assert abs(tx_p - taiex_p) / taiex_p < 0.08, f"TX front price {tx_p} diverges wildly from TAIEX {taiex_p}"
            if "期交所日盤" in tx_txt:
                assert "TradingView 特定合約" not in tx_txt.split("點看詳情")[0], "TX front mixed source label"
            page.select_option("#grid-cols", "3")
            page.select_option("#card-scale", "1.12")
            assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Overflow at 3 cols 112%"
            page.select_option("#grid-cols", "auto")
            page.select_option("#card-scale", "1")
            if mode == "private":
                assert "43,755" in body_text and "11.15" in body_text and "00632R" in body_text
            else:
                assert "43,755" not in body_text and "11.15" not in body_text
                assert "登入" not in body_text and "註冊" not in body_text
                assert "即時推估" in page.locator("#scenario").inner_text()

            page.screenshot(path=str(out_dir / f"{mode}_desktop_front.png"), full_page=False)
            page.click('nav.quick [data-nav="sector"]')
            page.wait_for_selector("#tab-sector", state="visible", timeout=5000)
            assert page.locator("#sectorbody svg").count() >= 1, "Sector bubble SVG missing!"
            sec_txt = page.locator("#sectorbody").inner_text()
            m_sd = re.search(r"資料日期\s+(202\d-\d{2}-\d{2})", sec_txt)
            assert m_sd and m_sd.group(1) >= exp_day, f"Sector date still stale (expected >= {exp_day}): {m_sd and m_sd.group(1)}"
            assert "上市＋上櫃 20日精確實算" in sec_txt, f"Missing exact 20d TWSE+TPEX label: {sec_txt[:200]}"
            page.click("#sector-refresh")
            time.sleep(1.5)
            page.screenshot(path=str(out_dir / f"{mode}_desktop_sector.png"), full_page=False)
            page.click('nav.quick [data-nav="cards"]')
            page.wait_for_selector("#tab-cards", state="visible", timeout=5000)

            # Verify unified single day/night flip button stays pinned at exact same position & count==1
            tx_flip = page.locator('[data-card="TX"] [data-flip="TX"]')
            assert tx_flip.count() == 1, f"Expected 1 unified flip button on TX, found {tx_flip.count()}"
            box_before = tx_flip.bounding_box()
            txt_before = tx_flip.inner_text().strip()
            assert "夜盤" in txt_before, f"Unexpected front flip label: {txt_before}"
            tx_flip.click()
            time.sleep(0.7)
            assert tx_flip.count() == 1, "Flip button duplicated after flip"
            box_after = tx_flip.bounding_box()
            txt_after = tx_flip.inner_text().strip()
            assert "日盤" in txt_after, f"Unexpected night flip label: {txt_after}"
            assert abs(box_before["x"] - box_after["x"]) <= 1 and abs(box_before["y"] - box_after["y"]) <= 1, (
                f"Flip button moved: {box_before} -> {box_after}"
            )
            tx_flip.click()
            time.sleep(0.7)

            # Verify K-line & volume chart + auto technical overlays in detail drawer
            page.click('[data-card="TAIEX"] [data-detail="TAIEX"]')
            page.wait_for_selector("#detail-kchart .kchart-canvas", timeout=8000)
            c_box = page.locator("#detail-kchart .kchart-canvas").bounding_box()
            assert c_box and c_box["width"] > 300 and c_box["height"] > 250, f"Invalid kchart canvas box: {c_box}"
            assert page.locator('#detail-kchart [data-ksub="both"]').get_attribute("aria-pressed") == "true", "Default sub-pane should be both (KD+MACD)"
            layers = page.locator('#detail-kchart [data-klayer]')
            assert layers.count() == 4, f"Expected 4 layer toggles, got {layers.count()}"
            for li in range(4):
                assert layers.nth(li).get_attribute("aria-pressed") == "true", f"Layer {li} should default active"
            for tf in ("5m", "15m", "1w", "1d"):
                page.click(f'#detail-kchart [data-ktf="{tf}"]')
                time.sleep(0.25)
            assert page.locator("#detail-kchart .kchart-canvas").count() == 1, "5m/15m/1w/1d canvas missing"
            page.click('#detail-kchart [data-klayer="fib"]')
            time.sleep(0.15)
            assert page.locator('#detail-kchart [data-klayer="fib"]').get_attribute("aria-pressed") == "false"
            page.click('#detail-kchart [data-klayer="fib"]')
            time.sleep(0.15)
            page.click('#detail-kchart [data-ksub="macd"]')
            time.sleep(0.2)
            page.click('#detail-kchart [data-ksub="both"]')
            time.sleep(0.25)
            page.screenshot(path=str(out_dir / f"{mode}_desktop_detail_kline.png"), full_page=False)
            page.click('#drawer [data-close]')
            time.sleep(0.3)

            # Verify TX & TPEX 5m/15m/60m intraday K-line rendering
            for kcode, exp_srcs in (("TX", ("期交所 MIS", "鉅亨網 台指期")), ("TPEX", ("鉅亨網 櫃買", "證交所 MIS"))):
                page.click(f'[data-card="{kcode}"] [data-detail="{kcode}"]')
                page.wait_for_selector("#detail-kchart .kchart-canvas", timeout=8000)
                for tf in ("5m", "15m", "60m"):
                    page.click(f'#detail-kchart [data-ktf="{tf}"]')
                    page.wait_for_selector("#detail-kchart .kchart-canvas", timeout=8000)
                    time.sleep(0.35)
                    assert page.locator("#detail-kchart .kchart-empty").count() == 0, f"{kcode} {tf} rendered empty"
                    ohlc_txt = page.locator("#detail-kchart [data-kohlc]").inner_text()
                    assert any(s in ohlc_txt for s in exp_srcs), f"{kcode} {tf} source mismatch: {ohlc_txt}"
                    if "僅收盤價" in ohlc_txt:
                        assert "開 " not in ohlc_txt and "高 " not in ohlc_txt, f"TPEX close-only rendered fake OHLC: {ohlc_txt}"
                page.click('#drawer [data-close]')
                time.sleep(0.25)

            page.click("#allnight")
            time.sleep(0.8)
            assert page.locator("#cardgrid .flip-inner.flipped").count() == 3
            page.screenshot(path=str(out_dir / f"{mode}_desktop_night_t0.png"), full_page=False)

            t0 = read_night_snapshot(page)
            page.select_option("#interval", "10")
            time.sleep(12.5)
            t1 = read_night_snapshot(page)
            time.sleep(12.5)
            t2 = read_night_snapshot(page)
            assert all(x["flipped"] for x in t1.values()) and all(x["flipped"] for x in t2.values()), "Flip reset!"
            changed_1 = any(t1[k]["text"] != t0[k]["text"] for k in t0)
            changed_2 = any(t2[k]["text"] != t1[k]["text"] for k in t1)
            for sym in ("TX", "2330", "0050"):
                print(f"[{mode}][{sym}] T0={t0[sym]['price']} | {t0[sym]['meta']}")
                print(f"[{mode}][{sym}] T1={t1[sym]['price']} | {t1[sym]['meta']}")
                print(f"[{mode}][{sym}] T2={t2[sym]['price']} | {t2[sym]['meta']}")
            print(f"[{mode}] changed_1={changed_1} changed_2={changed_2} FlashCount={page.locator('#flashbody .flashitem').count()}")
            assert changed_1 and changed_2, "Night back face did not update across 2 consecutive auto-refresh cycles!"
            page.screenshot(path=str(out_dir / f"{mode}_desktop_night_t2.png"), full_page=False)

            # Verify scenario bar red-up / green-down colors
            adv_bg = page.eval_on_selector('[data-scen="adv"]', "e => getComputedStyle(e).backgroundColor")
            pull_bg = page.eval_on_selector('[data-scen="pull"]', "e => getComputedStyle(e).backgroundColor")
            assert adv_bg == "rgb(217, 45, 32)" and pull_bg == "rgb(7, 148, 85)", f"Bad scen colors: {adv_bg}, {pull_bg}"

            # Test dynamic night eligibility (2303 eligible vs 2881 ineligible) and restore
            page.click("#add-stock")
            page.wait_for_selector("#add-search", timeout=10000)
            page.wait_for_function("() => !document.querySelector('#add-results')?.innerText.includes('載入股票目錄中')", timeout=20000)
            page.fill("#add-search", "2303")
            page.wait_for_selector('[data-add="2303"]', timeout=8000)
            page.click('[data-add="2303"]')
            page.wait_for_selector('[data-card="2303"] [data-flip="2303"]', timeout=8000)
            page.click("#add-stock")
            page.wait_for_selector("#add-search", timeout=10000)
            page.fill("#add-search", "2881")
            page.wait_for_selector('[data-add="2881"]', timeout=8000)
            page.click('[data-add="2881"]')
            page.wait_for_selector('[data-card="2881"]', timeout=8000)
            assert page.locator('[data-card="2881"] [data-flip]').count() == 0, "2881 must NOT have night toggle"
            page.click("#add-stock")
            page.wait_for_selector("#add-search", timeout=10000)
            page.fill("#add-search", "2408")
            page.wait_for_selector('[data-add="2408"]', timeout=8000)
            page.click('[data-add="2408"]')
            page.wait_for_selector('[data-card="2408"] .js-front-price', timeout=10000)
            page.wait_for_function("() => !document.querySelector('[data-card=\"2408\"]').innerText.includes('載入中') && !document.querySelector('#full-refresh').disabled", timeout=25000)
            card2408 = page.locator('[data-card="2408"]').inner_text()
            assert "評級暫缺" not in card2408 and "外資/投信\n暫缺" not in card2408, f"2408 still missing indicators/inst: {card2408}"
            page.click("#restore-default")
            time.sleep(0.5)
            restored = page.eval_on_selector_all("#cardgrid [data-card]", "els => els.map(e => e.dataset.card)")
            assert restored == EXPECTED_ORDER, f"Restore failed: {restored}"

            mctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, locale="zh-TW")
            mp = mctx.new_page()
            mp.goto(url, wait_until="domcontentloaded")
            mp.wait_for_selector('#cardgrid [data-card="TX"]', timeout=15000)
            time.sleep(2.5)
            m_over = mp.evaluate("document.documentElement.scrollWidth > window.innerWidth")
            assert not m_over, "Mobile 390px horizontal overflow detected"
            mp.screenshot(path=str(out_dir / f"{mode}_mobile_front.png"), full_page=False)
            mp.click('[data-card="TX"] [data-flip="TX"]')
            time.sleep(0.8)
            mp.screenshot(path=str(out_dir / f"{mode}_mobile_night.png"), full_page=False)
            mp.click('[data-card="TAIEX"] [data-detail="TAIEX"]')
            mp.wait_for_selector("#detail-kchart .kchart-canvas", timeout=8000)
            time.sleep(0.35)
            m_k_over = mp.evaluate("document.documentElement.scrollWidth > window.innerWidth")
            assert not m_k_over, "Mobile 390px horizontal overflow detected in K-line drawer"
            mp.screenshot(path=str(out_dir / f"{mode}_mobile_detail_kline.png"), full_page=False)
            mp.click('#drawer [data-close]')
            time.sleep(0.25)
            assert not errors, f"Page JS errors: {errors}"
            finmind_flood = [c for c in console_errors if "finmindtrade" in c.lower()]
            assert len(finmind_flood) <= 2, f"FinMind console error flood detected: {len(finmind_flood)}"
            browser.close()
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["private", "public"], required=True)
    ap.add_argument("--out-dir", default=str(ROOT / "tests" / "artifacts"))
    ap.add_argument("--proxy-url", default="")
    args = ap.parse_args()
    verify(args.mode, Path(args.out_dir), proxy_url=args.proxy_url)
