# 大盤三情境預測模型：歷史資料重建與 Walk-Forward 回測報告（P3-B）

> 分支：`p3/model-walk-forward`（基準 `b689c5e20015630e29586068a8acb45671032046`）  
> 執行腳本：[model_backtest.py](file:///G:/ai/workspace/stock-dashboard/scripts/model_backtest.py)  
> 原始資料清單：[raw_manifest.json](file:///G:/ai/workspace/stock-dashboard/data/backtest/raw_manifest.json)｜回測結果輸出：[backtest_report.json](file:///G:/ai/workspace/stock-dashboard/data/backtest/backtest_report.json)  
> **評估範圍聲明**：本報告**僅評估 `Asia/Taipei 08:30` 盤前資訊 → 下一個台股交易日收盤**（共 `1,913` 個對齊交易日，`2019-02-11` ～ `2026-12-18`）。因無歷史盤中時間戳快照，**不含盤中預測**；且本文所有 `V1_FROZEN_*` 結果均為**重建式歷史模擬（pseudo-out-of-sample reconstruction）**，不代表原 `frontend/app.js` 所載 `MODEL.oos` 已還原或通過驗證（原 OOS 維持 **`未驗證`**）。

---

## 一、歷史資料來源重建與完整性清查（14 份原始快取）

目標交易日曆與基準價量優先採用 **TWSE 官方 `FMTQIK`**（`2019-01-02` ～ `2026-12-18`，`1,934` 個交易日，0 缺漏、0 重複），與 Yahoo Finance `^TWII` 交叉比對 `1,929` 個共同交易日，最大收盤差僅 `0.0019` 點、最大日報酬差 `0.0000%`。詳細欄位與 SHA-256 記錄於 [raw_manifest.json](file:///G:/ai/workspace/stock-dashboard/data/backtest/raw_manifest.json)。

| Key | 資料來源與方法 | 區間（最早 ～ 最後） | 筆數 | 對台股基準缺失日數（活躍區間／全期） | 重複日期 | 時區 | 價格口徑／公司行動調整 | 原始快取檔 & SHA-256 前12碼 |
|---|---|---|---:|---:|---:|---|---|---|
| `twse_fmtqik` | TWSE `/rwd/zh/afterTrading/FMTQIK`（按月 2019-01..2026-12） | `2019-01-02`..`2026-12-18` | 1,934 | 0 / 0 | 0 | `Asia/Taipei` | 官方收盤指數＋成交股數，`corporateActionAdjusted=False` | `twse_fmtqik.json` (`bd625313b9cb`) |
| `yf_twii` | Yahoo `^TWII`（僅作交叉對照） | `2019-01-02`..`2026-12-18` | 1,932 | 2 / 2 | 0 | `Asia/Taipei` | `quote.close`，`False`（`adjDiff=0`） | `yf_twii.json` (`72d9c74a7a9c`) |
| `yf_2330` | Yahoo `2330.TW` (`1d`) | `2019-01-02`..`2026-12-18` | 1,932 | 3 / 3 | 0 | `Asia/Taipei` | **強制 `quote.close` 未調整**（不用 `adjclose`，觀測 `1,925` 日有除息調整差） | `yf_2330.json` (`26fc44d6629f`) |
| `yf_sox` | Yahoo `^SOX` (`1d`) | `2019-01-02`..`2026-12-18` | 2,003 | 63 / 63 | 0 | `America/New_York` | `quote.close`，`False`（指數無除息） | `yf_sox.json` (`af64c2096e49`) |
| `yf_tsm` | Yahoo `TSM` (`1d`) | `2019-01-02`..`2026-12-18` | 2,003 | 63 / 63 | 0 | `America/New_York` | **強制 `quote.close` 未調整**（觀測 `1,996` 日有股息差） | `yf_tsm.json` (`6487cfd40557`) |
| `yf_vix` | Yahoo `^VIX` (`1d`) | `2019-01-02`..`2026-12-18` | 2,006 | 60 / 60 | 0 | `America/Chicago` | `quote.close`，`False` | `yf_vix.json` (`a7470832e959`) |
| `yf_dxy` | Yahoo `DX-Y.NYB` (`1d`) | `2019-01-02`..`2026-12-18` | 2,005 | 61 / 61 | 0 | `America/New_York` | `quote.close`，`False` | `yf_dxy.json` (`2a7c395a9cd4`) |
| `yf_twd` | Yahoo `TWD=X` (`1d`) | `2019-01-01`..`2026-12-18` | 2,073 | 3 / 3 | 0 | `Europe/London` | `quote.close`，`False` | `yf_twd.json` (`9dda07fc02fd`) |
| `yf_wti` | Yahoo `CL=F` (`1d`) | `2019-01-02`..`2026-12-18` | 2,005 | 61 / 61 | 0 | `America/New_York` | `quote.close`，`False`（含 `2020-04-20` 負油價事件導致 `2020-04-22` 報酬異常缺值） | `yf_wti.json` (`a37a75b5d534`) |
| `yf_tnx` | Yahoo `^TNX` (`1d`) | `2019-01-02`..`2026-12-18` | 2,003 | 63 / 63 | 0 | `America/Chicago` | `quote.close`，`False` | `yf_tnx.json` (`13394d3a1d2f`) |
| `fm_inst` | FinMind `TaiwanStockTotalInstitutionalInvestors`（2019–2026 按年） | `2019-01-02`..`2026-12-18` | 1,934 | 0 / 0 | 0 | `Asia/Taipei` | 億元淨買賣超（排除 `name=='total'` 避免重複） | `fm_inst.json` (`4b5878e34ada`) |
| `fm_oi` | FinMind `TaiwanFuturesInstitutionalInvestors` (`TX` 外資) | `2019-01-02`..`2026-12-18` | 1,934 | 0 / 0 | 0 | `Asia/Taipei` | 多空未平倉淨口數 | `fm_oi.json` (`c8ba1c3b8ccd`) |
| `fm_tx_night` | FinMind `TaiwanFuturesDaily` (`TX` `after_market`＋`position`) | `2019-01-03`..`2026-12-18` | 1,933 | 0 / 1 | 0 | `Asia/Taipei` | 近月非價差單月合約配對前日日盤結算價（僅首日 `2019-01-02` 無前日） | `fm_tx_night.json` (`1ac039d08eb5`) |
| `fm_cdf_night` | FinMind `TaiwanFuturesDaily` (`CDF` `after_market`＋`position`) | `2024-01-23`..`2026-12-18` | 703 | 0 / 1,231 | 0 | `Asia/Taipei` | 近月非價差合約配對；**期交所 `2024-01-22` 始開辦台積電期貨夜盤，之前屬 `UNAVAILABLE_NOT_LAUNCHED`** | `fm_cdf_night.json` (`11bfcc4a4fac`) |

> 註：全部 14 份資料抓取錯誤數 `fetchErrors = 0`。Yahoo 美股指數因台美休市日不同，相對於台股交易日曆約有 60–63 日休市未重複開盤；但於時間對齊器內取「截至 `T 08:30+08:00` 前最近一筆已完成美股收盤日（且距預測時 ≤ 10 個日曆日）」，因此美股日因子於 1,913 個對齊日中實際覆蓋率達 `99.95%–100.00%`。關於事後修訂風險：`twse_fmtqik` 屬低風險；`fm_inst`/`fm_oi` 轉載自證交所/期交所盤後統計；Yahoo `2330.TW`/`TSM` 的 `quote.close` 雖未經除息回溯，但仍存在極少數跨年歷史修補風險，已強制記錄 `adjcloseDiff` 並禁止使用 `adjclose`。

---

## 二、12 特徵與 18 特徵歷史覆蓋率及缺失機制

在 `1,913` 個對齊預測日（`2019-02-11` ～ `2026-12-18`）與 `1,203` 個 OOS 測試日（`2022-01-03` ～ `2026-12-18`）之覆蓋率：

- **A 類 12 特徵**：
  - `bias20`, `ret5`, `volRatioPrev`, `realVol20`, `soxRet`, `vixRet`, `vixLevel`, `dxyRet`, `fxRet`, `tnxBp`：**100.00%**（`1913/1913` 全期、`1203/1203` OOS）。
  - `oilRet`：**99.95%**（`1912/1913`，僅 `2020-04-22` 因前日負油價觸發報酬計算防護標記 `UNAVAILABLE`；OOS **100.00%**）。
  - `adrGap`：**99.69%**（`1907/1913` 全期、`1199/1203` OOS），缺失 `6` 日全為農曆春節長假後首日（`2019-02-11`, `2021-02-17`, `2022-02-07`, `2023-01-30`, `2025-02-03`, `2026-02-23`），因 `2330.TW` 停牌超過 10 個日曆日被新鮮度守衛拒絕以舊現股價格硬湊。
- **B 類 6 特徵**：
  - `instTotal`, `oiNet`, `oiChange`, `txNight`, `txSpreadSpot`：**100.00%**（`1913/1913` 全期、`1203/1203` OOS）。
  - `cdfNight`：**36.75%** 全期（`703/1913`）、**58.44%** OOS（`703/1203`）。於 `2024-01-22` 以前一律標為 `UNAVAILABLE_NOT_LAUNCHED`，在 Fold 1 (`2022`)、Fold 2 (`2023`)、Fold 3 (`2024`) 訓練集中因 `< 10` 筆有效值而被標為 `active=False`（`z=0` 不參與訓練），直到 Fold 4 (`2025`) 與 Holdout (`2026`) 才正式啟用（`activeFeatures = 18`）。
- **缺失處理與統計影響**：當因子缺值時，標準化設 `z=0` 並計算重要度加權 `completeness`，觸發收縮係數 $\alpha = \min(0.5,\ 0.1 + 0.25\cdot(1-\text{completeness}))$ 將機率拉回訓練集經驗基準率（`baseRates`），不將缺失偽裝成中性實測。當 B 類 6 因子完全被拿掉時（`V1_FROZEN_12F`），因 `V1` 把最大權重放在 `txNight`/`txSpreadSpot`（約佔總重要度 `32%`），`alpha` 被拉升至約 `0.18` 且失去了隔夜跳空資訊。

---

## 三、特徵時間對齊、修正項驗證與無前視偏誤證明

1. **截止點與跨時區規則**：所有預測一律於 `targetDate` 的 **`Asia/Taipei 08:30:00+08:00`** 鎖定，要求每個特徵的當地實際收盤／公布時間轉換為 UTC Epoch 後嚴格滿足 `sourceCloseTs < cutoffTs`：
   - `^TWII` / `2330.TW` / `TWSE FMTQIK`：`T-1 13:30:00+08:00`
   - 台股三大法人與期交所外資未平倉：`T-1 15:30:00+08:00`
   - `TX` / `CDF` 夜盤（`after_market`）：該夜盤屬於交易日 `T`，實際收盤於 `prev_pos_date + 1 day 05:00:00+08:00`（如週一 `2026-12-14` 對應之週五夜盤於週六 `2026-12-12 05:00+08:00` 收盤），且僅與前一日盤同契約月份之結算價配對，絕對早於 `T 08:30+08:00`。
   - 美股 `^SOX` / `TSM` (`America/New_York 16:00` 隨夏令 `-04:00`／冬令 `-05:00` 自動轉換)、`CL=F` (`14:30 NY`)、`DX-Y.NYB` (`17:00 NY`)、`^VIX` (`15:15 America/Chicago`)、`^TNX` (`15:00 America/Chicago`)、`TWD=X` (`23:59 Europe/London`)：跨入台北次日 `02:30` ～ `07:59+08:00`，皆早於 `T 08:30+08:00`，而同日 `T` 尚未收盤之美股棒次全部被排除。
2. **P3-A 缺陷在 P3-B 獨立特徵建構器內已完成驗證修復**（未修改 `frontend/app.js`）：
   - `volRatioPrev`：改以 `T-1` 已完成成交股數除以 `T-21 .. T-2` 20 日均量。
   - `adrGap`：改以截止點前最後已收盤之未調整 `TSM` × `TWD=X` ÷ `5` ÷ `2330.TW`（`T-1` 未調整收盤價）。
3. **無前視偏誤測試實證**：見 [test_p3b_backtest.py](file:///G:/ai/workspace/stock-dashboard/tests/test_p3b_backtest.py) 之 `test_anti_lookahead_invariance`（竄改預測基準日起所有未來價格、量能與籌碼後，所有訓練權重與前置特徵數值位元級不變）及 `test_cached_manifest_and_backtest_report_integrity`（核對 `auditSamples` 全數符合 `sourceMarketTime < predictionCutoffAt`）。

---

## 四、Expanding-Window Walk-Forward 切分期別

所有模型在完全相同的測試日期集合上比較（`N = 1,203`：`2022–2025` Walk-Forward `970` 日 + `2026` 最終時間外保留集 `233` 日）：

| 折次（Fold） | 類型 | 訓練期間 | 訓練樣本數 | 測試期間 | 測試樣本數 | Candidate 12F / 18F 內層選定 L2 | 18F 啟用特徵數 |
|---|---|---|---:|---|---:|---|---:|
| `Fold1_2022` | Walk-Forward | `2019-02-11`..`2021-12-30` | 710 | `2022-01-03`..`2022-12-30` | 246 | `60.0` / `150.0` | 17（缺 `cdfNight`） |
| `Fold2_2023` | Walk-Forward | `2019-02-11`..`2022-12-30` | 956 | `2023-01-03`..`2023-12-29` | 239 | `10.0` / `25.0` | 17（缺 `cdfNight`） |
| `Fold3_2024` | Walk-Forward | `2019-02-11`..`2023-12-29` | 1,195 | `2024-01-02`..`2024-12-31` | 242 | `10.0` / `10.0` | 17（缺 `cdfNight`） |
| `Fold4_2025` | Walk-Forward | `2019-02-11`..`2024-12-31` | 1,437 | `2025-01-02`..`2025-12-31` | 243 | `10.0` / `10.0` | 18 |
| `Holdout_2026` | **最終未觸碰保留集** | `2019-02-11`..`2025-12-31` | 1,680 | `2026-01-02`..`2026-12-18` | 233 | `10.0` / `10.0` | 18 |

---

## 五、回測績效與基準模型比較

> **指標公式定義**：
> - **Multiclass Brier Score**（與 `app.js` 及 V1 慣例一致，值域 `[0, 2]`）：$\text{BS} = \frac{1}{N}\sum_{i=1}^N \sum_{k=0}^2 (p_{i,k} - \mathbb{I}[y_i=k])^2$，愈低愈佳。
> - **Log Loss**：$-\frac{1}{N}\sum_{i=1}^N \ln \max(10^{-15}, p_{i,y_i})$，愈低愈佳。
> - **ECE (All Classes)**：全部 $3N$ 筆類別機率分 10 箱計算 $\sum_b \frac{n_b}{3N}|\text{obs}_b - \text{pred}_b|$。
> - **數值預期報酬 MAE / RMSE**：$\hat{r}_i = \sum_{k=0}^2 p_{i,k}\,\bar{r}_{k,\text{train}}$ 與實際次日 `actualRetPct` 之平均絕對誤差／均方根誤差（另設 `BASELINE_ZERO_RETURN` $\hat{r}_i=0$）。
> - 所有模型的 `max |sum(p) - 1|` 實測小於 `2.22e-16`（機率總和嚴格等於 `100%`）。

### 5.1 Walk-Forward 2022–2025（`N = 970`）

| 模型 | Acc | BalAcc | Brier `[0,2]` | Log Loss | ECE (All) | MAE (報酬%) | RMSE (報酬%) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `V1_FROZEN_18F` *(註：含2022–2026全期滲漏疑慮之凍結係數重建)* | 61.34% | 55.09% | 0.5014 | 0.8285 | 0.0354 | 0.6973% | 1.0249% |
| `V1_FROZEN_12F` *(凍結係數僅餵 A 類 12 因子)* | 48.76% | 35.51% | 0.5989 | 0.9838 | 0.0511 | 0.8257% | 1.1887% |
| **`CANDIDATE_18F`** *(嚴格 Walk-Forward 新訓練)* | **57.11%** | **48.56%** | **0.5339** | **0.8704** | **0.0260** | **0.7133%** | **1.0449%** |
| `CANDIDATE_12F` *(嚴格 Walk-Forward 12 因子)* | 52.37% | 41.99% | 0.5788 | 0.9482 | 0.0336 | 0.7768% | 1.1237% |
| `BASELINE_SOX_ONLY` *(僅費半報酬率單因子)* | 50.93% | 39.11% | 0.5866 | 0.9628 | 0.0294 | 0.7835% | 1.1358% |
| `BASELINE_EXPANDING_BASERATE` *(當日止歷史經驗基準率)* | 47.32% | 33.33% | 0.6424 | 1.0641 | 0.0349 | 0.8777% | 1.2582% |
| `BASELINE_MAJORITY` *(當折多數類硬預測)* | 47.32% | 33.33% | 1.0536 | 18.1952 | 0.3512 | 0.8794% | 1.2638% |
| `BASELINE_ZERO_RETURN` *(零報酬基準 $\hat{r}=0$)* | 47.32% | 33.33% | 0.6424 | 1.0641 | 0.0349 | 0.8818% | 1.2587% |

### 5.2 Final Holdout 2026（`N = 233`，`2026-01-02` ～ `2026-12-18`，完全時間外且零調參）

| 模型 | Acc | BalAcc | Brier `[0,2]` | Log Loss | ECE (All) | MAE (報酬%) | RMSE (報酬%) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `V1_FROZEN_18F` *(其 `trainEnd=2026-12-11` 涵蓋2026大部分)* | 55.79% | 54.67% | 0.5313 | 0.8624 | 0.0462 | 1.3412% | 1.8540% |
| `V1_FROZEN_12F` *(凍結係數缺 B 類退化至與多數類同分)* | 40.77% | 33.42% | 0.6601 | 1.0601 | 0.1198 | 1.5312% | 2.1090% |
| **`CANDIDATE_18F`** *(2019–2025 訓練，零2026知識)* | **55.79%** | **54.39%** | **0.5587** | **0.9096** | **0.0627** | **1.3337%** | **1.8460%** |
| `CANDIDATE_12F` *(2019–2025 訓練 12 因子)* | 52.79% | 48.36% | 0.5799 | 0.9482 | 0.0499 | 1.4160% | 1.9539% |
| `BASELINE_SOX_ONLY` | 48.93% | 44.52% | 0.5956 | 0.9786 | 0.0360 | 1.4287% | 1.9577% |
| `BASELINE_EXPANDING_BASERATE` | 40.77% | 33.33% | 0.6714 | 1.1038 | 0.0624 | 1.5966% | 2.1789% |
| `BASELINE_MAJORITY` | 40.77% | 33.33% | 1.1845 | 20.4564 | 0.3948 | 1.5921% | 2.1781% |
| `BASELINE_ZERO_RETURN` | 40.77% | 33.33% | 0.6714 | 1.1038 | 0.0624 | 1.6031% | 2.1820% |

### 5.3 各情境辨識力與混淆矩陣（Holdout 2026：`actual [77, 95, 61]`）

- **`CANDIDATE_18F` Holdout 2026 混淆矩陣**（列=實際 `[回測, 震盪, 上攻]`，行=預測）：  
  `[[45, 31, 1], [17, 59, 19], [3, 32, 26]]`  
  - 弱勢回測（`0`）：Precision `0.6923`、Recall `0.5844`、F1 `0.6338`
  - 區間震盪（`1`）：Precision `0.4836`、Recall `0.6211`、F1 `0.5438`
  - 補量上攻（`2`）：Precision `0.5652`、Recall `0.4262`、F1 `0.4860`
- **`CANDIDATE_12F` Holdout 2026 混淆矩陣**：  
  `[[30, 47, 0], [8, 79, 8], [1, 46, 14]]`（`Recall(0)=0.3896`, `Recall(2)=0.2295`）。
- **結論**：所有訓練出之新模型（`CANDIDATE_18F`、`CANDIDATE_12F`）在 Accuracy、Balanced Accuracy、Brier Score、Log Loss、MAE、RMSE 上均明確優於 `BASELINE_MAJORITY`、`BASELINE_EXPANDING_BASERATE`、`BASELINE_SOX_ONLY` 與 `BASELINE_ZERO_RETURN`；且加入台指期夜盤／價差／法人資料後（`18F` vs `12F`）具備實質可觀的樣本外增益（2026 Holdout BalAcc `+6.03%`、Brier `-0.0212`）。

---

## 六、為何無法重現原 `MODEL.oos`（`57.8% / 0.531`）及限制分析

1. **原 `MODEL.oos` 維持未驗證**：原程式宣告 `2022–2026` `n=1186`、`acc=57.8% vs 45.7%`、`brier=0.531 vs 0.653`；在本次 P3-B 重建中，相同 `V1_FROZEN_18F` 在 `2022–2026`（`n=1,203`）為 `60.27% / Brier=0.5072`。差異主因：(a) 原程式碼 `trainEnd='2026-12-11'` 已涵蓋 2022–2026 全期；(b) 原實驗可能採用不同交易截止點、不同來源（例如 Yahoo `^TWII` 或涵蓋部分事件表 `EVENTS`），且原始訓練碼從未隨交接包交付，**無法重現，必須維持 `未驗證`**。
2. **模型失敗模式、過度擬合訊號與資料限制**：
   - **高波動年度（2026）校準過度自信**：在 Holdout 2026，`CANDIDATE_18F` 在預測機率 `70%–80%` 區間（41 筆預測）實際觀測頻率僅 **`48.78%`**（平均預測 `74.56%`），主因為 2026 年加權指數波動幅度大幅放大（Majority 比例從 47.32% 降至 40.77%，Zero-Return RMSE 由 1.26% 升至 2.18%），線性 Logit 受 2019–2025 較低 `sd` 標準化放大後極端度偏高。
   - **`V1_FROZEN_18F` 2022–2025 異常高分風險**：`V1_FROZEN_18F` 在 `2022–2025`（61.34%）高於 `CANDIDATE_18F`（57.11%），但在 `2026` Holdout 兩者同為 `55.79%`，強強烈顯示 `V1` 的固定 `mu/sd/W`（`trainEnd='2026-12-11'`）在 `2022–2025` 區間極可能包含樣本內重疊（in-sample contamination），不可拿來當作有效樣本外驗證依據。
   - **關鍵單一脆弱性（夜盤依賴）**：從 `V1_FROZEN_18F -> V1_FROZEN_12F` 準確率驟降 `15.0%`（60.27% → 47.22%）可看出，若盤前 `08:30` 未取得 `TX` 夜盤收盤，模型預測能力會幾乎退化回基礎多數類水準。
   - **無歷史 `EVENTS` 表與除權息事件效應**：P3-B 無法重建 2019–2026 歷史 FOMC/CPI/非農精確事件表（`extraShrink=0`）；且對單日實際報酬僅看價格指數未還原除息蒸發點數（夏季除權息旺季指數點數可能對 `-0.5%` / `+0.5%` 分界有些微系統性負偏）。

---

## 七、可重現指令與測試實測結果

- **完整重抓＋回測**：`uv run python scripts/model_backtest.py --fetch`（已完成並建立 SHA-256 清單）
- **純離線確定性重跑**：`uv run python scripts/model_backtest.py --offline`（與 `--fetch` 輸出完全一致）
- **單元與資料完整性測試**：`uv run pytest -v` → **15 passed / 0 failed**（含 `tests/test_core.py` 10 題 P0–P2 回歸 ＋ [test_p3b_backtest.py](file:///G:/ai/workspace/stock-dashboard/tests/test_p3b_backtest.py) 5 題離線確定性測試）
