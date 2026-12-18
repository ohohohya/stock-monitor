# Cloudflare 免費中繼部署教學（2 分鐘完成）

這個 `worker.js` 是純唯讀公開行情中繼（不含任何個資或持股，免費額度 **每天 10 萬次請求**、免綁信用卡、全球不休眠）。部署後，公開版上傳到 GitHub Pages 就能隨時按刷新拿到全部最新資料（含金十 / FinancialJuice 快訊、`TX` / `TPEX` / 個股 5 分 K、ETF 即時淨值與折溢價、外資未平倉與上櫃板塊法人）。

## 步驟一：建立 Worker
1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com/)（若尚未註冊可免費申請）。
2. 左側選單點選 **Compute (Workers) → Workers & Pages**（或 **Workers & Pages**）。
3. 點擊 **Create** → **Create Worker**（不要選 Pages）。
4. 名稱取好辨識的名字（例如 `tw-stock-relay`），點 **Deploy**。

## 步驟二：貼上程式碼
1. 建立完成後點 **Edit code**（編輯程式碼）。
2. 把編輯器內預設程式碼**全選刪除**。
3. 打開本機檔案 [worker.js](file:///G:/ai/workspace/stock-dashboard/worker/worker.js)，全選複製並貼進 Cloudflare 編輯器。
4. 點右上角 **Deploy** 儲存並發佈。

## 步驟三：測試網址是否正常
1. 複製 Cloudflare 給你的網址（格式像 `https://tw-stock-relay.你的帳號.workers.dev`）。
2. 在瀏覽器打開 `https://tw-stock-relay.你的帳號.workers.dev/health`，只要看到 `{"ok":true,"time":"..."}` 就表示成功了。

## 步驟四：貼回儀表板或打包公開版
- **免重新打包測試**：打開儀表板 → 展開「資料查核總覽」→ 在最上方「即時中繼設定」貼上這串網址並點「儲存並立即刷新」。
- **正式打包 GitHub Pages 公開版**：把這串網址告訴 Antigravity，或執行：
  ```powershell
  uv run --directory G:\ai\workspace\stock-dashboard python scripts/build.py --target public --proxy-url https://tw-stock-relay.你的帳號.workers.dev
  ```
  即可產出內建你專屬中繼網址的 `dist/public/index.html`！
