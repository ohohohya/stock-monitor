# Targeted Upgrade Spec for Existing `frontend/` (`template.html`, `styles.css`, `app.js`)
Upgrade the extracted baseline files IN PLACE inside `G:\ai\workspace\stock-dashboard\frontend\`. Preserve ALL existing working features (`indicators`, `judge`, `sparkSVG`, `lineChartSVG`, `SNAP.sector`, `SNAP.etf`, `FinMind`, `TDCC`, `Jin10`, `FinancialJuice`, `OpenCC`, `MyMemory`, `sameEvent`, `openAdd`, `renderCompare`, `renderEtfCompare`, `renderVerify`). Do NOT read parent directories.

## 1. Night Flip Live Update Fix (CRITICAL)
- In `template.html` / `app.js`: keep `<div class="flip-scene" data-card="${w.code}"><div class="flip-inner${flipped?' flipped':''}"><div class="flip-face"><div class="js-front-wrap">...</div></div>${flippable?`<div class="flip-face flip-back"><div class="js-back-wrap">...</div></div>`:''}</div></div>`.
- Track `lastGridSignature = JSON.stringify([visible.map(c=>c.watch.code), state.filter, state.sort, state.editMode])`. `renderCards()` ONLY rebuilds `#cardgrid.innerHTML` when `sig !== lastGridSignature`; otherwise call `patchCardsInPlace(visible)` which updates `.js-front-wrap` and `.js-back-wrap` inside `[data-card="${code}"]` without recreating `.flip-scene` or `.flip-inner` (preserving `.flipped` and scroll position!).
- Store `data-tick-sig` on `.js-front-price` and `.js-night-price` (with `price + '|' + update_time + '|' + checkTime`); add `.tick-flash` class briefly whenever price or trade timestamp changes.
- Deterministic Taipei time: rewrite `tpParts(ms)`, `tpNow()`, `stampOf(ms)`, `isNightStamp(q,kind)`, and `nearContract()` using `Intl.DateTimeFormat('en-US',{timeZone:'Asia/Taipei',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',weekday:'short'}).formatToParts(...)`. In `nearContract()`, include `taifexCode:'ABCDEFGHIJKL'[m-1]`.
- In `tvBatch(symbols)`: add `?_=${Date.now()}` and `cache:'no-store'` to `fetchTO`; add monotonic `let quoteReqSeq=0` inside `refreshQuotes()` so stale responses are ignored. Update `state.lastQuoteCheckAt = Date.now()` on every completed cycle.
- For `TX` front face at night (`txNightFront`): keep day bar close/date on front (`c.frontQuoteAt`), do NOT overwrite front `quoteAt` with night `update_time`.
- In `cardBack`: display `合約 ${q.contract}（${taifexCode}碼）・到期 ${q.expiry}` + `成交 ${qDate}` + `檢查 ${stampOf(state.lastQuoteCheckAt).slice(11)}`. Reconcile `ref = q.change_abs!=null ? q.close - q.change_abs : null` against `q.change` (`Math.abs(((q.close-ref)/ref*100)-q.change) <= 0.12`); show `<span class="recon-ok">✓ 對帳相符</span>` or hide ref and show `<span class="recon-bad">⚠ 對帳異常</span>`.
- Use `NIGHT_MAP = SNAP.nightMap || ...`, `LS_KEY = CFG.storageKey || 'tw-stock-dashboard-public-v2'`, and sanitize `loadWatch()` items by merging with `DEFAULT_WATCH` metadata (`kind`, `tv`, `fm`, `dec`).

## 2. Scenario Bar Color Fix & Private Lock (`CFG.enableScenarioLock`)
- FIX `renderScenario()` bar & legend colors (紅漲綠跌): `補量上攻` = `#d92d20` (`var(--up)`), `區間震盪` = `#e8a100`, `弱勢回測` = `#079455` (`var(--down)`).
- If `CFG.enableScenarioLock`:
  - Persist daily locks in `localStorage` (`CFG.scenarioLockStorageKey`).
  - Auto-lock today on weekdays `08:30–08:59` Taipei; manual lock button ONLY allowed inside `08:30–08:59` (outside window shows refusal notice `僅限交易日 08:30–08:59 鎖定正式預測，不可盤中/盤後補造`).
  - Auto-verify locked days after `13:35` using TAIEX `barsEff` (`ret <= -0.5` -> 弱勢回測; `ret >= 0.5 && volRatio >= 0.9` -> 補量上攻; else 區間震盪), compute rolling hit rate & Brier score, render history table + JSON export/import.
- If `!CFG.enableScenarioLock`: label `即時推估 ${state.scenario.at}・公開版無伺服器 08:35 鎖定與核對紀錄`.

## 3. Portfolio & Look-Through Section (`#sec-portfolio`)
- Add nav jump button `<button data-nav="portfolio">持股損益</button>` (or `我的持股` in public mode) and collapsible `<section id="sec-portfolio" class="aux">` with `#aux-portfolio` (`openAux.portfolio = !!CFG.defaultPortfolioOpen`).
- Read/write `localStorage` (`CFG.portfolioStorageKey`), initialized from `CFG.defaultPortfolio` if provided and storage empty, else `{holdings:[], cash:null, targetExposurePct:[75,85]}`. NO login/register UI anywhere.
- Render summary (總資產、股票市值與水位% vs 目標 75-85%、現金與現金%、總未實現損益紅漲綠跌), editable holdings table (with `hedge` & `breakeven` status badge), look-through exposure combining non-hedge ETF holdings via `SNAP.etf[code].holdings` (`hedge` listed separately), add/edit/delete/cash/JSON export/import/clear.

## 4. Polish & Extra Features
- Persist `transCache` in `localStorage` (`tw-stock-trans-cache-v1`).
- Show expected latest trading day beside Sector Rotation heading (`預期最新交易日 YYYY-MM-DD`).
- If `CFG.enableLatestJsonImport`: add `匯入 latest.json 交叉查核` button + file modal in `#sec-verify` comparing `meta/tw_index/tw_futures/tw_equities/anomalies/validation_warnings` vs live cards.
- Update `#footer-note` dynamically for `CFG.mode` (`private` vs `public`). Ensure mobile 390px has zero horizontal overflow (`overflow-x:clip` on `.wrap`, `min-width:0` on `.stockcard`).
