"""P0 Core unit, trading calendar, MA60 sanity, and privacy-isolation tests."""
from __future__ import annotations

import datetime as dt
import json
import re
import subprocess
import sys
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import build  # noqa: E402
import snapshot_fetcher as sf  # noqa: E402


class _FakeResp:
    def __init__(self, obj):
        self._bytes = json.dumps(obj, ensure_ascii=False).encode("utf-8")

    def read(self) -> bytes:
        return self._bytes

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_parse_twse_holiday_schedule_and_trading_day():
    raw_rows = [
        ["2026-01-01", "中華民國開國紀念日", "依規定放假1日。"],
        ["2026-01-02", "國曆新年開始交易日", "國曆新年開始交易。"],
        ["2026-02-12", "市場無交易，僅辦理結算交割作業", ""],
        ["2026-02-18", "農曆除夕及春節", "放假"],
        ["2026-02-23", "農曆春節後開始交易日", "開始交易"],
    ]
    holidays = sf.parse_twse_holiday_schedule(raw_rows)
    assert holidays == {
        "2026-01-01": "中華民國開國紀念日",
        "2026-02-12": "市場無交易，僅辦理結算交割作業",
        "2026-02-18": "農曆除夕及春節",
    }
    cal = {
        "coveredYears": [2026],
        "holidays": holidays,
        "adHocClosures": {"2026-07-15": "颱風臨時休市"},
        "specialTradingDays": {"2026-02-21": "補班特殊交易"},
    }
    assert sf.is_trading_day("2026-01-02", cal) is True
    assert sf.is_trading_day("2026-01-01", cal) is False
    assert sf.is_trading_day("2026-07-15", cal) is False
    assert sf.is_trading_day("2026-02-21", cal) is True
    assert sf.is_trading_day("2026-02-22", cal) is False
    assert sf.is_trading_day("2028-01-03", cal) is None


def test_near_contract_rollover_and_holiday_deferral():
    cal = {
        "coveredYears": [2026, 2027],
        "holidays": {
            "2026-02-18": "農曆春節",
            "2026-02-19": "農曆春節",
            "2026-02-20": "農曆春節補假",
        },
        "adHocClosures": {},
        "specialTradingDays": {},
    }
    before = dt.datetime(2026, 12, 16, 13, 29, tzinfo=sf.TZ_TP)
    after = dt.datetime(2026, 12, 16, 13, 31, tzinfo=sf.TZ_TP)
    c_before = sf.near_contract(before, cal)
    c_after = sf.near_contract(after, cal)
    assert c_before["ym"] == "202612" and c_before["taifexCode"] == "L" and c_before["tvMonth"] == "Z"
    assert c_after["ym"] == "202701" and c_after["taifexCode"] == "A" and c_after["tvMonth"] == "F"
    assert c_after["expiry"] == "2027-01-20"

    c_feb = sf.near_contract(dt.datetime(2026, 2, 22, 10, 0, tzinfo=sf.TZ_TP), cal)
    assert c_feb["ym"] == "202602" and c_feb["expiry"] == "2026-02-23"


def test_official_2027_calendar_dates_and_start_last_day_guard():
    cal = json.loads((ROOT / "data" / "tw_calendar.json").read_text(encoding="utf-8"))
    assert 2027 in cal["coveredYears"]
    assert sf.is_trading_day("2027-01-04", cal) is True
    assert sf.is_trading_day("2027-02-01", cal) is True
    assert sf.is_trading_day("2027-02-02", cal) is False
    assert sf.is_trading_day("2027-02-03", cal) is False
    assert sf.is_trading_day("2027-02-11", cal) is True
    parsed = sf.parse_twse_holiday_schedule([
        ["2027-02-01", "農曆春節前最後交易日", "農曆春節前最後交易。2月2日及2月3日市場無交易，僅辦理結算交割作業。"],
        ["2027-02-02", "市場無交易，僅辦理結算交割作業。", ""],
        ["2027-02-03", "市場無交易，僅辦理結算交割作業。", ""],
        ["2027-02-11", "農曆春節後開始交易日", "農曆春節後開始交易。"],
    ])
    assert "2027-02-01" not in parsed
    assert "2027-02-11" not in parsed
    assert "2027-02-02" in parsed and "2027-02-03" in parsed


def test_three_way_near_contract_consistency():
    cal = json.loads((ROOT / "data" / "tw_calendar.json").read_text(encoding="utf-8"))
    typhoon_cal = {**cal, "adHocClosures": {"2026-07-15": "颱風臨時休市"}}
    cases = [
        ("2026-02-18T10:00:00+08:00", cal, "202602", "2026-02-23", "B", True),
        ("2027-09-15T10:00:00+08:00", cal, "202709", "2027-09-16", "I", True),
        ("2026-07-15T10:00:00+08:00", typhoon_cal, "202607", "2026-07-16", "G", True),
        ("2026-12-16T13:31:00+08:00", cal, "202701", "2027-01-20", "A", True),
        ("2029-05-10T10:00:00+08:00", cal, "202905", "2029-05-16", "E", False),
    ]
    js_script = """
import { createRequire } from 'node:module';
import { nearContract as wkNear } from './worker/worker.js';
const require = createRequire(import.meta.url);
const FC = require('./frontend/finance_core.js');
const payload = JSON.parse(process.argv[1]);
const out = payload.map(({ ms, cal }) => ({ fc: FC.nearContract(ms, cal), wk: wkNear(ms, cal) }));
console.log(JSON.stringify(out));
"""
    js_payload = json.dumps([
        {"ms": int(dt.datetime.fromisoformat(iso).timestamp() * 1000), "cal": c}
        for iso, c, *_ in cases
    ])
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", js_script, js_payload],
        cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", check=True,
    )
    js_results = json.loads(proc.stdout)
    for (iso, c, exp_ym, exp_date, exp_code, exp_conf), js_res in zip(cases, js_results):
        py_res = sf.near_contract(dt.datetime.fromisoformat(iso), c)
        for name, res in [("snapshot_fetcher.py", py_res), ("finance_core.js", js_res["fc"]), ("worker.js", js_res["wk"])]:
            assert res["ym"] == exp_ym, f"{name} {iso} ym={res['ym']}"
            assert res["expiry"] == exp_date, f"{name} {iso} expiry={res['expiry']}"
            assert res["taifexCode"] == exp_code, f"{name} {iso} code={res['taifexCode']}"
            assert res["calendarConfirmed"] is exp_conf, f"{name} {iso} conf={res['calendarConfirmed']}"
            assert res["expiryStatus"] == ("confirmed" if exp_conf else "unconfirmed")


def test_tpex_5m_fallback_never_fabricates_ohlc():
    cnyes_fail = RuntimeError("Cnyes down")
    twse_mis_ticks = {"ohlcArray": [{"t": "1797556200000", "c": "298.5", "s": "1200"}]}

    def _fake_urlopen(req, timeout=8):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        if "cnyes.com" in url:
            raise cnyes_fail
        if "getChartOhlcStatis.jsp" in url:
            return _FakeResp(twse_mis_ticks)
        raise AssertionError(f"Unexpected URL: {url}")

    with mock.patch("urllib.request.urlopen", side_effect=_fake_urlopen):
        res = sf._fetch_tpex_5m("2026-12-18T13:35:00+08:00")
        assert res is not None
        assert res["ohlcMode"] == "close-only"
        assert res["completeness"] == "close-only"
        bar = res["bars"][0]
        assert bar[1] is None and bar[2] is None and bar[3] is None and bar[4] == 298.5


def test_default_night_map_matches_taifex_rules():
    assert "2330" in sf.DEFAULT_NIGHT_MAP and sf.DEFAULT_NIGHT_MAP["2330"]["fut"] == "CDF"
    assert "0050" in sf.DEFAULT_NIGHT_MAP and sf.DEFAULT_NIGHT_MAP["0050"]["fut"] == "NYF"
    assert "2303" in sf.DEFAULT_NIGHT_MAP and sf.DEFAULT_NIGHT_MAP["2303"]["fut"] == "CCF"
    for non_night in ("2454", "3037", "5274", "2317", "0052", "00935", "00631L", "00685L", "00981A", "00403A", "00642U", "00632R"):
        assert non_night not in sf.DEFAULT_NIGHT_MAP


def test_frontend_files_present_and_valid():
    for name in ("template.html", "styles.css", "finance_core.js", "app.js"):
        p = ROOT / "frontend" / name
        assert p.exists() and p.stat().st_size > 200
    js = (ROOT / "frontend" / "app.js").read_text(encoding="utf-8")
    core = (ROOT / "frontend" / "finance_core.js").read_text(encoding="utf-8")
    assert "patchCardsInPlace" in js
    assert "no-store" in js
    assert "SMA50" not in js and "q.SMA50" not in core
    assert "nearContract" in js and "classifyFreshness" in core
    assert not re.search(r"登入|註冊帳號|sign\s*in|sign\s*up", js, re.I)


def test_private_and_public_privacy_isolation(tmp_path):
    snap = build.load_base_snap()
    if "0050" in snap.get("cards", {}):
        snap["cards"]["0050"]["quote"] = {"close": 91.25, "update_time": 1797559200}

    sample_priv = {"holdings": [{"code": "0050", "shares": 43755, "cost": 80.0, "hedge": False, "breakeven": 11.15}], "cash": 50000, "targetExposurePct": [75, 85]}
    priv_path = build.build_target("private", snap, out_path=tmp_path / "private.html", portfolio_override=sample_priv)
    priv_html = priv_path.read_text(encoding="utf-8")
    assert "43755" in priv_html and "11.15" in priv_html
    assert '"mode": "private"' in priv_html
    assert '"enablePaperTrader": true' in priv_html and "巴肥特" in priv_html
    assert "tw-stock-paper-trader-private-v1" in priv_html

    pub_path = build.build_target("public", snap, out_path=tmp_path / "public.html")
    pub_html = pub_path.read_text(encoding="utf-8")
    build.assert_public_privacy(pub_html)
    assert '"mode": "public"' in pub_html
    assert '"defaultPortfolio": null' in pub_html
    assert '"enablePaperTrader": true' in pub_html and "巴肥特" in pub_html
    assert "tw-stock-paper-trader-public-v1" in pub_html
    assert "tw-stock-paper-trader-private" not in pub_html
    assert "即時推估" in pub_html


def test_refresh_snap_metadata_partial_failure_and_no_old_overwrite():
    snap = build.load_base_snap()
    newer_ts = int(dt.datetime(2026, 12, 18, 13, 30, tzinfo=build.TZ_TP).timestamp())
    older_ts = int(dt.datetime(2026, 12, 17, 13, 30, tzinfo=build.TZ_TP).timestamp())
    if "2330" in snap.get("cards", {}):
        snap["cards"]["2330"]["quote"] = {"close": 2135.0, "update_time": newer_ts}
    snap.setdefault("sourceMeta", {})["margin"] = {
        "source": "證交所融資餘額與維持率 MI_MARGN",
        "status": "ok",
        "dataDate": "2026-12-17",
        "lastSuccessAt": "2026-12-17T20:00:00+08:00",
    }
    cal_ok = {"source": "TWSE 官方休市行事曆", "status": "success", "coveredYears": [2025, 2026, 2027], "holidays": {}, "lastSuccessfulFetch": "2026-12-18T10:00:00+08:00"}
    with (
        mock.patch.object(build, "expected_spot_date", return_value="2026-12-18"),
        mock.patch.object(build, "fetch_tw_trading_calendar", return_value=cal_ok),
        mock.patch.object(build, "fetch_directory", return_value=[["2330", "台積電", "twse"]]),
        mock.patch.object(build, "fetch_etf_nav", return_value={"0050": {"nav": 90.1, "date": "2026-12-18", "time": "13:30:00", "premiumFile": -0.1}}),
        mock.patch.object(build, "fetch_twse_t86", side_effect=RuntimeError("HTTP 402 Quota")),
        mock.patch.object(build, "fetch_bfi82u", side_effect=RuntimeError("HTTP 429 Rate Limit")),
        mock.patch.object(build, "fetch_twse_market_stats", side_effect=TimeoutError("timeout")),
        mock.patch.object(build, "fetch_taifex_foreign_oi", return_value=None),
        mock.patch.object(build, "rebuild_sector_exact_20d", return_value=(None, None, {}, {}, {})),
        mock.patch.object(build, "fetch_index_fx_daily_bars", return_value={}),
        mock.patch.object(build, "fetch_intraday_5m", return_value={}),
        mock.patch.object(build, "fetch_tv_batch", return_value={"TWSE:2330": {"close": 2090.0, "update_time": older_ts}}),
        mock.patch.object(build, "fetch_taifex_tx_day", return_value=None),
        mock.patch.object(build, "fetch_twse_margin", side_effect=RuntimeError("HTTP 500 Internal Error")),
        mock.patch.object(build, "fetch_cnn_fg", return_value=None),
        mock.patch.object(build, "fetch_flash_snapshot", return_value={"jin": [], "fj": []}),
        mock.patch.object(build, "fetch_etf_details", return_value={}),
        mock.patch.object(build, "fetch_twse_qfiis", return_value=None),
        mock.patch.object(build, "fetch_twse_exdiv", return_value={}),
        mock.patch.object(build, "fetch_watch_news", return_value={}),
        mock.patch.object(build, "fetch_night_prev", return_value=None),
    ):
        out = build.refresh_snap(snap)

    assert out["builtAt"] <= out["buildCompletedAt"]
    assert out["buildStatus"] == "partial"
    meta = out["sourceMeta"]
    assert meta["etfNav"]["status"] == "ok" and meta["etfNav"]["dataDate"] == "2026-12-18"
    assert meta["etfNav"]["marketTimestamp"] is None  # no fabricated timestamp when date-only
    assert meta["twseT86"]["status"] == "error" and "402" in meta["twseT86"]["error"]
    assert meta["bfi82u"]["status"] == "error" and "429" in meta["bfi82u"]["error"]
    assert meta["margin"]["status"] == "error"
    assert meta["margin"]["lastSuccessAt"] == "2026-12-17T20:00:00+08:00"
    assert meta["foreignOi"]["status"] == "unavailable"
    # Older TV quote (2026-12-17, 2090) MUST NOT overwrite newer quote (2026-12-18, 2135)
    if "2330" in out.get("cards", {}):
        assert out["cards"]["2330"]["quote"]["close"] == 2135.0


def test_refresh_snap_interrupted_leaves_build_incomplete():
    snap = build.load_base_snap()
    snap["buildCompletedAt"] = "2026-12-17T20:00:00+08:00"
    with mock.patch.object(build, "fetch_tw_trading_calendar", side_effect=RuntimeError("Build aborted")):
        try:
            build.refresh_snap(snap)
            raise AssertionError("Expected RuntimeError")
        except RuntimeError:
            pass
    assert snap["buildCompletedAt"] is None
    assert snap["buildStatus"] == "in_progress"


def test_fetch_taifex_foreign_oi_30d_history_and_lunar_new_year():
    cal = json.loads((ROOT / "data" / "tw_calendar.json").read_text(encoding="utf-8"))
    # 2026-02-12..2026-02-22 is Lunar New Year (11-day break); last trading day before it is 2026-02-11
    captured_bodies: list[str] = []
    csv_text = (
        "日期,商品名稱,身份別,多方交易口數,多方交易契約金額,空方交易口數,空方交易契約金額,"
        "多空交易口數淨額,多空交易契約金額淨額,多方未平倉口數,多方未平倉契約金額,空方未平倉口數,空方未平倉契約金額,多空未平倉口數淨額\n"
        "2026/02/09,臺股期貨,外資及陸資,1,1,1,1,0,0,10,10,20,20,-31000\n"
        "2026/02/10,臺股期貨,外資及陸資,1,1,1,1,0,0,10,10,20,20,-32000\n"
        "2026/02/11,臺股期貨,外資及陸資,1,1,1,1,0,0,10,10,20,20,-33500\n"
    )

    class _RawResp:
        def __init__(self, b: bytes):
            self._b = b

        def read(self) -> bytes:
            return self._b

    def _fake_urlopen(req, timeout=12):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        if "futContractsDateDown" in url:
            body = req.data.decode("utf-8")
            captured_bodies.append(body)
            return _RawResp(csv_text.encode("cp950"))
        if "openapi.taifex.com.tw" in url:
            return _FakeResp([])
        raise AssertionError(f"Unexpected URL: {url}")

    with mock.patch("urllib.request.urlopen", side_effect=_fake_urlopen):
        res = sf.fetch_taifex_foreign_oi(cal=cal, today=dt.date(2026, 2, 20))

    assert res is not None
    assert res["date"] == "2026-02-11" and res["net"] == -33500
    assert [r["date"] for r in res["history"]] == ["2026-02-09", "2026-02-10", "2026-02-11"]
    # First query skipped holidays directly to 2026/02/11 with 30-day window starting 2026/01/12
    assert len(captured_bodies) == 1
    assert "queryEndDate=2026%2F02%2F11" in captured_bodies[0]
    assert "queryStartDate=2026%2F01%2F12" in captured_bodies[0]


def test_fetch_night_prev_keeps_22_nights_and_backward_compat():
    nc = {"ym": "202701", "y": 2027, "m": 1, "taifexCode": "A", "tvMonth": "F", "expiry": "2027-01-20"}
    base_d = dt.date(2026, 11, 16)
    lines = ["交易日期,契約,到期月份(週別),開盤價,最高價,最低價,收盤價,漲跌價,漲跌%,成交量,結算價,未沖銷契約數,最後最佳買價,最後最佳賣價,歷史最高價,歷史最低價,是否因訊息面暫停交易,交易時段"]
    trading_days = []
    cur = base_d
    while len(trading_days) < 25:
        if cur.weekday() < 5:
            trading_days.append(cur)
        cur += dt.timedelta(days=1)
    for idx, d in enumerate(trading_days):
        ds = d.strftime("%Y/%m/%d")
        # Rollover from 202612 to 202701 on the last 3 nights
        contract = "202701" if idx >= 22 else "202612"
        vol = 50000 + idx * 100
        close = 38000 + idx * 10
        lines.append(f"{ds},TX,{contract},{close-20},{close+30},{close-40},{close},10,0.03%,{vol},{close},90000,0,0,0,0,,盤後")
        if contract == "202701":
            lines.append(f"{ds},TX,{contract},{close-10},{close+20},{close-20},{close},10,0.03%,100000,{close},95000,0,0,0,0,,一般")
    csv_bytes = "\n".join(lines).encode("ms950")

    class _RawResp:
        def read(self) -> bytes:
            return csv_bytes

    with mock.patch("urllib.request.urlopen", return_value=_RawResp()):
        res = sf.fetch_night_prev(nc=nc, now=dt.datetime(2026, 12, 19, 8, 0, tzinfo=sf.TZ_TP))

    assert "TX" in res
    tx = res["TX"]
    assert len(tx["after"]) == 22
    assert len(tx["history"]) == 22
    assert tx["after"][-1]["contract"] == "202701"
    assert tx["after"][-1]["volume"] == 50000 + 24 * 100
    assert tx["history"][-1]["vol"] == 50000 + 24 * 100
    assert tx["history"][-1]["close"] == 38000 + 24 * 10
    assert len(tx["position"]) == 3


def test_fetch_index_fx_tpex_volume_populated():
    def _fake_urlopen(req, timeout=8):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        if "tradingIndex" in url:
            return _FakeResp({
                "stat": "ok",
                "tables": [{"data": [["115/12/17", "800,123", "150,000,000", "900,000", 303.62, 1.2],
                                     ["115/12/18", "936,303", "190,009,954", "980,678", 300.16, -3.46]]}],
            })
        if "tpex_index" in url:
            return _FakeResp([
                {"Date": "20261217", "Open": "302.0", "High": "305.0", "Low": "301.0", "Close": "303.62"},
                {"Date": "20261218", "Open": "306.4", "High": "312.25", "Low": "296.4", "Close": "300.16"},
            ])
        raise RuntimeError("skip other endpoints")

    with mock.patch("urllib.request.urlopen", side_effect=_fake_urlopen):
        out = sf.fetch_index_fx_daily_bars()

    assert "TPEX" in out
    assert out["TPEX"][-1] == ["2026-12-18", 306.4, 312.25, 296.4, 300.16, 936303000]
    assert out["TPEX"][-2][5] == 800123000


def test_refresh_snap_gapless_merges_tx_protection_dynamic_tpex_and_stale():
    cal = json.loads((ROOT / "data" / "tw_calendar.json").read_text(encoding="utf-8"))
    snap = build.load_base_snap()
    snap["foreignOi"] = [{"date": "2026-12-14", "net": -91932}, {"date": "2026-12-15", "net": -93429}]
    snap["instTotal"] = [["2026-12-14", 459.58], ["2026-12-15", -596.85]]
    snap["cards"]["2330"]["inst"] = [["2026-12-11", -7111, 70, -250], ["2026-12-14", 2186, -233, 1335]]
    snap["cards"]["6488"] = {"bars": [], "quote": None}
    snap["etf"]["0050"]["aumYi"] = 23353.3456

    captured_tv_syms: list[str] = []
    captured_5m_tpex: list[set[str]] = []

    def _fake_bfi82u(date_ymd=None):
        table = {
            None: {"date": "2026-12-18", "foreignYi": 207.7, "trustYi": -10.8, "dealerYi": 17.8, "totalYi": 214.7},
            "20261216": {"date": "2026-12-16", "foreignYi": 10.0, "trustYi": 5.0, "dealerYi": 2.0, "totalYi": 17.0},
            "20261217": {"date": "2026-12-17", "foreignYi": -20.0, "trustYi": 8.0, "dealerYi": -3.0, "totalYi": -15.0},
        }
        return table.get(date_ymd)

    def _fake_tv(syms):
        captured_tv_syms.extend(syms)
        return {}

    def _fake_5m(codes, tpex_codes=None):
        captured_5m_tpex.append(set(tpex_codes or ()))
        return {"TAIEX": {"bars": [[int(dt.datetime(2026, 12, 18, 13, 30, tzinfo=sf.TZ_TP).timestamp()), 1, 2, 1, 2, 100]]}}

    day_inst = {
        "2026-12-15": {"2330": [100, 10, 5]},
        "2026-12-16": {"2330": [200, 20, 6]},
        "2026-12-17": {"2330": [300, 30, 7]},
        "2026-12-18": {"2330": [400, 40, 8]},
    }
    tx_8col = ["2026-12-18", 38500, 38800, 38400, 38757, 88888, 38750, "202701"]

    with (
        mock.patch.object(build, "fetch_tw_trading_calendar", return_value=cal),
        mock.patch.object(build, "fetch_directory", return_value=[["2330", "台積電", "twse"], ["6488", "環球晶", "tpex"]]),
        mock.patch.object(build, "fetch_etf_nav", return_value={"0050": {"nav": 90.19, "date": "2026-12-18", "time": "17:09", "premiumFile": -0.21}}),
        # T86 runs BEFORE rebuild_sector_exact_20d with 12-18: must NOT swallow 12-15..12-17
        mock.patch.object(build, "fetch_twse_t86", return_value={"date": "2026-12-18", "map": {"2330": [400, 40, 8]}}),
        mock.patch.object(build, "fetch_bfi82u", side_effect=_fake_bfi82u),
        mock.patch.object(build, "fetch_twse_market_stats", return_value=[{"title": "115年12月18日 大盤統計資訊", "date": "2026-12-18", "fields": [], "data": [["x"]]}]),
        # Deliberately stale foreignOi (12-17) to verify auto-stale marking + history merge
        mock.patch.object(build, "fetch_taifex_foreign_oi", return_value={
            "date": "2026-12-17", "net": -101935,
            "history": [{"date": "2026-12-16", "net": -98000}, {"date": "2026-12-17", "net": -101935}],
        }),
        mock.patch.object(build, "rebuild_sector_exact_20d", return_value=({"latestDate": "2026-12-18"}, None, {}, day_inst, {})),
        mock.patch.object(build, "fetch_twse_close_all", return_value=None),
        mock.patch.object(build, "fetch_index_fx_daily_bars", return_value={"TX": [tx_8col]}),
        mock.patch.object(build, "fetch_intraday_5m", side_effect=_fake_5m),
        mock.patch.object(build, "fetch_tv_batch", side_effect=_fake_tv),
        mock.patch.object(build, "fetch_taifex_tx_day", return_value={
            "date": "2026-12-18", "open": 38500, "high": 38800, "low": 38400, "close": 38757,
            "volume": 199999, "update_time": int(dt.datetime(2026, 12, 18, 13, 45, tzinfo=sf.TZ_TP).timestamp()),
        }),
        mock.patch.object(build, "fetch_twse_margin", return_value={"date": "2026-12-18", "balanceYi": 4220.0}),
        mock.patch.object(build, "fetch_cnn_fg", return_value={"score": 40.4, "rating": "fear", "timestamp": "2026-12-18T23:59:51+00:00"}),
        mock.patch.object(build, "fetch_flash_snapshot", return_value={"at": "2026-12-19 10:00", "jin": [{"time": "2026-12-19 09:55:00", "content": "x"}], "fj": []}),
        mock.patch.object(build, "fetch_etf_details", return_value={"0050": {"holdingsDate": "2026-12-18", "aumYi": 23353.3456}}),
        mock.patch.object(build, "fetch_twse_qfiis", return_value=None),
        mock.patch.object(build, "fetch_twse_exdiv", return_value={}),
        mock.patch.object(build, "fetch_watch_news", return_value={"2330": [{"title": "t", "date": "2026-12-18 17:12:00"}]}),
        mock.patch.object(build, "fetch_night_prev", return_value={"TX": {"after": [{"date": "2026-12-18", "close": 39571, "volume": 90000}], "position": [], "history": []}}),
    ):
        out = build.refresh_snap(snap, now=dt.datetime(2026, 12, 19, 12, 0, tzinfo=sf.TZ_TP))

    # 1. Gapless merges
    assert [r["date"] for r in out["foreignOi"][-4:]] == ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"]
    assert all("history" not in r for r in out["foreignOi"])
    assert [r[0] for r in out["instTotal"][-5:]] == ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
    assert [r[0] for r in out["cards"]["2330"]["inst"][-5:]] == ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
    # 2. TX 8-col pure day bar NOT overwritten by MIS CTotalVolume 199999
    tx_18 = [b for b in out["cards"]["TX"]["bars"] if b[0] == "2026-12-18"][0]
    assert len(tx_18) == 8 and tx_18[5] == 88888
    # 3. Dynamic TPEX detection from directory
    assert "TPEX:6488" in captured_tv_syms
    assert captured_5m_tpex == [{"6488"}]
    # 4. Real sourceMeta dates + aumYi rounded to 2 decimals + stale downgrade
    meta = out["sourceMeta"]
    assert meta["marketStats"]["dataDate"] == "2026-12-18"
    assert meta["etfDetails"]["dataDate"] == "2026-12-18"
    assert meta["nightPrev"]["dataDate"] == "2026-12-18"
    assert meta["watchNews"]["dataDate"] == "2026-12-18"
    assert meta["intraday5m"]["dataDate"] == "2026-12-18"
    assert out["etf"]["0050"]["aumYi"] == 23353.35
    assert meta["foreignOi"]["status"] == "stale"
    assert out["buildStatus"] == "partial"


def test_assert_snap_contract_pass_stale_gap_and_offline(tmp_path):
    import assert_snap_contract as asc

    cal = json.loads((ROOT / "data" / "tw_calendar.json").read_text(encoding="utf-8"))
    dates5 = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
    snap = build.load_base_snap()
    snap["cards"]["TAIEX"]["bars"] = [[d, 38000, 38500, 37900, 38437.38, 1000000] for d in dates5]
    snap["cards"]["TX"]["bars"] = [[d, 38500, 38800, 38400, 38757, 88000, 38750, "202701"] for d in dates5]
    snap["cards"]["2330"]["inst"] = [[d, 100, 10, 5] for d in dates5]
    snap["instDetail"] = {"date": "2026-12-18", "foreignYi": 207.7, "trustYi": -10.8, "dealerYi": 17.8, "totalYi": 214.7}
    snap["instTotal"] = [[d, 100.0] for d in dates5]
    snap["foreignOi"] = [{"date": d, "net": -100000 - i * 1000} for i, d in enumerate(dates5)]
    snap["sector"]["latestDate"] = "2026-12-18"

    pub_html_path = build.build_target("public", snap, out_path=tmp_path / "pub_ok.html")
    # 1. Weekend pass via CLI
    rc_ok = asc.main(["--html", str(pub_html_path), "--now", "2026-12-19T12:00:00+08:00"])
    assert rc_ok == 0

    # 2. Stale foreignOi (12-17 vs expected 12-18) blocked
    snap_stale = json.loads(json.dumps(snap))
    snap_stale["foreignOi"] = snap_stale["foreignOi"][:-1]
    res_stale = asc.validate_snap_contract(snap_stale, cal=cal, now=dt.datetime(2026, 12, 19, 12, 0, tzinfo=sf.TZ_TP))
    assert not res_stale["ok"]
    assert any("foreignOi=2026-12-17" in e for e in res_stale["errors"])

    # 3. Gap in 2330.inst (missing 2026-12-16) blocked
    snap_gap = json.loads(json.dumps(snap))
    snap_gap["cards"]["2330"]["inst"] = [r for r in snap_gap["cards"]["2330"]["inst"] if r[0] != "2026-12-16"]
    res_gap = asc.validate_snap_contract(snap_gap, cal=cal, now=dt.datetime(2026, 12, 19, 12, 0, tzinfo=sf.TZ_TP))
    assert not res_gap["ok"]
    assert any("2330.inst: trading-day gap" in e for e in res_gap["errors"])

    # 4. Partial publish window (15:15 TPE on trading day): TAIEX/TX on 12-18, others on 12-17 -> PASS with warning
    snap_mid = json.loads(json.dumps(snap))
    snap_mid["instDetail"]["date"] = "2026-12-17"
    snap_mid["foreignOi"] = snap_mid["foreignOi"][:-1]
    snap_mid["sector"]["latestDate"] = "2026-12-17"
    res_mid = asc.validate_snap_contract(snap_mid, cal=cal, now=dt.datetime(2026, 12, 18, 15, 15, tzinfo=sf.TZ_TP))
    assert res_mid["ok"] and res_mid["warnings"]

    # 5. Offline base_snap relaxed mode
    rc_off = asc.main(["--snap", str(ROOT / "data" / "base_snap.json"), "--offline-base"])
    assert rc_off == 0
