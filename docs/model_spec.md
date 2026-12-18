# 大盤三情境預測模型規格與歷史資料可用性盤點（P3-A）

> 盤點分支：`p3/model-walk-forward`（基準 `6cec7bd871f0a8881b7bcdcd071da812ff7fc5df`）  
> 盤點對象：[app.js](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L507-L735)、[base_snap.json](file:///G:/ai/workspace/stock-dashboard/data/base_snap.json)、交接包 [公開版-index.html](file:///G:/ai/stock-dashboard-handoff/公開版-index.html#L596-L725) 與 [規格與歷程-stock-dashboard.md](file:///G:/ai/stock-dashboard-handoff/規格與歷程-stock-dashboard.md)  
> **現行驗證狀態**：**`尚未驗證`（Unverified）** — 現行 `MODEL` 權重與 `MODEL.oos` 績效皆為硬編碼常數，儲存庫與交接包內均無原始訓練程式碼、原始歷史資料集與可重現回測報告。

---

## 一、模型基本資料與驗證狀態聲明

根據 [app.js](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L507-L516)，現行模型常數定義為：

| 欄位 | 程式碼定義值 | 備註 |
|---|---|---|
| `version` | `1` | 僅版本號常數，無對應訓練產物雜湊 |
| `calibratedAt` | `'2026-12-15'` | 硬編碼日期字串 |
| `trainStart` / `trainEnd` | `'2019-01-02'` ～ `'2026-12-11'` | 硬編碼宣稱訓練區間 |
| `sampleN` | `1915` | 硬編碼宣稱樣本數 |
| `alpha` | `0.1` | 基礎向歷史基準率收縮係數（最低 `0.1`，上限 `0.5`） |
| `baseRates` | `[0.259, 0.4935, 0.2475]` | 宣稱基準率（回測 `25.9%` / 震盪 `49.35%` / 上攻 `24.75%`，合計 `1.0000`） |
| `oos` | `{ period: '2022–2026', n: 1186, acc: 57.8, baseAcc: 45.7, brier: 0.531, baseBrier: 0.653 }` | 硬編碼宣稱樣本外績效，**目前無法從本機程式或資料重現** |

> [!WARNING]
> **未經驗證聲明**：現行程式雖然會輸出看似精確的 18 因子貢獻與三情境百分比，且 UI 文案寫出「歷史校準邏輯迴歸」「樣本外 2022–2026 命中 57.8%」，但實際上在未完成 P3-B Walk-Forward 獨立重建與驗證前，該組係數與 OOS 績效皆屬**`尚未驗證`**狀態，不得宣稱具備已驗證的統計預測能力。

---

## 二、預測目標與時間範圍

1. **預測標的**：台灣加權指數 `TAIEX`（`TWSE:IX0001` / `^TWII`）。
2. **目標定義**（見 [`actualScenarioForBar()`](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L619-L630)）：
   - 令當日收盤價為 $C_t$、前一交易日收盤價為 $C_{t-1}$、當日成交量為 $V_t$、前 20 日均量為 $\overline{V}_{20, t-1} = \frac{1}{20}\sum_{i=1}^{20} V_{t-i}$。
   - 當日報酬率：
     $$\text{ret}_t = \left(\frac{C_t}{C_{t-1}} - 1\right) \times 100\%$$
   - 實務核對條件（見 [`syncScenarioLocks()`](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L648-L650)）：當日 `TAIEX` 日線已出現且索引 `idx > 20`（交易日盤中須待 `13:35` 後，`mins >= 815`）。
3. **預測時間範圍（Horizon）與鎖定機制**（見 [`renderScenario()`](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L656-L681)）：
   - **盤前／盤後（`!ses.twOpen && !ses.futDay`）**：顯示「大盤**下一個交易日**情境機率」（目標為下一個台股交易日收盤結果）。
   - **台股或期貨日盤盤中（`ses.twOpen || ses.futDay`）**：標題顯示「大盤**今日收盤**情境機率」，並以當下最新因子與含盤中 K 棒之 `barsEff` 即時重算。
   - **私人版開盤前鎖定（`CFG.enableScenarioLock`）**：限平日 `08:30–08:59`（`mins >= 510 && mins <= 539`）於瀏覽器 `localStorage`（鍵名 `tw-stock-scenario-locks-v2`，保留最近 90 筆）寫入當日唯一一筆鎖定預測，供 `13:35` 收盤後自動核對。
   - **公開版**：無伺服器端或正式鎖定紀錄，一律顯示即時推估。

---

## 三、三種情境定義與推論數學公式

### 3.1 類別定義（Class `0, 1, 2`）

| 類別索引 | 情境名稱 | 數學判定條件 | 現行 `baseRates` |
|---|---|---|---|
| `0` | **弱勢回測** | $\text{ret}_t \le -0.5\%$ | `0.259`（`25.9%`） |
| `2` | **補量上攻** | $\text{ret}_t \ge +0.5\%$ 且（$\overline{V}_{20, t-1}$ 缺值或 $V_t \ge 0.9 \times \overline{V}_{20, t-1}$） | `0.2475`（`24.75%`） |
| `1` | **區間震盪** | 其餘所有情形（含 $-0.5\% < \text{ret}_t < +0.5\%$，以及 $\text{ret}_t \ge +0.5\%$ 但量縮 $< 0.9 \times \overline{V}_{20, t-1}$） | `0.4935`（`49.35%`） |

### 3.2 前向推論與缺失值收縮公式（見 [`predictScenario()`](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L575-L593)）

1. **因子重要度權重**：對每個特徵 $j \in \{0,\dots,17\}$，
   $$\text{importance}_j = |W_{j,2} - W_{j,0}| + 0.02$$
2. **缺值處理與 Z-score 裁切**：
   - 若因子 $x_j$ 為 `null` 或非有限數，視同以訓練平均代入（$z_j = 0$），且不計入有效重要度 `presentImp`。
   - 若有效，計算裁切標準分數：
     $$z_j = \text{clip}\!\left(\frac{x_j - \mu_j}{\sigma_j},\ -5,\ 5\right)$$
3. **Logit 線性得分與特徵貢獻度**：對 $k \in \{0, 1, 2\}$，
   $$s_k = b_k + \sum_{j: x_j\text{ 有效}} z_j \cdot W_{j,k}$$
   單一因子對「上攻減回測」方向影響紀錄為：$\text{effect}_j = \text{round}_{3}\!\big(z_j \cdot (W_{j,2} - W_{j,0})\big)$。
4. **Softmax 原始機率**：
   $$\text{raw}_k = \frac{\exp(s_k - \max_m s_m)}{\sum_{m=0}^{2} \exp(s_m - \max_r s_r)}$$
5. **完整度與向基準率收縮（Shrinkage）**：
   $$\text{completeness} = \frac{\sum_{j: x_j\text{ 有效}} \text{importance}_j}{\sum_{j=0}^{17} \text{importance}_j}$$
   $$\alpha = \min\!\big(0.5,\ 0.1 + 0.25 \cdot (1 - \text{completeness}) + \text{extraShrink}\big)$$
   其中若當日命中 `EVENTS` 日期清單，`extraShrink = 0.1`，否則 `0`。
   $$P(Y = k) = (1 - \alpha)\,\text{raw}_k + \alpha\,\text{baseRates}_k,\qquad \sum_{k=0}^{2} P(Y = k) = 1$$

---

## 四、18 個特徵完整盤點（係數、資料來源與實際可取得時間）

以下數值完全取自 [app.js](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L509-L574)。假設在台股交易日 **$T$ 日 `08:30` 開盤前**進行正式預測，該因子在無未來洩漏前提下可合法取得的最新時間點列於最末欄。

| # | Key | 中文名稱（單位） | $\mu_j$ | $\sigma_j$ | $W_j = [\text{回測}, \text{震盪}, \text{上攻}]$ | 即時計算邏輯（`scenarioFactors()`） | 現行來源 & 市場時區 | $T$ 日 `08:30` 可用基準 |
|---:|---|---|---:|---:|---|---|---|---|
| 0 | `txNight` | 台指期夜盤漲跌（`%`） | `0.0726` | `0.9227` | `[-0.546, -0.08, 0.626]` | `isNightStamp(nq,'futures') ? nq.change : (nightPrev.TX.after.close / settle - 1)*100` | TradingView `TAIFEX:TXF...` / TAIFEX MIS（`Asia/Taipei`） | $T-1$ `15:00`～$T$ `05:00` 夜盤收盤 |
| 1 | `txSpreadSpot` | 台指期夜盤相對現貨收盤價差（`%`） | `-0.0625` | `1.0071` | `[-0.4, 0.057, 0.344]` | `(nq.close / taiex.price - 1)*100`（非即時夜盤時改用 `nightPrev.TX.after.close`） | 期交所夜盤 + `TAIEX` 現貨（`Asia/Taipei`） | $T$ `05:00` 夜盤價 ÷ $T-1$ `13:30` 加權收盤 |
| 2 | `cdfNight` | 台積電期貨夜盤漲跌（`%`） | `0.1343` | `1.5519` | `[-0.057, 0.193, -0.136]` | `isNightStamp(cdf,'stock') ? cdf.change : (nightPrev.CDF.after.close / settle - 1)*100` | TradingView `TAIFEX:CDF...` / TAIFEX MIS（`Asia/Taipei`） | $T-1$ `17:25`～$T$ `05:00` 夜盤收盤 |
| 3 | `soxRet` | 費城半導體漲跌（`%`） | `0.1581` | `2.4404` | `[-0.132, 0.026, 0.106]` | `state.risk.sox?.change` | TradingView `TVC:SOX`（`America/New_York`） | 美股 $T-1$ 收盤（約台北 $T$ `05:00`／冬令 `06:00`） |
| 4 | `adrGap` | 台積電ADR換算溢價（相對現股昨收，`%`） | `10.5988` | `7.162` | `[-0.15, -0.077, 0.227]` | `((tsm.close * fx.price / 5) / tsmc.prevClose - 1)*100` | TradingView `NYSE:TSM`（美東）+ `FX_IDC:USDTWD` + `2330` 昨收 | 美東 $T-1$ 收盤價 + 台北 $T$ `08:30` 前匯率 + `2330` $T-1$ 收盤 |
| 5 | `vixRet` | VIX 漲跌（`%`） | `0.1936` | `8.4117` | `[0.077, -0.016, -0.062]` | `state.risk.vix?.change` | TradingView `TVC:VIX`（`America/New_York`） | 美股 $T-1$ 收盤（台北 $T$ `05:00`/`06:00` 後穩定） |
| 6 | `vixLevel` | VIX 水準 | `20.0097` | `7.3296` | `[0.134, -0.148, 0.014]` | `state.risk.vix?.close` | TradingView `TVC:VIX`（`America/New_York`） | 同上 |
| 7 | `dxyRet` | 美元指數 DXY 漲跌（`%`） | `0.0074` | `0.4177` | `[0.16, -0.003, -0.157]` | `state.risk.dxy?.change` | TradingView `TVC:DXY`（國際 24h） | 台北 $T$ `08:30` 前最新電子報價（回測應對齊美東收盤日） |
| 8 | `fxRet` | 美元兌台幣變化（正=台幣貶，`%`） | `0.0041` | `0.3935` | `[-0.019, -0.05, 0.068]` | `state.cards['USDTWD']?.changePct` | TradingView `FX_IDC:USDTWD`（全球外匯） | 台北 $T$ `08:30` 前報價（台北匯市未開前為離岸報價；回測用日線收盤） |
| 9 | `oilRet` | 國際油價（WTI）漲跌（`%`） | `-0.1577` | `8.1696` | `[-0.19, 0.055, 0.135]` | `state.risk.wti?.change` | TradingView `TVC:USOIL`（`America/New_York` 場內／電子） | 台北 $T$ `08:30` 前報價（結算為美東 $T-1$ `14:30`） |
| 10 | `oiNet` | 外資台指期未平倉淨口數（`萬口`） | `-0.7575` | `3.6514` | `[-0.296, 0.099, 0.197]` | `state.foreignOi.at(-1).net / 10000` | 期交所盤後／FinMind `TaiwanFuturesInstitutionalInvestors`（`Asia/Taipei`） | 台股 $T-1$ 盤後約 `15:00` 公布（$T$ `08:30` 可得） |
| 11 | `oiChange` | 外資未平倉較前日增減（`千口`） | `-0.0747` | `3.1708` | `[-0.047, -0.046, 0.094]` | `(foreignOi.at(-1).net - foreignOi.at(-2).net) / 1000` | 同上（須至少 2 個交易日） | 台股 $T-1$ 盤後公布值減 $T-2$ 盤後值 |
| 12 | `instTotal` | 三大法人買賣超合計（上市，`億`） | `-37.8311` | `307.9981` | `[-0.143, -0.01, 0.153]` | `state.instTotal.at(-1)[1]` | TWSE `BFI82U`／FinMind `TaiwanStockTotalInstitutionalInvestors`（`Asia/Taipei`） | 台股 $T-1$ 盤後約 `15:00`–`15:30` 公布（$T$ `08:30` 可得） |
| 13 | `tnxBp` | 美債10年殖利率日變化（`bp`） | `0.1151` | `5.8313` | `[0.113, -0.015, -0.098]` | `(y10.close - y10.close/(1 + y10.change/100))*100` | TradingView `TVC:US10Y`（`America/New_York`） | 美債 $T-1$ 紐約收盤（台北 $T$ `05:00`/`06:00` 後） |
| 14 | `bias20` | 加權 MA20 乖離（`%`） | `0.705` | `3.2396` | `[-0.138, -0.009, 0.148]` | `taiex.judge.bias20`（`(close/SMA20 - 1)*100`） | `TAIEX` 日線（`TWSE`/`Yahoo`/`TradingView`） | 盤前應為 $T-1$ 收盤值（注意：現行盤中混入當日未收盤價） |
| 15 | `ret5` | 加權近5日漲跌（`%`） | `0.3989` | `2.9512` | `[0.154, -0.016, -0.138]` | `(c.at(-1)/c.at(-6) - 1)*100` | `TAIEX` 日線 | 盤前應為 $T-1$ 收盤對 $T-6$ 收盤報酬率 |
| 16 | `volRatioPrev` | 加權昨日量比（對20日均量，`倍`） | `1.0183` | `0.2048` | `[-0.116, -0.067, 0.182]` | `vols.at(-2) / mean(vols.slice(-21, -1))`（註：見第六節口徑檢討） | `TAIEX` 日線成交金額/量（TWSE `FMTQIK`／Yahoo） | $T-1$ 收盤後可得；**註**：`vols.at(-2)` 於盤前未合併日線時實為 $T-2$ |
| 17 | `realVol20` | 加權20日波動（日報酬標準差，`%`） | `1.1266` | `0.61` | `[-0.03, 0.171, -0.141]` | 最近 20 根相鄰報酬 `std`（母體標準差 `/ 20`） | `TAIEX` 日線 | 盤前應為截自 $T-1$ 收盤的近 20 日報酬標準差 |

截距項：`MODEL.b = [-0.309, 0.695, -0.386]`。  
事件風險清單：`EVENTS`（[app.js](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L594-L597)）僅硬編碼 2027 年 1–2 月 5 筆事件，命中時將收縮係數額外加 `+0.1`。

---

## 五、現行係數與 OOS 績效的來源查核結論

1. **係數來源**：`MODEL.baseRates`、`mu`、`sd`、`W`、`b`、`alpha`（[app.js](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L507-L516)）直接拷貝自交接包 [公開版-index.html](file:///G:/ai/stock-dashboard-handoff/公開版-index.html#L596-L605)。交接包說明檔 [規格與歷程-stock-dashboard.md](file:///G:/ai/stock-dashboard-handoff/規格與歷程-stock-dashboard.md#L7) 僅有文字敘述（「正規化多項邏輯迴歸、18因子…回測2019–2026共1,915日、walk-forward樣本外2022–2026 n=1,186命中57.8% vs基準45.7%、Brier0.531 vs0.653」），**整個工作區與交接包均找不到原始訓練程式、超參數設定、切分邊界或原始特徵矩陣**。
2. **`MODEL.oos` 計算來源**：無對應腳本或實驗產出可驗證 `n=1186, acc=57.8%, baseAcc=45.7%, brier=0.531, baseBrier=0.653`。
3. **時間合理性疑點**：在盤點當下（`2026-12-18`），`MODEL` 記載 `trainStart='2019-01-02'`、`trainEnd='2026-12-11'`、`sampleN=1915`，且宣稱 OOS `2022–2026` 期間共 `1186` 筆。然而若訓練端點包含 `2026-12-11`，則單一組 `mu/sd/W/b` 若係全期訓練取得，便可能存在跨期標準化或全樣本資訊滲漏風險（因無訓練腳本，無法確認該 OOS 數字究竟是否為嚴格逐期凍結的 Walk-Forward 結果）。

---

## 六、本機快照與外部歷史資料可用性盤點

### 6.1 本機儲存庫現有資料（[base_snap.json](file:///G:/ai/workspace/stock-dashboard/data/base_snap.json) 與 `data/`）

| 本機資料項目 | 現有筆數 / 涵蓋區間 | 是否足夠支持 P3-B Walk-Forward 回測 |
|---|---|---|
| `cards.TAIEX.bars` | `135` 筆（`2026-06-01` ～ `2026-12-15`） | **不足**：僅約半年，扣掉 20 日暖機僅 ~114 日，無法支撐跨年度切分 |
| `cards['2330'].bars` | `135` 筆（`2026-06-01` ～ `2026-12-15`） | **不足** |
| `risk`（`sox/vix/dxy/wti/tsm/y10`） | 僅 `1` 筆最新快照（無日期歷史陣列） | **無歷史序列** |
| `foreignOi` | `5` 筆（`2026-12-09` ～ `2026-12-15`） | **嚴重不足** |
| `instTotal` | `5` 筆（`2026-12-09` ～ `2026-12-15`） | **嚴重不足** |
| `nightPrev`（`TX`, `CDF`） | 各 `3` 筆（`2026-12-11` ～ `2026-12-15`） | **嚴重不足** |
| `data/sector_cache/` | `20` 檔（`2026-11-23` ～ `2026-12-18`） | 僅含類股法人流向，非模型 18 因子之一 |
| `data/tw_calendar.json` | `71` 筆 TWSE 官方行事曆事件（`2025–2027`） | **可用於 2025–2027 台股交易日判定**；2019–2024 休市日需額外由歷史日線實際交易日或官方公告對齊 |

**結論**：僅靠本機 `data/base_snap.json` **完全無法重建** 2019–2026 或多年度 Walk-Forward 回測，亦**無法重現**原 `MODEL.oos` 數值。

### 6.2 P3-B 外部歷史資料重建可行性分類

P3-B 建立 [scripts/model_backtest.py](file:///G:/ai/workspace/stock-dashboard/scripts/model_backtest.py) 時，需依資料來源可取得性嚴格分級，**嚴禁以目前資料或未來資料補齊缺失歷史**：

1. **A 類 — 公開歷史日線可重建（目標 `TAIEX` + 12 個日頻因子）**：
   - `TAIEX` 目標與 4 技術因子（`bias20`, `ret5`, `volRatioPrev`, `realVol20`）：Yahoo Finance `^TWII` 歷史日線（或 TWSE 逐月 `MI_5MINS_HIST` / `FMTQIK`；註：TWSE 盤中成交金額與 Yahoo 指數量能單位需驗證一致性，Yahoo `^TWII` `Volume` 單位為股／張指數點需與目標條件一致）。
   - 美股與宏觀 8 因子：`soxRet` (`^SOX`)、`adrGap` (`TSM` + `TWD=X` + `2330.TW`)、`vixRet` / `vixLevel` (`^VIX`)、`dxyRet` (`DX-Y.NYB`)、`fxRet` (`TWD=X`)、`oilRet` (`CL=F`)、`tnxBp` (`^TNX`)，皆可由 Yahoo Finance Chart API 依實際 `exchangeTimezoneName` 取得對應美東／台北日線並精確對齊 `T-1` 美東收盤至台股 `T` 日開盤前。
2. **B 類 — 籌碼與期貨夜盤歷史（6 因子，存在來源限流或歷史長度限制）**：
   - `instTotal`（三大法人買賣超）：TWSE `BFI82U` 按日查詢需逐日請求（數百至上千次 HTTP 請求易受限流），或 FinMind `TaiwanStockTotalInstitutionalInvestors`（目前免費方案易遇 HTTP 402 配額限制）。
   - `oiNet` / `oiChange`（外資台指期未平倉）：TAIFEX 網站對自動化腳本可能有限流／歷史區間查詢成本，FinMind 同樣受 402 限制。
   - `txNight` / `txSpreadSpot` / `cdfNight`（台指期夜盤、台積電期貨夜盤）：**最大歷史缺口風險點**。期交所個股期貨夜盤（如 `CDF` 近年新開放或歷史分段）與歷年近月換月後調整夜盤收盤序列，無法從 Yahoo Finance 取得；若無法從 TAIFEX 官方免費公開端點取得完整多年歷史夜盤序列，P3-B 必須如實記錄各年度的實際覆蓋率，並在缺失時依當時規則觸發 `z=0` 與完整度懲罰收縮 `alpha`（不得造假或事後填補）。
3. **歷史重大事件表（`EVENTS`）**：現行程式僅有 2027 年 5 筆事件，缺乏 2019–2026 歷史非農／CPI／FOMC／法說會清單；P3-B 回測時應預設 `extraShrink = 0` 或明記事件清單缺口，不可事後補寫特定虧損日的虛擬事件。

---

## 七、現行程式實作已識別之時序與口徑風險（供 P3-B / P3-C 處理）

1. **盤中前視口徑混雜**：[`scenarioFactors()`](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L564-L572) 直接使用 `taiex.barsEff`（已由 `mergeDailyAndLiveBar` 併入當日盤中即時價），導致：
   - 盤中時 `bias20`、`ret5`、`realVol20` 與開盤前靜態基準不同；
   - `volRatioPrev` 使用 `vols.at(-2) / mean(vols.slice(-21, -1))`：若盤中 `barsEff` 最後一根 `at(-1)` 是今日未收盤 K 棒，則 `vols.at(-2)` 確實是昨日量；但若在**開盤前**（`barsEff` 尚未併入今日 K 棒，最後一根 `at(-1)` 已經是昨日 `T-1` 收盤），`vols.at(-2)` 實際抓到的卻是 **$T-2$ 前日量**，而非 $T-1$ 昨日量，且 `mean(vols.slice(-21, -1))` 也少算了 $T-1$ 的成交量。
2. **`adrGap` 跨日基準風險**：[`scenarioFactors()`](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L553) 使用 `tsmc.prevClose`，當 `2330` 進入當日盤中即時更新時 `prevClose` 為昨收 $T-1$（正確），但若在盤前 `2330` 仍停在昨收報價且 `q.change_abs` 存在時，`c.prevClose = q.close - q.change_abs` 實為 **$T-2$ 前日收盤**而非昨收 $T-1$，可能使盤前算出的 ADR 溢價錯用前日現股價格為分母。
3. **鎖定視窗未接官方休市日曆**：[`syncScenarioLocks()`](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L635) 僅檢查 `ses.weekday` 與 `08:30–08:59`，未使用 P0 已建置的 `sessionInfo().isTradingDay`（休市日如國定假日、颱風假仍會允許鎖定）。
4. **模型介面未呈現驗證狀態警告**：現行 UI（[app.js](file:///G:/ai/workspace/stock-dashboard/frontend/app.js#L699-L700)）直接將未經本機回測複核的 `MODEL.oos` 數值顯示於畫面上，缺乏「尚未驗證」狀態控管（將於 P3-C 依規範修正）。
