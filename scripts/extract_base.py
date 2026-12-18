"""Extract baseline template.html, styles.css, and app.js from handoff HTML."""
import re
from pathlib import Path

src = Path(r"G:\ai\stock-dashboard-handoff\公開版-index.html").read_text(encoding="utf-8")
out_dir = Path(r"G:\ai\workspace\stock-dashboard\frontend")

css = re.search(r"<style>(.*?)</style>", src, re.S).group(1)
css += (
    "\n@keyframes tickFlash{0%{background:rgba(245,179,1,.28)}100%{background:transparent}}\n"
    ".tick-flash{animation:tickFlash .9s ease-out}\n"
    ".recon-ok{color:#4ade80;font-weight:700}\n"
    ".recon-bad{color:#f87171;font-weight:700}\n"
)
(out_dir / "styles.css").write_text(css, encoding="utf-8")

js = re.search(r"<script>\n([\s\S]*?)\n</script>\s*</body>", src).group(1)
repl = "const CFG = window.__DASHBOARD_CONFIG__ || {mode:'public'};\nconst SNAP = window.__DASHBOARD_SNAP__ || {};\n"
js = re.sub(r"const SNAP = \{.*?\};\n", lambda _m: repl, js, count=1, flags=re.S)
(out_dir / "app.js").write_text(js, encoding="utf-8")

tpl = src
tpl = re.sub(r"<title>.*?</title>", "<!--INLINE_TITLE-->", tpl, count=1)
tpl = re.sub(r"<style>.*?</style>", "<!--INLINE_CSS-->", tpl, count=1, flags=re.S)
tpl = re.sub(
    r"<script>\n[\s\S]*?</script>\s*</body>",
    "<!--INLINE_CONFIG-->\n<!--INLINE_SNAP-->\n<!--INLINE_JS-->\n</body>",
    tpl,
    count=1,
)
(out_dir / "template.html").write_text(tpl, encoding="utf-8")
print("Extracted:", len(tpl), len(css), len(js))
