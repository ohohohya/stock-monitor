"""Deterministic offline unit & integrity tests for P3-B Walk-Forward backtest."""
from __future__ import annotations

import copy
import datetime as dt
import hashlib
import json
import math
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import model_backtest as mb  # noqa: E402


def _make_synthetic_datasets(n_days: int = 80) -> dict[str, dict]:
    """Build deterministic multi-market synthetic datasets starting 2023-12-01."""
    # Generate weekday dates skipping weekends
    dates: list[str] = []
    d = dt.date(2023, 12, 1)
    while len(dates) < n_days:
        if d.weekday() < 5:
            dates.append(d.isoformat())
        d += dt.timedelta(days=1)

    twse_rows = []
    y2330_rows = []
    sox_rows = []
    tsm_rows = []
    vix_rows = []
    dxy_rows = []
    twd_rows = []
    wti_rows = []
    tnx_rows = []
    inst_rows = []
    oi_rows = []
    tx_rows = []
    cdf_rows = []

    for i, ds in enumerate(dates):
        base_twse = 18000.0 + i * 20.0 + ((i % 5) - 2) * 50.0
        vol_twse = 1000000000 + (i % 7) * 100000000
        twse_rows.append({"date": ds, "close": base_twse, "volumeShares": vol_twse, "turnoverNtd": vol_twse * 50.0})

        # Distinct adjclose to prove unadjusted close is strictly used for adrGap
        c2330 = 600.0 + i * 1.5
        y2330_rows.append({"date": ds, "close": c2330, "adjclose": c2330 * 0.85, "volume": 20000000.0})

        sox_c = 4000.0 + i * 8.0
        sox_rows.append({"date": ds, "close": sox_c, "adjclose": sox_c, "volume": 1000.0})

        tsm_c = 100.0 + i * 0.25
        tsm_rows.append({"date": ds, "close": tsm_c, "adjclose": tsm_c * 0.8, "volume": 5000000.0})

        vix_rows.append({"date": ds, "close": 15.0 + (i % 4) * 0.5, "adjclose": None, "volume": None})
        dxy_rows.append({"date": ds, "close": 103.0 + (i % 3) * 0.2, "adjclose": None, "volume": None})
        twd_rows.append({"date": ds, "close": 31.5 + (i % 3) * 0.05, "adjclose": None, "volume": None})
        wti_rows.append({"date": ds, "close": 72.0 + (i % 5) * 0.3, "adjclose": None, "volume": None})
        tnx_rows.append({"date": ds, "close": 4.10 + (i % 4) * 0.02, "adjclose": None, "volume": None})

        inst_rows.append({"date": ds, "instTotalYi": float((i % 9) - 4) * 50.0})
        oi_rows.append({"date": ds, "netOi": -5000 + (i % 6) * 1000})

        if i >= 1:
            prev_ds = dates[i - 1]
            prev_settle = base_twse - 10.0
            n_close = prev_settle + ((i % 3) - 1) * 40.0
            tx_rows.append({
                "date": ds,
                "prevPosDate": prev_ds,
                "contract": ds[:4] + ds[5:7],
                "nightClose": n_close,
                "nightVolume": 35000,
                "prevSettle": prev_settle,
                "retPct": (n_close / prev_settle - 1.0) * 100.0,
            })
            # CDF night launched only on/after 2024-01-22 (first trading day completed 2024-01-23)
            if ds >= "2024-01-23":
                cdf_rows.append({
                    "date": ds,
                    "prevPosDate": prev_ds,
                    "contract": ds[:4] + ds[5:7],
                    "nightClose": c2330 + 2.0,
                    "nightVolume": 1200,
                    "prevSettle": c2330,
                    "retPct": (2.0 / c2330) * 100.0,
                })

    return {
        "twse_fmtqik": {"rows": twse_rows},
        "yf_2330": {"rows": y2330_rows},
        "yf_sox": {"rows": sox_rows},
        "yf_tsm": {"rows": tsm_rows},
        "yf_vix": {"rows": vix_rows},
        "yf_dxy": {"rows": dxy_rows},
        "yf_twd": {"rows": twd_rows},
        "yf_wti": {"rows": wti_rows},
        "yf_tnx": {"rows": tnx_rows},
        "fm_inst": {"rows": inst_rows},
        "fm_oi": {"rows": oi_rows},
        "fm_tx_night": {"rows": tx_rows},
        "fm_cdf_night": {"rows": cdf_rows},
    }


def test_timezone_dst_and_cutoff_strictness():
    # US EDT (summer: June): 16:00 EDT = 20:00 UTC = 04:00+08:00 next day (< 08:30+08:00)
    us_june_ts, us_june_iso = mb.local_wall_to_utc_ts("2026-06-15", "16:00:00", "America/New_York")
    assert us_june_iso.endswith("-04:00")
    cut_same_ts, _ = mb.taipei_cutoff_ts("2026-06-15", "08:30:00")
    cut_next_ts, _ = mb.taipei_cutoff_ts("2026-06-16", "08:30:00")
    assert us_june_ts > cut_same_ts, "US June 15 close cannot be available at Taipei June 15 08:30"
    assert us_june_ts < cut_next_ts, "US June 15 close MUST be available before Taipei June 16 08:30"

    # US EST (winter: Dec): 16:00 EST = 21:00 UTC = 05:00+08:00 next day (< 08:30+08:00)
    us_dec_ts, us_dec_iso = mb.local_wall_to_utc_ts("2026-12-15", "16:00:00", "America/New_York")
    assert us_dec_iso.endswith("-05:00")
    cut_dec15, _ = mb.taipei_cutoff_ts("2026-12-15", "08:30:00")
    cut_dec16, _ = mb.taipei_cutoff_ts("2026-12-16", "08:30:00")
    assert us_dec_ts > cut_dec15
    assert us_dec_ts < cut_dec16

    # US DST transition 2026: Spring forward 2026-03-08 (2nd Sun Mar), Fall back 2026-11-01 (1st Sun Nov)
    _, pre_spring = mb.local_wall_to_utc_ts("2026-03-06", "16:00:00", "America/New_York")
    _, post_spring = mb.local_wall_to_utc_ts("2026-03-09", "16:00:00", "America/New_York")
    _, pre_fall = mb.local_wall_to_utc_ts("2026-10-30", "16:00:00", "America/New_York")
    _, post_fall = mb.local_wall_to_utc_ts("2026-11-02", "16:00:00", "America/New_York")
    assert pre_spring.endswith("-05:00") and post_spring.endswith("-04:00")
    assert pre_fall.endswith("-04:00") and post_fall.endswith("-05:00")


def test_vol_ratio_prev_adr_gap_and_cdf_unlaunched():
    ds = _make_synthetic_datasets(80)
    obs = mb.build_strict_premarket_dataset(ds)
    assert len(obs) == 80 - 21

    # Check volRatioPrev uses T-1 volume / mean(T-21..T-2), never T volume and never T-2 numerator
    tw_rows = ds["twse_fmtqik"]["rows"]
    sample = obs[10]  # corresponds to index 31 in tw_rows
    idx_tw = 31
    assert sample["targetDate"] == tw_rows[idx_tw]["date"]
    expected_vr = tw_rows[idx_tw - 1]["volumeShares"] / (
        sum(tw_rows[j]["volumeShares"] for j in range(idx_tw - 21, idx_tw - 1)) / 20.0
    )
    assert math.isclose(sample["features"]["volRatioPrev"]["featureValue"], expected_vr, rel_tol=1e-12)

    # Check adrGap strictly uses unadjusted close, NOT adjclose, and T-1 prices
    tsm_prev = ds["yf_tsm"]["rows"][idx_tw - 1]["close"]
    twd_prev = ds["yf_twd"]["rows"][idx_tw - 1]["close"]
    c2330_prev = ds["yf_2330"]["rows"][idx_tw - 1]["close"]
    expected_adr = ((tsm_prev * twd_prev / 5.0) / c2330_prev - 1.0) * 100.0
    assert math.isclose(sample["features"]["adrGap"]["featureValue"], expected_adr, rel_tol=1e-12)

    # Check CDF night before 2024-01-22 is UNAVAILABLE_NOT_LAUNCHED with None (never backfilled)
    pre_cdf = [o for o in obs if o["targetDate"] < "2024-01-22"]
    post_cdf = [o for o in obs if o["targetDate"] >= "2024-01-23"]
    assert pre_cdf and post_cdf
    assert all(
        o["features"]["cdfNight"]["featureValue"] is None
        and o["features"]["cdfNight"]["featureAvailability"] == "UNAVAILABLE_NOT_LAUNCHED"
        for o in pre_cdf
    )
    assert all(
        o["features"]["cdfNight"]["featureValue"] is not None
        and o["features"]["cdfNight"]["featureAvailability"] == "AVAILABLE"
        for o in post_cdf
    )


def test_anti_lookahead_invariance():
    ds_base = _make_synthetic_datasets(80)
    obs_base = mb.build_strict_premarket_dataset(ds_base)
    split_idx = len(obs_base) // 2
    pivot_date = obs_base[split_idx]["targetDate"]

    tr_base = obs_base[:split_idx]
    target_obs_base = obs_base[split_idx]

    # Mutate EVERY row on or after pivot_date in raw datasets (simulating extreme future market shock)
    ds_mut = copy.deepcopy(ds_base)
    for k, payload in ds_mut.items():
        for r in payload["rows"]:
            if r["date"] >= pivot_date:
                if "close" in r and r["close"] is not None:
                    r["close"] = r["close"] * 3.7
                if "volumeShares" in r and r["volumeShares"] is not None:
                    r["volumeShares"] = r["volumeShares"] * 9
                if "instTotalYi" in r:
                    r["instTotalYi"] = -9999.0
                if "netOi" in r:
                    r["netOi"] = 999999
                if "retPct" in r:
                    r["retPct"] = -25.0
                if "nightClose" in r:
                    r["nightClose"] = 5000.0

    obs_mut = mb.build_strict_premarket_dataset(ds_mut)
    tr_mut = obs_mut[:split_idx]
    target_obs_mut = obs_mut[split_idx]

    # 1. All 18 feature values on pivot_date (cutoff pivot_date 08:30) MUST be bit-for-bit identical!
    #    Wait: only txNight / cdfNight on `date == pivot_date` belonged to overnight ending 05:00 BEFORE 08:30;
    #    every T-1 market feature (soxRet, adrGap, volRatioPrev, bias20, instTotal, oiNet...) has date < pivot_date!
    for fk in mb.A_CLASS_FEATURE_KEYS + ("instTotal", "oiNet", "oiChange"):
        assert target_obs_mut["features"][fk]["featureValue"] == target_obs_base["features"][fk]["featureValue"], (
            f"Look-ahead leak detected on {fk}"
        )

    # 2. Candidate 12F model trained strictly on tr (< pivot_date) MUST produce identical weights & prediction!
    mod_base = mb.train_candidate_fold(tr_base, mb.A_CLASS_FEATURE_KEYS, l2_grid=(20.0,))
    mod_mut = mb.train_candidate_fold(tr_mut, mb.A_CLASS_FEATURE_KEYS, l2_grid=(20.0,))
    assert mod_base["W"] == mod_mut["W"]
    assert mod_base["b"] == mod_mut["b"]
    p_base, _, _ = mb.predict_linear_model(target_obs_base, mb.A_CLASS_FEATURE_KEYS, mod_base)
    p_mut, _, _ = mb.predict_linear_model(target_obs_mut, mb.A_CLASS_FEATURE_KEYS, mod_mut)
    assert p_base == p_mut


def test_metrics_analytical_exactness():
    # 3 hand-verifiable predictions
    preds = [
        {"actualScenario": 0, "actualRetPct": -1.2, "probs": [0.7, 0.2, 0.1], "expectedRetPct": -0.8},
        {"actualScenario": 1, "actualRetPct": 0.2, "probs": [0.2, 0.5, 0.3], "expectedRetPct": 0.0},
        {"actualScenario": 2, "actualRetPct": 1.5, "probs": [0.3, 0.4, 0.3], "expectedRetPct": 0.5},
    ]
    # Sample 0: pred=0 (hit), brier = (0.7-1)^2 + 0.2^2 + 0.1^2 = 0.09+0.04+0.01 = 0.14, err = -0.4
    # Sample 1: pred=1 (hit), brier = 0.2^2 + (0.5-1)^2 + 0.3^2 = 0.04+0.25+0.09 = 0.38, err = 0.2
    # Sample 2: pred=1 (miss, actual=2), brier = 0.3^2 + 0.4^2 + (0.3-1)^2 = 0.09+0.16+0.49 = 0.74, err = 1.0
    m = mb.evaluate_predictions(preds)
    assert m["n"] == 3
    assert math.isclose(m["accuracy"], 2.0 / 3.0, abs_tol=1e-4)
    # Recalls: class 0 = 1/1 = 1.0, class 1 = 1/1 = 1.0, class 2 = 0/1 = 0.0 -> balAcc = 2/3
    assert math.isclose(m["balancedAccuracy"], 2.0 / 3.0, abs_tol=1e-4)
    assert m["confusionMatrix"] == [[1, 0, 0], [0, 1, 0], [0, 1, 0]]
    expected_brier = (0.14 + 0.38 + 0.74) / 3.0
    expected_ll = -(math.log(0.7) + math.log(0.5) + math.log(0.3)) / 3.0
    expected_mae = (0.4 + 0.2 + 1.0) / 3.0
    expected_rmse = math.sqrt((0.16 + 0.04 + 1.0) / 3.0)
    assert math.isclose(m["brierScore"], expected_brier, abs_tol=1e-4)
    assert math.isclose(m["logLoss"], expected_ll, abs_tol=1e-4)
    assert math.isclose(m["maeRetPct"], expected_mae, abs_tol=1e-4)
    assert math.isclose(m["rmseRetPct"], expected_rmse, abs_tol=1e-4)
    assert m["maxProbSumDeviation"] < 1e-12


def test_cached_manifest_and_backtest_report_integrity():
    if not mb.MANIFEST_PATH.exists() or not mb.REPORT_PATH.exists():
        return
    manifest = json.loads(mb.MANIFEST_PATH.read_text(encoding="utf-8"))
    for entry in manifest["sources"]:
        fp = ROOT / entry["rawFile"]
        assert fp.exists(), f"Missing {fp}"
        h = hashlib.sha256(fp.read_bytes()).hexdigest()
        assert h == entry["sha256"], f"SHA mismatch for {entry['key']}"

    report = json.loads(mb.REPORT_PATH.read_text(encoding="utf-8"))
    assert report["intradayBacktestIncluded"] is False
    assert report["v1ReportedOosReference"]["verificationStatus"] == "UNVERIFIED"

    # Every fold strictly chronological & all models share exact same test N and ranges
    for fold in report["folds"]:
        assert fold["trainRange"][1] < fold["testRange"][0]
        test_n = fold["testN"]
        for mid, mm in fold["metrics"].items():
            assert mm["n"] == test_n, f"Test N mismatch in {fold['name']} for {mid}"
            assert mm["maxProbSumDeviation"] < 1e-12

    # Every available feature in auditSamples strictly timestamped before predictionCutoffAt
    for row in report["auditSamples"]:
        cutoff_ts = dt.datetime.fromisoformat(row["predictionCutoffAt"]).timestamp()
        for fk, fobj in row["features"].items():
            if fobj["featureAvailability"] == "AVAILABLE":
                mt = str(fobj["sourceMarketTime"])
                for part in mt.split("|"):
                    iso_str = part.split(":", 1)[1] if ":" in part and part.split(":", 1)[0].isalpha() or part.startswith("2330:") else part
                    ts = dt.datetime.fromisoformat(iso_str).timestamp()
                    assert ts < cutoff_ts, f"Timestamp leak on {row['targetDate']} {fk}: {iso_str} >= {row['predictionCutoffAt']}"

    # Zero-leakage volatility-regime calibration (fit strictly on 2022-2025 OOF, evaluated once on 2026 Holdout)
    cal_meta = report.get("calibrationMetadata", {})
    assert "2022-2025" in str(cal_meta.get("fitScope", ""))
    ho_raw = report["aggregates"]["finalHoldout_2026"]["CANDIDATE_18F"]
    ho_cal = report["aggregates"]["finalHoldout_2026"]["CANDIDATE_18F_CALIBRATED"]
    assert ho_cal["maxProbSumDeviation"] < 1e-12
    assert ho_cal["brierScore"] <= ho_raw["brierScore"]
    assert ho_cal["logLoss"] <= ho_raw["logLoss"]
    assert ho_cal["eceAllClasses"] <= ho_raw["eceAllClasses"]

    # V2 Opus 5.5 A-logistic model verification & params export
    assert mb.MODEL_V2_PARAMS_PATH.exists()
    params_bytes = mb.MODEL_V2_PARAMS_PATH.read_bytes()
    assert b"\r" not in params_bytes, "model_v2_params.json must use LF"
    v2_params = json.loads(params_bytes.decode("utf-8"))
    assert v2_params["version"] == 2 and v2_params["name"] == "A-logistic"
    wf_v2 = report["aggregates"]["walkForward_2022_2025"]["CANDIDATE_V2_ALOGISTIC"]
    ho_v2 = report["aggregates"]["finalHoldout_2026"]["CANDIDATE_V2_ALOGISTIC"]
    wf_18 = report["aggregates"]["walkForward_2022_2025"]["CANDIDATE_18F"]
    assert wf_v2["maxProbSumDeviation"] < 1e-12 and ho_v2["maxProbSumDeviation"] < 1e-12
    assert wf_v2["accuracyPct"] > wf_18["accuracyPct"]
    assert wf_v2["brierScore"] < wf_18["brierScore"]
    assert ho_v2["accuracyPct"] > ho_raw["accuracyPct"]
    assert ho_v2["brierScore"] < ho_raw["brierScore"]
    assert len(report.get("v2ParitySamples", [])) >= 5
