"""The ecosystem tiles, the list, the urgent list and the select must always speak of the same ecosystem."""
import re, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "starfield-buildathon-2026/challenges/exposure/test"))
import world_2 as W
from svc import Svc
from playwright.sync_api import sync_playwright
s = Svc(sys.argv[1], "reviewer-tiles", int(sys.argv[2])); base = f"http://127.0.0.1:{sys.argv[2]}"; bad = []
def check(n, ok, info=""):
    print("ok  " if ok else "FAIL", n, "" if ok else str(info)[:400]); ok or bad.append(n)
T = lambda t: f'[data-testid="{t}"]'
try:
    w = W.World(W.make_quarter(77, days=35), W.Http(base))
    for _ in range(34): w.step()
    rows, after = [], ""
    while True:
        p = s.raw("GET", "/exposures?limit=500" + after, w.ops)[1]; rows += p["exposures"]
        if not p["has_more"]: break
        after = f"&after={rows[-1]['deployment_id']}/{rows[-1]['advisory_id']}"
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        for size in ((1440, 900), (390, 844)):
            p = b.new_page(viewport={"width": size[0], "height": size[1]}); p.goto(base + "/dashboard"); p.fill(T("dashboard-token"), w.ops); p.click(T("dashboard-open")); p.wait_for_function("() => document.querySelectorAll('.tile').length === 4 && /[0-9]+ open/.test(document.querySelector('.tile').innerText)")
            view = lambda: p.evaluate("""() => ({sel: document.querySelector('[data-testid="exposures-ecosystem"]').value, pressed: [...document.querySelectorAll('.tile[aria-pressed=true]')].map(t => t.dataset.ecosystem), list: [...new Set([...document.querySelectorAll('#exposures [data-testid$="-package"]')].map(e => e.innerText.split(' ')[0]))], urgent: [...new Set([...document.querySelectorAll('#urgent-rows .cell-package')].map(e => e.innerText.split(' ')[0]))]})""")
            for e in ("plain", "wren", "heron", "crane"):
                mine = [r for r in rows if r["ecosystem"] == e]; text = p.inner_text(f".tile[data-ecosystem={e}]"); want = [len(mine), sum(r["exploited"] for r in mine), sum(r["overdue"] for r in mine)]
                check(f"{size[0]} {e}: counts {want}", [int(x) for x in re.findall(r"(\d+) (?:open|exploited|overdue)", text)] == want, text)
                p.click(f".tile[data-ecosystem={e}]"); p.wait_for_timeout(350); v = view(); check(f"{size[0]} {e}: tile, select, list and urgent list agree", v["sel"] == e and v["pressed"] == [e] and set(v["list"]) <= {e} and set(v["urgent"]) <= {e}, v)
            p.click(".tile[data-ecosystem=crane]"); p.wait_for_timeout(350); v = view(); check(f"{size[0]} pressing again shows every ecosystem", v["sel"] == "" and v["pressed"] == [] and len(v["list"]) > 1, v)
            p.select_option(T("exposures-ecosystem"), "wren"); p.wait_for_timeout(350); v = view(); check(f"{size[0]} the select moves the tile", v["pressed"] == ["wren"] and set(v["list"]) <= {"wren"}, v)
            p.select_option(T("exposures-ecosystem"), ""); p.wait_for_timeout(300); held = []; pat = re.compile(r".*limit=500.*")
            p.route(pat, lambda r: held.append(r)); p.click(T("dashboard-refresh")); p.wait_for_timeout(300); p.select_option(T("exposures-ecosystem"), "heron"); p.wait_for_timeout(300); mid = view(); p.unroute(pat)
            for r in held:
                try: r.continue_()
                except Exception: pass
            p.wait_for_timeout(1200); v = view(); check(f"{size[0]} choosing while the counts are read", mid["sel"] == "heron" and set(mid["list"]) <= {"heron"} and v["sel"] == "heron" and v["pressed"] == ["heron"] and set(v["urgent"]) <= {"heron"} and "open" in p.inner_text(".tile[data-ecosystem=plain]"), (mid, v))
            if size[0] == 390: h = p.evaluate("document.querySelector('header').getBoundingClientRect().height"); check(f"390 token form is small once open ({h:.0f} px)", h < 130)
            p.close()
        b.close()
finally: s.rm()
print("FAILED" if bad else "ALL PASS", bad)
