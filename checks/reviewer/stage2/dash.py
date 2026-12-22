"""The dashboard as a person meets it, in headless Chromium, wide and narrow, with the states the specification and
the handoff name. Screenshots for judging. Usage: dash.py <image> <port> <folder>"""
import json, re, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "starfield-buildathon-2026/challenges/exposure/test")); sys.path.insert(1, str(Path(__file__).resolve().parents[1] / "stage1"))
import world_2 as W
from svc import Svc
from playwright.sync_api import sync_playwright
image, port, out = sys.argv[1], int(sys.argv[2]), Path(sys.argv[3]); out.mkdir(parents=True, exist_ok=True)
fails = []
def check(n, ok, info=""):
    print(("ok   " if ok else "FAIL ") + n, "" if ok else str(info)[:500], flush=True)
    if not ok: fails.append(n)
T = lambda t: f'[data-testid="{t}"]'
SUM = {"day": "summary-day", "open_exposures": "summary-open-exposures", "overdue": "summary-overdue", "exploited_open": "summary-exploited-open", "risk": "summary-risk"}
s = Svc(image, f"reviewer-dash-{port}", port); base = f"http://127.0.0.1:{port}"
try:
    # a real quarter, 40 days in, small enough to know
    q = W.make_quarter(4242, days=45); h = W.Http(base); w = W.World(q, h)
    for _ in range(40): w.step()
    ops = w.ops; team = next(iter(w.team_tokens.values()))
    api = lambda p, t=ops: s.raw("GET", p, t)[1]
    def expect(eco=""):
        rows = api("/exposures?limit=50" + (f"&ecosystem={eco}" if eco else ""))["exposures"]
        return [(f"{r['deployment_id']}/{r['advisory_id']}", f"{r['ecosystem']} {r['package']}", r["version"], str(r["fix_by"]), "exploited" if r["exploited"] else "overdue" if r["overdue"] else "open") for r in rows]
    READ = """() => { const c = document.querySelector('[data-testid="exposures"]'); if (!c) return null; return [...c.children].map(r => { const id = r.dataset.testid || ''; const g = x => { const e = r.querySelector(`[data-testid="${id}-${x}"]`); return e ? e.innerText.trim() : null }; return [id.replace(/^exposure-/, ''), g('package'), g('version'), g('due'), g('state')] }) }"""
    VISIBLE = """() => [...document.querySelectorAll('[data-testid^="summary-"],[data-testid^="exposure-"]')].filter(e => e.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}) && e.getClientRects().length).map(e => e.dataset.testid)"""
    with sync_playwright() as pw:
        br = pw.chromium.launch()
        for label, size in (("wide", (1440, 900)), ("narrow", (390, 844))):
            ctx = br.new_context(viewport={"width": size[0], "height": size[1]}); page = ctx.new_page(); hosts, errors, urls = set(), [], []
            page.on("request", lambda r: (hosts.add(re.sub(r"^(\w+://[^/]*).*", r"\1", r.url)), urls.append(r.url))); page.on("pageerror", lambda e: errors.append(str(e))); page.on("console", lambda m: m.type == "error" and errors.append(m.text))
            shot = lambda n: page.screenshot(path=str(out / f"{label}-{n}.png"), full_page=True)
            wide = lambda n: check(f"{label}: nothing overflows sideways ({n})", page.evaluate("document.documentElement.scrollWidth <= innerWidth"), page.evaluate("document.documentElement.scrollWidth"))
            hidden = lambda n: check(f"{label}: no fleet element visible ({n})", page.evaluate(VISIBLE) == [], page.evaluate(VISIBLE)[:5])
            def settled(want, eco=""):
                try: page.wait_for_function("(w) => JSON.stringify((" + READ + ")()) === w", arg=json.dumps([list(x) for x in want], separators=(",", ":"), ensure_ascii=False), timeout=5000); return True
                except Exception: return False
            r = page.goto(base + "/dashboard"); check(f"{label}: page 200", r.status == 200); page.wait_for_timeout(200); shot("01-arrive"); hidden("before opening"); wide("before opening")
            check(f"{label}: error absent before opening", not page.locator(T("dashboard-error")).is_visible())
            for n, tok in (("wrong", "nope"), ("team", team), ("feed", w.feed), ("empty", "")):
                page.fill(T("dashboard-token"), tok); page.click(T("dashboard-open")); page.locator(T("dashboard-error")).wait_for(state="visible", timeout=4000)
                check(f"{label}: {n} token gives a message", len(page.locator(T("dashboard-error")).inner_text().strip()) > 5); hidden(n + " token")
                if n in ("wrong", "team"): shot("02-" + n + "-token"); print("     says:", page.locator(T("dashboard-error")).inner_text().strip()[:200])
            page.route("**/*", lambda route: (time.sleep(0.7), route.continue_()) if "/dashboard" not in route.request.url else route.continue_())
            page.fill(T("dashboard-token"), ops); page.focus(T("dashboard-token")); page.keyboard.press("Enter"); page.wait_for_timeout(250); shot("03-loading")
            check(f"{label}: no error while a right token loads", not page.locator(T("dashboard-error")).is_visible())
            opened = settled(expect()); page.unroute("**/*")
            if not opened: print("     Enter in the token field did not open it"); page.click(T("dashboard-open")); opened = settled(expect())
            check(f"{label}: first 50 rows as the API lists them", opened, (page.evaluate(READ) or [])[:2]); shot("04-open"); wide("open")
            page.screenshot(path=str(out / f"{label}-04-open-first-screen.png"))
            want = {v: str(api("/summary")[k]) for k, v in SUM.items()}; got = {v: page.locator(T(v)).inner_text().strip() for v in want}; check(f"{label}: summary as plain integers", got == want, (got, want))
            opts = page.evaluate("[...document.querySelector('[data-testid=\"exposures-ecosystem\"]').options].map(o => o.value)"); check(f"{label}: five options", sorted(opts) == sorted(["", "plain", "wren", "heron", "crane"]), opts)
            for eco in ("wren", "heron", "crane", "plain"):
                page.select_option(T("exposures-ecosystem"), eco); check(f"{label}: filter {eco}", settled(expect(eco)), (page.evaluate(READ) or [])[:2])
            shot("05-filtered")
            page.select_option(T("exposures-ecosystem"), ""); settled(expect())
            # a reader that looks for the spec's ids finds each once, and nothing else that looks like one
            ids = page.evaluate("[...document.querySelectorAll('[data-testid]')].map(e => e.dataset.testid)")
            spec = {"dashboard-token", "dashboard-open", "dashboard-refresh", "dashboard-error", "exposures-ecosystem", "exposures", *SUM.values()} | {f"exposure-{r[0]}{p}" for r in expect() for p in ("", "-package", "-version", "-due", "-state")}
            check(f"{label}: every id once, none beyond the spec's", len(ids) == len(set(ids)) and set(ids) <= spec and spec - set(ids) <= {"dashboard-error"}, (sorted(set(ids) - spec)[:5], sorted(spec - set(ids))[:5], [i for i in ids if ids.count(i) > 1][:3]))
            vis = page.evaluate("""() => ['dashboard-token','dashboard-open','dashboard-refresh'].map(t => { const e = document.querySelector(`[data-testid="${t}"]`); const r = e.getBoundingClientRect(); return [t, e.checkVisibility(), r.width > 20 && r.height > 20] })""")
            check(f"{label}: token, open and refresh stay usable once open", all(v[1] and v[2] for v in vis), vis)
            bare = "[...document.querySelectorAll('button')].filter(b => b.checkVisibility() && !(b.innerText.trim() || b.getAttribute('aria-label'))).map(b => b.id || b.outerHTML.slice(0, 80))"
            page.route(re.compile(r".*limit=500.*"), lambda route: route.abort()); page.click(T("dashboard-refresh")); page.wait_for_timeout(600); page.reload(); page.fill(T("dashboard-token"), ops); page.click(T("dashboard-open")); page.wait_for_timeout(900)
            check(f"{label}: no nameless button when the urgent list cannot be read", page.evaluate(bare) == [], page.evaluate(bare)); shot("11-urgent-failed"); check(f"{label}: the spec's rows still show then", page.evaluate(READ) == [list(x) for x in expect()])
            page.unroute(re.compile(r".*limit=500.*")); held = []; page.route(re.compile(r".*limit=500.*"), lambda route: held.append(route)); page.click(T("dashboard-open")); page.wait_for_timeout(600)
            check(f"{label}: no nameless button while the urgent list loads", page.evaluate(bare) == [], page.evaluate(bare)); shot("12-urgent-loading"); page.unroute(re.compile(r".*limit=500.*"))
            for x in held:
                try: x.continue_()
                except Exception: pass
            page.click(T("dashboard-open")); settled(expect()); page.wait_for_timeout(400)
            # a late answer for an older choice must not replace a newer one
            hold = []
            page.route(re.compile(r".*ecosystem=heron.*"), lambda route: hold.append(route)); page.select_option(T("exposures-ecosystem"), "heron"); page.wait_for_timeout(150); page.select_option(T("exposures-ecosystem"), "crane"); ok = settled(expect("crane"))
            for x in hold:
                try: x.continue_()
                except Exception: pass
            page.wait_for_timeout(500); page.unroute(re.compile(r".*ecosystem=heron.*"))
            check(f"{label}: late answer ignored ({len(hold)} held)", ok and page.evaluate(READ) == [list(x) for x in expect("crane")] and page.input_value(T("exposures-ecosystem")) == "crane")
            # refresh: new facts, same token and filter
            if label == "wide":
                d = next(x["deployment_id"] for x in api("/exposures?ecosystem=crane")["exposures"]); a0 = api("/summary")["open_exposures"]; s.raw("POST", f"/deployments/{d}/scans", w.scanner, "dash1", {"day": w.accepted, "packages": []})
            page.click(T("dashboard-refresh")); check(f"{label}: refresh shows new facts and keeps the filter", settled(expect("crane")) and page.input_value(T("exposures-ecosystem")) == "crane" and page.locator(T("summary-open-exposures")).inner_text().strip() == str(api("/summary")["open_exposures"]))
            # wrong token after a good one
            page.fill(T("dashboard-token"), "nope"); page.click(T("dashboard-open")); page.locator(T("dashboard-error")).wait_for(state="visible", timeout=4000); hidden("wrong token after a good one"); shot("06-wrong-after-good")
            page.fill(T("dashboard-token"), ops); page.click(T("dashboard-open")); page.locator(T("summary-day")).wait_for(state="visible"); check(f"{label}: recovers, error gone", not page.locator(T("dashboard-error")).is_visible())
            # keyboard only
            page.reload(); page.keyboard.press("Tab"); seen = []
            for _ in range(8):
                f = page.evaluate("(() => { const e = document.activeElement; const s = getComputedStyle(e); return [e.dataset.testid || e.tagName, s.outlineStyle !== 'none' || s.boxShadow !== 'none'] })()"); seen.append(f)
                if f[0] == "dashboard-token": page.keyboard.type(ops)
                if f[0] == "dashboard-open": page.keyboard.press("Enter"); break
                page.keyboard.press("Tab")
            try: page.locator(T("summary-day")).wait_for(state="visible", timeout=4000); ok = True
            except Exception: ok = False
            check(f"{label}: opens by keyboard, focus visible", ok and all(f[1] for f in seen if f[0].startswith("dashboard")), seen); page.keyboard.press("Tab"); shot("07-keyboard")
            # unreachable
            ctx.set_offline(True); page.click(T("dashboard-refresh")); page.wait_for_timeout(800); shot("08-unreachable"); print("     unreachable, error visible:", page.locator(T("dashboard-error")).is_visible(), page.evaluate(VISIBLE)[:3]); ctx.set_offline(False)
            store = page.evaluate("JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie, location.href])")
            check(f"{label}: token neither stored nor in a URL", ops not in store and not any(ops in u for u in urls), store[:200]); check(f"{label}: no other host", hosts <= {base}, hosts)
            low = page.evaluate("""() => { const lum = c => { const v = c.map(x => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4 }); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2] }; const rgb = s => (s.match(/[\\d.]+/g) || []).map(Number); const bg = e => { for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length === 3 || c[3] > .99) return c.slice(0, 3) } return [255, 255, 255] }; const bad = []; for (const e of document.querySelectorAll('body *')) { if (![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) || !e.checkVisibility()) continue; const s = getComputedStyle(e); if (!s.color.startsWith('rgb')) continue; const a = lum(rgb(s.color).slice(0, 3)), b = lum(bg(e)); const r = (Math.max(a, b) + .05) / (Math.min(a, b) + .05); if (r < 4.5) bad.push([e.innerText.slice(0, 30), r.toFixed(2), s.color]) } return bad }""")
            check(f"{label}: text contrast 4.5 or more", not low, low[:5]); print("     page errors:", errors[:4]); ctx.close()
        # empty fleet, and none in one ecosystem
        assert s.raw("POST", "/_test/reset", body=q["reset"])[0] == 204; o0 = q["reset"]["ops_token"]
        for label, size in (("wide", (1440, 900)), ("narrow", (390, 844))):
            ctx = br.new_context(viewport={"width": size[0], "height": size[1]}); page = ctx.new_page(); page.goto(base + "/dashboard"); page.fill(T("dashboard-token"), o0); page.click(T("dashboard-open")); page.locator(T("summary-day")).wait_for(state="visible")
            check(f"{label}: empty fleet: zeros and no child in exposures", page.locator(T("summary-risk")).inner_text().strip() == "0" and page.evaluate(READ) == [], page.evaluate(READ)); page.screenshot(path=str(out / f"{label}-09-empty.png"), full_page=True)
            page.select_option(T("exposures-ecosystem"), "heron"); page.wait_for_timeout(400); check(f"{label}: none in the ecosystem: no child", page.evaluate(READ) == []); page.screenshot(path=str(out / f"{label}-10-none-in-ecosystem.png"), full_page=True); ctx.close()
        br.close()
finally: s.rm()
print("FAILED" if fails else "ALL PASS", fails)
