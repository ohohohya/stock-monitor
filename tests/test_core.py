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

    pub_path = build.build_target("public", snap, out_path=tmp_path / "public.html")
    pub_html = pub_path.read_text(encoding="utf-8")
    build.assert_public_privacy(pub_html)
    assert '"mode": "public"' in pub_html
    assert '"defaultPortfolio": null' in pub_html
    assert "即時推估" in pub_html
