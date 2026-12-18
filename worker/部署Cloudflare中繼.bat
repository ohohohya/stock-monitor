@echo off
chcp 65001 >nul
cd /d "%~dp0"
set WRANGLER_HIDE_BANNER=true
echo === 步驟 1：檢查或進行 Cloudflare 帳號授權 ===
call npx -y wrangler whoami >nul 2>&1
if errorlevel 1 (
  echo 即將開啟瀏覽器進行 Cloudflare 授權，請於瀏覽器點擊 Allow...
  call npx -y wrangler login
  if errorlevel 1 (
    echo [失敗] Cloudflare 授權未完成或逾時，請重新執行此腳本。
    pause
    exit /b 1
  )
)
echo.
echo === 步驟 2：部署 tw-stock-relay Worker ===
call npx -y wrangler deploy
if errorlevel 1 (
  echo [失敗] Worker 部署失敗，請檢查上方訊息。
  pause
  exit /b 1
)
echo.
echo 請複製上方顯示的 https://tw-stock-relay.你的帳號.workers.dev 網址，貼回給 AGY 即可完成公開版打包！
pause
