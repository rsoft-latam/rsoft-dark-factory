"""Stage 4 additions of the page. Usage: dash4.py <image> <port> <folder>"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "starfield-buildathon-2026/challenges/exposure/test"))
import world_4 as W
from svc import Svc
from playwright.sync_api import sync_playwright
image, port, out = sys.argv[1], int(sys.argv[2]), Path(sys.argv[3]); out.mkdir(parents=True, exist_ok=True); bad = []
s = Svc(image, f"reviewer-dash4-{port}", port); base = f"http://127.0.0.1:{port}"
def check(n, ok, info=""): print("ok  " if ok else "FAIL", n, "" if ok else str(info)[:500], flush=True); ok or bad.append(n)
T = lambda t: f'[data-testid="{t}"]'
SUM = {"day": "summary-day", "open_exposures": "summary-open-exposures", "overdue": "summary-overdue", "exploited_open": "summary-exploited-open", "risk": "summary-risk"}
READ = """() => [...document.querySelector('[data-testid="exposures"]').children].map(r => { const id = r.dataset.testid; const g = x => r.querySelector(`[data-testid="${id}-${x}"]`).innerText.trim(); return [id.replace(/^exposure-/, ''), g('package'), g('version'), g('due'), g('state')] })"""
try:
    w = W.World(W.make_quarter(4444, days=45), W.Http(base))
    for _ in range(43): w.step()
    ops = w.ops; api = lambda p: s.raw("GET", p, ops)[1]
    d0 = api("/exposures?limit=3")["exposures"][0]; s.raw("POST", "/acceptances", ops, "da", {"deployment_id": d0["deployment_id"], "advisory_id": d0["advisory_id"], "until": w.accepted + 5, "day": w.accepted})
    # a day on which "now" and "then" differ
    differ = next(d for d in range(w.accepted - 3, 5, -1) if api(f"/summary?as_of={d}") != api(f"/summary?as_of={d}&known={d}"))
    def rows(q): return [[f"{r['deployment_id']}/{r['advisory_id']}", f"{r['ecosystem']} {r['package']}", r["version"], str(r["fix_by"]), "exploited" if r["exploited"] else "overdue" if r["overdue"] else "open"] for r in api("/exposures?limit=50" + q)["exposures"]]
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        for label, size in (("wide", (1440, 900)), ("narrow", (390, 844))):
            p = b.new_page(viewport={"width": size[0], "height": size[1]}); errors = []; p.on("pageerror", lambda e: errors.append(str(e)))
            def shows(q):
                want = rows(q); su = api("/summary?x=1" + q)
                for _ in range(30):
                    if p.locator(T("summary-day")).is_visible() and p.evaluate(READ) == want and all(p.inner_text(T(v)).strip() == str(su[k]) for k, v in SUM.items()): return True
                    p.wait_for_timeout(100)
                return False
            shot = lambda n: p.screenshot(path=str(out / f"{label}-{n}.png"))
            p.goto(base + "/dashboard"); p.fill(T("dashboard-token"), ops); p.click(T("dashboard-open")); check(f"{label}: the present", shows("")); p.wait_for_timeout(400); shot("30-present")
            row = p.locator(T(f"exposure-{d0['deployment_id']}/{d0['advisory_id']}")); check(f"{label}: accepted row says until when, state stays a spec word", f"until day {w.accepted + 5}" in row.inner_text() and p.inner_text(T(f"exposure-{d0['deployment_id']}/{d0['advisory_id']}-state")).strip() in ("exploited", "overdue", "open"), row.inner_text()); row.scroll_into_view_if_needed(); shot("31-accepted"); p.evaluate("scrollTo(0,0)")
            ids = p.evaluate("[...document.querySelectorAll('[data-testid]')].map(e => e.dataset.testid)"); check(f"{label}: ids once", len(ids) == len(set(ids)))
            def go(day):
                if p.locator("#jump").is_visible(): p.fill("#jump", str(day)); p.keyboard.press("Enter"); return
                if not p.locator("#day-form").is_visible(): p.click("#look-back", timeout=3000)
                p.fill("#day", str(day)); p.keyboard.press("Enter")
            go(differ); check(f"{label}: day {differ} as known now", shows(f"&as_of={differ}")); p.wait_for_timeout(300); shot("32-past-now"); print("     says:", " | ".join(x for x in p.inner_text("#past").split("\n") if x))
            p.check("#known-then"); check(f"{label}: day {differ} as it was known", shows(f"&as_of={differ}&known={differ}")); p.wait_for_timeout(300); shot("33-past-then"); print("     says:", " | ".join(x for x in p.inner_text("#past").split("\n") if x)); check(f"{label}: no sideways overflow", p.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            go(differ - 4); check(f"{label}: jump to day {differ - 4}", shows(f"&as_of={differ - 4}&known={differ - 4}") or shows(f"&as_of={differ - 4}")); p.check("#known-now"); check(f"{label}: back to what is known now", shows(f"&as_of={differ - 4}")); go(differ); shows(f"&as_of={differ}")
            p.select_option(T("exposures-ecosystem"), "wren"); check(f"{label}: filter there", shows(f"&as_of={differ}&ecosystem=wren")); p.select_option(T("exposures-ecosystem"), "")
            p.click("#present"); check(f"{label}: back to the present", shows("") and not p.locator("#past").is_visible()); check(f"{label}: no script error", not errors, errors); p.close()
        b.close()
finally: s.rm()
print("FAILED" if bad else "ALL PASS", bad)
