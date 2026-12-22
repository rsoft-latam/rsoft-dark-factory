"""The stage-3 additions of the page: via, and an earlier day. Usage: dash3.py <image> <port> <folder>"""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "starfield-buildathon-2026/challenges/exposure/test"))
import world_3 as W
from svc import Svc
from playwright.sync_api import sync_playwright
image, port, out = sys.argv[1], int(sys.argv[2]), Path(sys.argv[3]); out.mkdir(parents=True, exist_ok=True); bad = []
s = Svc(image, f"reviewer-dash3b-{port}", port); base = f"http://127.0.0.1:{port}"
def check(n, ok, info=""):
    print("ok  " if ok else "FAIL", n, "" if ok else str(info)[:500], flush=True); ok or bad.append(n)
T = lambda t: f'[data-testid="{t}"]'
SUM = {"day": "summary-day", "open_exposures": "summary-open-exposures", "overdue": "summary-overdue", "exploited_open": "summary-exploited-open", "risk": "summary-risk"}
READ = """() => [...document.querySelector('[data-testid="exposures"]').children].map(r => { const id = r.dataset.testid; const g = x => r.querySelector(`[data-testid="${id}-${x}"]`).innerText.trim(); return [id.replace(/^exposure-/, ''), g('package'), g('version'), g('due'), g('state')] })"""
try:
    w = W.World(W.make_quarter(4343, days=40), W.Http(base))
    for _ in range(38): w.step()
    ops = w.ops; api = lambda p: s.raw("GET", p, ops)[1]
    def rows(day=None, eco=""):
        q = "/exposures?limit=50" + (f"&as_of={day}" if day is not None else "") + (f"&ecosystem={eco}" if eco else "")
        return [[f"{r['deployment_id']}/{r['advisory_id']}", f"{r['ecosystem']} {r['package']}", r["version"], str(r["fix_by"]), "exploited" if r["exploited"] else "overdue" if r["overdue"] else "open"] for r in api(q)["exposures"]]
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        for label, size in (("wide", (1440, 900)), ("narrow", (390, 844))):
            p = b.new_page(viewport={"width": size[0], "height": size[1]}); errors = []; p.on("pageerror", lambda e: errors.append(str(e)))
            def shows(day, eco=""):
                want = rows(day, eco); su = api("/summary" + (f"?as_of={day}" if day is not None else ""))
                for _ in range(30):
                    if p.locator(T("summary-day")).is_visible() and p.evaluate(READ) == want and all(p.inner_text(T(v)).strip() == str(su[k]) for k, v in SUM.items()): return True
                    p.wait_for_timeout(100)
                return False
            shot = lambda n: p.screenshot(path=str(out / f"{label}-{n}.png")); flat = lambda: p.evaluate("document.documentElement.scrollWidth <= innerWidth")
            p.goto(base + "/dashboard"); p.fill(T("dashboard-token"), ops); p.click(T("dashboard-open"))
            check(f"{label}: opens on the present", shows(None) and not p.locator("#past").is_visible()); p.wait_for_timeout(300); shot("20-present"); p.locator("#table").scroll_into_view_if_needed(); p.mouse.wheel(0, 500); p.wait_for_timeout(200); shot("21-via"); p.evaluate("scrollTo(0,0)")
            deps = api("/exposures?limit=50")["exposures"]; n = sum(x["via"] != [x["package"]] for x in deps); seen = p.evaluate("document.querySelectorAll('[data-testid=\"exposures\"] .via').length"); check(f"{label}: {n} of {len(deps)} rows say what brings the package in", n == seen and n > 0, (n, seen))
            def go(day): 
                if p.locator("#past").is_visible(): p.click("#present"); p.locator("#look-back").wait_for(state="visible")
                if not p.locator("#day-form").is_visible(): p.click("#look-back", timeout=3000)
                p.fill("#day", str(day)); p.keyboard.press("Enter")
            go(17); check(f"{label}: day 17 as the API tells it", shows(17)); check(f"{label}: a past day says so", p.locator("#past").is_visible() and "17" in p.inner_text("#past")); p.wait_for_timeout(300); shot("22-day-17"); check(f"{label}: nothing overflows", flat()); print("     says:", p.inner_text("#past").replace("\n", " | "))
            p.mouse.wheel(0, 1500); p.wait_for_timeout(300); check(f"{label}: still in sight after scrolling", p.evaluate("(() => { const r = document.querySelector('#past').getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight })()")); shot("23-day-17-scrolled"); p.evaluate("scrollTo(0,0)")
            p.select_option(T("exposures-ecosystem"), "wren"); check(f"{label}: filter stays on day 17", shows(17, "wren")); p.click(T("dashboard-refresh")); check(f"{label}: refresh keeps the filter", shows(17, "wren") or shows(None, "wren")); p.select_option(T("exposures-ecosystem"), ""); shows(17)
            p.click("#day-before"); check(f"{label}: day before", shows(16)); p.click("#day-after"); p.wait_for_timeout(100); p.click("#day-after"); check(f"{label}: day after twice", shows(18))
            p.click("#present"); check(f"{label}: back to the present", shows(None) and not p.locator("#past").is_visible())
            for x in ("9999", "-1", ""):
                go(x); p.wait_for_timeout(400); check(f"{label}: day '{x}' gives a message and keeps the present", p.locator("#day-error").is_visible() and shows(None) and not p.locator("#past").is_visible(), p.inner_text("#day-error") if p.locator("#day-error").count() else "")
            shot("24-bad-day"); print("     says:", p.inner_text("#day-error"))
            go(0); check(f"{label}: day 0", shows(0)); shot("25-day-0"); go(10); shows(10); p.fill(T("dashboard-token"), "nope"); p.click(T("dashboard-open")); p.locator(T("dashboard-error")).wait_for(state="visible"); check(f"{label}: a wrong token on a past day hides all", not p.locator(T("summary-day")).is_visible() and not p.locator("#past").is_visible())
            p.fill(T("dashboard-token"), ops); p.click(T("dashboard-open")); check(f"{label}: opening again shows the present", shows(None) and not p.locator("#past").is_visible()); check(f"{label}: no script error", not errors, errors); p.close()
        b.close()
finally: s.rm()
print("FAILED" if bad else "ALL PASS", bad)
