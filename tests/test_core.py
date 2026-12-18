"""Core unit & privacy-isolation tests for Taiwan Stock Dashboard."""
from __future__ import annotations

import datetime as dt
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import build  # noqa: E402
import snapshot_fetcher as sf  # noqa: E402


def test_near_contract_rollover():
    before = dt.datetime(2026, 12, 16, 13, 29, tzinfo=sf.TZ_TP)
    after = dt.datetime(2026, 12, 16, 13, 31, tzinfo=sf.TZ_TP)
    c_before = sf.near_contract(before)
    c_after = sf.near_contract(after)
    assert c_before["ym"] == "202612" and c_before["taifexCode"] == "L" and c_before["tvMonth"] == "Z"
    assert c_after["ym"] == "202701" and c_after["taifexCode"] == "A" and c_after["tvMonth"] == "F"
    assert c_after["expiry"] == "2027-01-20"


def test_default_night_map_matches_taifex_rules():
    assert "2330" in sf.DEFAULT_NIGHT_MAP and sf.DEFAULT_NIGHT_MAP["2330"]["fut"] == "CDF"
    assert "0050" in sf.DEFAULT_NIGHT_MAP and sf.DEFAULT_NIGHT_MAP["0050"]["fut"] == "NYF"
    assert "2303" in sf.DEFAULT_NIGHT_MAP and sf.DEFAULT_NIGHT_MAP["2303"]["fut"] == "CCF"
    for non_night in ("2454", "3037", "5274", "2317", "0052", "00935", "00631L", "00685L", "00981A", "00403A", "00642U", "00632R"):
        assert non_night not in sf.DEFAULT_NIGHT_MAP


def test_frontend_files_present_and_valid():
    for name in ("template.html", "styles.css", "app.js"):
        p = ROOT / "frontend" / name
        assert p.exists() and p.stat().st_size > 200
    js = (ROOT / "frontend" / "app.js").read_text(encoding="utf-8")
    assert "patchCardsInPlace" in js
    assert "cache: 'no-store'" in js or 'cache:"no-store"' in js or "no-store" in js
    assert "nearContract" in js
    assert "enableScenarioLock" in js
    # No login/register UI
    assert not re.search(r"登入|註冊帳號|sign\s*in|sign\s*up", js, re.I)


def test_private_and_public_privacy_isolation(tmp_path):
    snap = build.load_base_snap()
    priv_path = build.build_target("private", snap, out_path=tmp_path / "private.html")
    priv_html = priv_path.read_text(encoding="utf-8")
    assert "43755" in priv_html and "11.15" in priv_html
    assert '"mode": "private"' in priv_html

    pub_path = build.build_target("public", snap, out_path=tmp_path / "public.html")
    pub_html = pub_path.read_text(encoding="utf-8")
    build.assert_public_privacy(pub_html)
    assert '"mode": "public"' in pub_html
    assert '"defaultPortfolio": null' in pub_html
    assert "即時推估" in pub_html
