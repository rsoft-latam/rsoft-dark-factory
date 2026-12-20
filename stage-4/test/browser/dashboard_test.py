"""The dashboard in a real browser, against a running service. It resets the service again and again.

    BASE_URL=http://127.0.0.1:8080 python test/browser/dashboard_test.py

Needs Python with Playwright and its Chromium. With SHOTS=<folder> it keeps a picture of every
state at a wide and a narrow viewport.
"""
import json
import os
import pathlib
import re
import unittest
import urllib.request

from playwright.sync_api import expect, sync_playwright

BASE = os.environ["BASE_URL"].rstrip("/")
SHOTS = os.environ.get("SHOTS")
OPS, FEED, SCANNER, TEAM = "tok-ops", "tok-feed", "tok-scanner", "tok-team"
SUMMARY = {"day": "summary-day", "open_exposures": "summary-open-exposures", "overdue": "summary-overdue",
           "exploited_open": "summary-exploited-open", "risk": "summary-risk"}
VERSIONS = {"plain": ("1.0.0", "1.2.0"), "wren": ("1.4.0-rc.2+exp.7", "1.4.0"), "heron": ("2.0rc1", "2.0"),
            "crane": ("2:0.9~rc1-1", "2:0.9-1")}
keys = iter(range(10 ** 9))
WIDE, NARROW = {"width": 1280, "height": 800}, {"width": 390, "height": 844}


def call(method, path, token=None, body=None, raw=False):
    """One request; the parsed answer. Anything but success is an error."""
    headers = {"Content-Type": "application/json", "Idempotency-Key": f"b{os.getpid()}-{next(keys)}"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(request, timeout=10) as reply:
        text = reply.read()
        return text if raw else json.loads(text or b"null")


def reset(deployments=("d1", "d2"), ops=OPS):
    call("POST", "/_test/reset", body={
        "teams": [{"team_id": "t1", "token": TEAM}],
        "deployments": [{"deployment_id": d, "team_id": "t1", "criticality": 3, "windows": [0, 3]} for d in deployments],
        "feed_token": FEED, "scanner_token": SCANNER, "ops_token": ops})


def advise(advisory_id, ecosystem, package, severity=75, day=0):
    call("POST", "/advisories", FEED, {
        "advisory_id": advisory_id, "ecosystem": ecosystem, "package": package, "severity": severity, "likelihood": 10,
        "ranges": [{"introduced": None, "fixed": VERSIONS[ecosystem][1]}], "day": day})


def release(ecosystem, package, day=0, requires=()):
    for version in VERSIONS[ecosystem]:
        call("POST", "/releases", FEED, {"ecosystem": ecosystem, "package": package, "version": version, "day": day,
                                         "requires": [{"package": p, "range": {"introduced": None, "fixed": None}} for p in requires]})


def scan(deployment, packages, day=0):
    call("POST", f"/deployments/{deployment}/scans", SCANNER, {"day": day, "packages": [
        {"ecosystem": e, "package": p, "version": VERSIONS[e][0]} for e, p in packages]})


def small_fleet():
    """Four exposures on d1 and d2, one of each state, on day 10."""
    reset()
    for ecosystem in ("heron", "crane", "wren"):
        release(ecosystem, "libz")
    advise("A1", "heron", "libz", severity=95)      # fix by 7: overdue on day 10
    advise("A2", "crane", "libz", severity=95)      # overdue as well, and exploited
    advise("A3", "wren", "libz", severity=75)
    scan("d1", [("heron", "libz"), ("crane", "libz"), ("wren", "libz")])
    scan("d2", [("wren", "libz")])
    call("POST", "/advisories/A2/exploited", FEED, {"day": 10})


def story():
    """Day 2: two open, none urgent. Day 8: one of them overdue and exploited, on d1. Day 12: only d2's. Day 15 is the present."""
    reset()
    release("heron", "libz")
    release("heron", "api", requires=["libz"])
    release("crane", "yaml")
    advise("A1", "heron", "libz", severity=95)
    advise("A2", "crane", "yaml", severity=75)
    scan("d1", [("heron", "libz"), ("heron", "api")])
    scan("d2", [("crane", "yaml")], day=2)
    call("POST", "/advisories/A1/exploited", FEED, {"day": 6})
    call("POST", "/deployments/d1/scans", SCANNER, {"day": 12, "packages": []})
    call("POST", "/advisories/A2/exploited", FEED, {"day": 15})


def revised():
    """Day 20. On day 5 only d1 was known to be exposed; a late scan of d2 and a late flag came on day 9."""
    reset()
    release("heron", "libz")
    advise("A1", "heron", "libz", severity=95)
    scan("d1", [("heron", "libz")], day=1)
    release("wren", "a", day=9)
    scan("d2", [("heron", "libz")], day=3)
    call("POST", "/advisories/A1/exploited", FEED, {"day": 9, "since": 4})
    release("wren", "b", day=20)


def accept(deployment, advisory, until, day):
    call("POST", "/acceptances", OPS, {"deployment_id": deployment, "advisory_id": advisory, "until": until, "day": day})


def many(count_heron=70, count_plain=3):
    deployments = [f"d{i:03}" for i in range(count_heron + count_plain)]
    reset(deployments)
    release("heron", "openssl-compat")
    release("plain", "yaml")
    advise("ADV-0001", "heron", "openssl-compat", severity=95)
    advise("ADV-0002", "plain", "yaml", severity=45)
    for i, d in enumerate(deployments):
        scan(d, [("heron", "openssl-compat") if i < count_heron else ("plain", "yaml")])


class Dashboard(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch()

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def setUp(self):
        self.open_page(WIDE)

    def open_page(self, viewport):
        self.context = self.browser.new_context(viewport=viewport)
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.requests, self.problems = [], []
        self.page.on("request", lambda r: self.requests.append(r.url))
        self.page.on("pageerror", lambda e: self.problems.append(str(e)))
        self.page.on("console", lambda m: self.problems.append(m.text) if "Content Security" in m.text else None)
        self.page.goto(BASE + "/dashboard")

    def tearDown(self):
        self.assertEqual(self.problems, [])
        self.assertEqual([u for u in self.requests if not u.startswith(BASE + "/")], [], "another host")
        self.assertEqual([u for u in self.requests if "tok-" in u], [], "a token in an address")
        self.assertNotIn("tok-", self.page.url)

    # ---- helpers ----

    def tid(self, name):
        return self.page.get_by_test_id(name)

    def enter(self, token=OPS):
        self.tid("dashboard-token").fill(token)
        self.tid("dashboard-open").click()

    def opened(self, token=OPS):
        self.enter(token)
        expect(self.tid("summary-day")).to_be_visible()

    def rows(self):
        """The ids of the children of the list, as the page has them."""
        return self.tid("exposures").evaluate("e => [...e.children].map(c => c.dataset.testid)")

    def wait_rows(self, ids):
        expect(self.tid("exposures").locator("> *")).to_have_count(len(ids))
        self.assertEqual(self.rows(), [f"exposure-{i}" for i in ids])

    def assert_closed(self):
        """No part of the fleet is on the page, visible or not."""
        shown = self.page.evaluate("""() => [...document.querySelectorAll('[data-testid^="summary-"],[data-testid^="exposure-"]')]
            .filter(e => e.checkVisibility() || e.textContent.trim() !== '').map(e => e.dataset.testid)""")
        self.assertEqual(shown, [])
        self.assertEqual(self.rows(), [])
        self.assertEqual(self.page.locator("#urgent-rows > *").count(), 0)
        self.assertFalse(self.page.locator("#fleet").is_visible())

    def agrees(self, ecosystem="", day=None, then=False):
        """What the page shows is what the service answers, for the present or for an earlier day."""
        moment = "" if day is None else f"as_of={day}" + (f"&known={day}" if then else "")
        summary = call("GET", f"/summary?{moment}", OPS)
        for field, name in SUMMARY.items():
            expect(self.tid(name)).to_have_text(str(summary[field]))
        only = f"&ecosystem={ecosystem}" if ecosystem else ""
        listed = call("GET", f"/exposures?limit=50{only}&{moment}", OPS)["exposures"]
        self.wait_rows([f"{e['deployment_id']}/{e['advisory_id']}" for e in listed])
        seen = self.tid("exposures").evaluate("""e => [...e.children].map(c => ['package', 'version', 'due', 'state']
            .map(p => c.querySelector(`[data-testid="${c.dataset.testid}-${p}"]`).innerText))""")
        self.assertEqual(seen, [[f"{e['ecosystem']} {e['package']}", e["version"], str(e["fix_by"]),
                                 "exploited" if e["exploited"] else "overdue" if e["overdue"] else "open"] for e in listed])

    def shoot(self, name):
        wide = self.page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
        self.assertEqual(wide, 0, f"{name} scrolls sideways")
        if SHOTS:
            size = "wide" if self.page.viewport_size["width"] > 600 else "phone" if self.page.viewport_size["width"] == 390 else "tiny"
            self.page.screenshot(path=pathlib.Path(SHOTS) / f"{name}-{size}.png", full_page="full" in name)

    # ---- the states ----

    def test_before_opening(self):
        reset()
        for name in ("dashboard-token", "dashboard-open", "dashboard-refresh"):
            expect(self.tid(name)).to_be_visible()
        expect(self.tid("dashboard-error")).to_be_hidden()
        self.assert_closed()
        self.assertEqual(self.tid("exposures-ecosystem").locator("option").evaluate_all("o => o.map(x => x.value)"),
                         ["", "plain", "wren", "heron", "crane"])

    def test_open_with_one_exposure_of_each_state(self):
        small_fleet()
        self.opened()
        self.agrees()
        self.assertEqual(self.rows(), [f"exposure-{i}" for i in ("d1/A1", "d1/A2", "d1/A3", "d2/A3")])
        for ids, state in (("d1/A1", "overdue"), ("d1/A2", "exploited"), ("d1/A3", "open")):
            expect(self.tid(f"exposure-{ids}-state")).to_have_text(state)
        expect(self.tid("dashboard-error")).to_be_hidden()
        urgent = self.page.locator("#urgent-rows > *")
        expect(urgent).to_have_count(2)
        self.assertIn("exploited", urgent.first.inner_text())

    def test_every_token_but_the_ops_token_is_refused(self):
        small_fleet()
        for token in ("nonsense", "", "  ", FEED, SCANNER, TEAM, "caf\u00e9", "\u65e5\u672c"):
            with self.subTest(token=token):
                self.opened()                       # an open fleet must go away
                self.enter(token)
                expect(self.tid("dashboard-error")).to_be_visible()
                self.assertGreater(len(self.tid("dashboard-error").inner_text()), 20)
                self.assert_closed()
        self.opened()
        expect(self.tid("dashboard-error")).to_be_hidden()
        self.agrees()

    def test_filter_and_refresh(self):
        small_fleet()
        self.opened()
        for ecosystem in ("heron", "wren", "crane", "plain", ""):
            self.tid("exposures-ecosystem").select_option(ecosystem)
            self.agrees(ecosystem)
        self.tid("exposures-ecosystem").select_option("heron")
        self.wait_rows(["d1/A1"])
        scan("d2", [("wren", "libz"), ("heron", "libz")], day=11)
        self.tid("dashboard-refresh").click()
        self.wait_rows(["d1/A1", "d2/A1"])
        self.agrees("heron")
        expect(self.tid("exposures-ecosystem")).to_have_value("heron")
        expect(self.tid("dashboard-token")).to_have_value(OPS)

    def test_refresh_uses_the_token_that_opened_the_fleet(self):
        small_fleet()
        self.opened()
        self.tid("dashboard-token").fill("half a tok")
        self.tid("dashboard-refresh").click()
        self.agrees()
        expect(self.tid("dashboard-error")).to_be_hidden()

    def test_nothing_open(self):
        reset()
        self.opened()
        self.agrees()
        expect(self.page.locator("#empty-title")).to_have_text("No open exposures")
        self.assertFalse(self.page.locator("#urgent").is_visible())
        expect(self.page.locator("#look-back")).to_be_hidden()      # day 0 has no earlier day

    def test_none_in_the_chosen_ecosystem(self):
        small_fleet()
        self.opened()
        self.tid("exposures-ecosystem").select_option("plain")
        expect(self.page.locator("#empty-title")).to_have_text("No open exposures in plain")
        self.assertEqual(self.rows(), [])
        self.page.get_by_role("button", name="Show every ecosystem").click()
        self.agrees()

    def test_more_than_fifty(self):
        many()
        self.opened()
        self.agrees()
        self.assertEqual(len(self.rows()), 50)
        self.assertIn("first 50 of 73", self.page.locator("#list-note").inner_text())
        self.tid("exposures-ecosystem").select_option("heron")
        expect(self.page.locator("#list-note")).to_contain_text("There are more")
        self.agrees("heron")
        self.tid("exposures-ecosystem").select_option("plain")
        self.agrees("plain")

    def test_urgent_ones_beyond_the_first_rows_are_found(self):
        many()
        call("POST", "/advisories/ADV-0002/exploited", FEED, {"day": 8})   # the three last ones
        self.opened()
        self.assertNotIn("exploited", self.tid("exposures").inner_text())
        urgent = self.page.locator("#urgent-rows > *")
        expect(urgent).to_have_count(5)
        self.assertEqual([("exploited" in t) for t in urgent.all_inner_texts()], [True] * 3 + [False] * 2)
        self.page.get_by_role("button", name="Show all 73").click()
        expect(urgent).to_have_count(73)
        self.assertEqual(urgent.evaluate_all("r => r.flatMap(x => [...x.querySelectorAll('[data-testid]')]).length"), 0)

    def test_what_is_far_behind_the_first_rows_is_found_and_counted(self):
        """620 exposures on 31 deployments: the exploited one is on the last page of 500."""
        deployments = [f"d{i:03}" for i in range(31)]
        reset(deployments)
        names = [f"p{i}" for i in range(20)]
        for i, name in enumerate(names):
            release("crane" if i % 2 else "heron", name)
            advise(f"A{i:02}", "crane" if i % 2 else "heron", name, severity=45)
        release("wren", "last")
        advise("Z", "wren", "last", severity=75)
        for d in deployments:
            scan(d, [("crane" if i % 2 else "heron", name) for i, name in enumerate(names)] + ([("wren", "last")] if d == "d030" else []))
        call("POST", "/advisories/Z/exploited", FEED, {"day": 1})
        self.opened()
        urgent = self.page.locator("#urgent-rows > *")
        expect(urgent).to_have_count(1)
        self.assertIn("d030", urgent.inner_text())
        expect(self.page.locator("#counts-note")).to_have_text("")
        self.assertEqual(self.counts(), {"plain": [0, 0, 0], "wren": [1, 1, 0], "heron": [310, 0, 0], "crane": [310, 0, 0]})
        self.assertEqual(self.page.locator('[data-testid^="exposure-"]').count(), 50 * 5)

    def counts(self):
        return {t.get_attribute("data-ecosystem"): [int(n) for n in re.findall(r"\d+", t.inner_text())]
                for t in self.page.locator("#counts > button").all()}

    def test_the_counts_of_the_ecosystems_choose_one(self):
        small_fleet()
        self.opened()
        expect(self.page.locator("#counts")).to_contain_text("1 exploited")
        self.assertEqual(self.counts(), {"plain": [0, 0, 0], "wren": [2, 0, 0], "heron": [1, 0, 1], "crane": [1, 1, 1]})
        tile = lambda name: self.page.locator(f'#counts > [data-ecosystem="{name}"]')
        tile("crane").click()
        self.agrees("crane")
        expect(self.tid("exposures-ecosystem")).to_have_value("crane")
        expect(tile("crane")).to_have_attribute("aria-pressed", "true")
        expect(tile("crane")).to_be_focused()
        expect(self.page.locator("#urgent-rows > *")).to_have_count(1)
        self.tid("exposures-ecosystem").select_option("wren")
        self.agrees("wren")
        expect(tile("crane")).to_have_attribute("aria-pressed", "false")
        expect(self.page.locator("#urgent-note")).to_have_text("None in wren is exploited or overdue")
        tile("wren").click()                               # once more: every ecosystem again
        self.agrees()
        expect(self.tid("exposures-ecosystem")).to_have_value("")
        call("POST", "/deployments/d2/scans", SCANNER, {"day": 11, "packages": []})
        self.tid("dashboard-refresh").click()
        expect(tile("wren")).to_contain_text("1 open")

    def test_nothing_unfinished_shows_while_the_fleet_is_counted(self):
        """No button without a name and no table without rows, while counting and when it fails."""
        def unfinished():
            return self.page.evaluate("""() => [...document.querySelectorAll('button, table')].filter(e => e.checkVisibility()
                && (e.tagName === 'BUTTON' ? !e.innerText.trim() : !e.querySelector('tbody').children.length)).map(e => e.id)""")
        small_fleet()
        held = []
        self.page.route(lambda url: "limit=500" in url, lambda r: held.append(r))
        self.opened()
        self.wait_rows(["d1/A1", "d1/A2", "d1/A3", "d2/A3"])
        expect(self.page.locator("#counts-note")).to_have_text("Counting…")
        self.assertEqual(unfinished(), [])
        held[0].abort()
        expect(self.page.locator("#counts-note")).to_contain_text("Could not be counted")
        self.assertEqual(unfinished(), [])
        self.page.unroute_all()
        self.tid("dashboard-refresh").click()
        expect(self.page.locator("#urgent-rows > *")).to_have_count(2)
        self.page.route(lambda url: "limit=500" in url, lambda r: r.abort())
        self.tid("dashboard-refresh").click()              # nor the counts of the reading before
        expect(self.page.locator("#counts-note")).to_contain_text("Could not be counted")
        self.assertFalse(self.page.locator("#urgent").is_visible())
        self.assertEqual(unfinished(), [])

    def test_counts_of_a_part_say_so(self):
        small_fleet()
        page = call("GET", "/exposures?limit=500", OPS)
        self.page.route(lambda url: "limit=500" in url, lambda r: r.fulfill(json={**page, "has_more": True}))
        self.opened()
        expect(self.page.locator("#counts-note")).to_contain_text("Partial: counted in the first 80 exposures")
        expect(self.page.locator("#urgent-note")).to_contain_text("among the first 80 exposures")
        self.assertEqual(len([u for u in self.requests if "limit=500" in u]), 20)

    def test_on_a_phone_the_open_fleet_has_the_screen(self):
        self.open_page(NARROW)
        small_fleet()
        height = lambda: self.page.locator(".bar").bounding_box()["height"]
        before = height()
        self.opened()
        self.assertLess(height(), 120)
        self.assertGreater(self.tid("dashboard-token").bounding_box()["width"], 120)
        reset(ops="tok-ops-b")
        self.enter("tok-ops-b")                            # opening again needs no detour
        self.agrees_empty()
        self.enter("nonsense")
        expect(self.tid("dashboard-error")).to_be_visible()
        self.assertEqual(height(), before)

    def test_the_token_is_replaced_while_the_page_is_open(self):
        small_fleet()
        self.opened()
        reset(ops="tok-ops-b")
        self.tid("dashboard-refresh").click()
        expect(self.tid("dashboard-error")).to_be_visible()
        self.assert_closed()
        self.opened("tok-ops-b")
        expect(self.tid("dashboard-error")).to_be_hidden()
        self.agrees_empty()

    def agrees_empty(self):
        expect(self.tid("summary-open-exposures")).to_have_text("0")
        self.assertEqual(self.rows(), [])

    def test_the_service_does_not_answer(self):
        small_fleet()
        self.page.route("**/summary", lambda route: route.abort())
        self.enter()
        expect(self.page.locator("#unreachable")).to_be_visible()
        expect(self.tid("dashboard-error")).to_be_hidden()
        self.assert_closed()
        self.page.unroute("**/summary")
        self.opened()
        self.agrees()
        self.page.route("**/summary", lambda route: route.fulfill(status=500, body="{}"))
        self.tid("dashboard-refresh").click()
        expect(self.page.locator("#unreachable")).to_contain_text("may be old")
        self.assertEqual(len(self.rows()), 4)              # the last reading stays
        self.tid("exposures-ecosystem").select_option("heron")
        expect(self.page.locator("#list-note")).to_contain_text("could not be read")
        self.assertEqual(self.rows(), [])                  # but not as another ecosystem's
        self.page.unroute("**/summary")
        self.tid("dashboard-refresh").click()
        self.agrees("heron")
        expect(self.page.locator("#unreachable")).to_be_hidden()

    def test_a_late_answer_does_not_replace_a_newer_one(self):
        small_fleet()
        self.opened()
        held = []
        self.page.route(lambda url: "ecosystem=heron" in url, lambda r: held.append(r))
        self.tid("exposures-ecosystem").select_option("heron")
        self.page.wait_for_timeout(50)
        self.assertEqual(self.rows(), [])                  # not the rows of the choice before
        self.tid("exposures-ecosystem").select_option("wren")
        self.wait_rows(["d1/A3", "d2/A3"])
        for route in held:
            try:
                route.continue_()
            except Exception:  # pylint: disable=broad-except
                pass                                       # the page has given this request up
        self.page.wait_for_timeout(200)
        self.assertEqual(len(held), 1)
        self.agrees("wren")

    def test_a_late_good_answer_does_not_reopen_a_refused_fleet(self):
        small_fleet()
        held = []
        self.page.route("**/summary", lambda r: held.append(r) if r.request.headers["authorization"].endswith(OPS) else r.continue_())
        self.enter()
        self.page.wait_for_timeout(50)
        self.enter("nonsense")
        expect(self.tid("dashboard-error")).to_be_visible()
        for route in held:
            try:
                route.continue_()
            except Exception:  # pylint: disable=broad-except
                pass
        self.page.wait_for_timeout(200)
        expect(self.tid("dashboard-error")).to_be_visible()
        self.assert_closed()

    def look_back(self, day):
        self.page.get_by_role("button", name="Look at an earlier day").click()
        self.page.locator("#day").fill(str(day))
        self.page.get_by_role("button", name="Show that day").click()
        expect(self.page.locator("#past")).to_contain_text(f"end of day {day}")

    def is_present(self):
        expect(self.page.locator("#past")).to_be_hidden()
        self.assertNotIn("is-past", self.page.locator("body").get_attribute("class"))
        self.assertNotIn("past", self.page.title())

    def test_an_earlier_day_and_the_way_back(self):
        story()
        self.opened()
        self.is_present()
        self.agrees()
        present = self.page.evaluate("getComputedStyle(document.body).backgroundColor")
        self.look_back(8)
        self.agrees(day=8)
        expect(self.tid("summary-day")).to_have_text("8")
        expect(self.page.locator("#past")).to_contain_text("7 days before the present, day 15")
        expect(self.page.locator("#verdict")).to_have_text("Exploited exposures were open")
        self.assertIn("Day 8, the past", self.page.title())
        self.assertNotEqual(self.page.evaluate("getComputedStyle(document.body).backgroundColor"), present)
        expect(self.page.locator("#urgent-rows > *")).to_have_count(1)
        expect(self.page.locator("#urgent-rows")).to_contain_text("1 day late")
        self.assertEqual(self.counts(), {"plain": [0, 0, 0], "wren": [0, 0, 0], "heron": [1, 1, 1], "crane": [1, 0, 0]})
        self.tid("exposures-ecosystem").select_option("heron")      # the filter and a refresh stay on that day
        self.agrees("heron", day=8)
        self.tid("dashboard-refresh").click()
        self.agrees("heron", day=8)
        self.tid("exposures-ecosystem").select_option("")
        self.agrees(day=8)
        self.page.get_by_role("button", name="Day before").click()
        expect(self.page.locator("#past")).to_contain_text("end of day 7")
        self.agrees(day=7)
        for day in (8, 9):
            self.page.get_by_role("button", name="Day after").click()
            expect(self.page.locator("#past")).to_contain_text(f"end of day {day}")
        self.page.get_by_role("button", name="Back to the present").click()
        expect(self.tid("summary-day")).to_have_text("15")
        self.is_present()
        self.agrees()
        self.look_back(14)
        self.page.get_by_role("button", name="Day after").click()   # the day after the last one is the present
        expect(self.tid("summary-day")).to_have_text("15")
        self.is_present()
        self.look_back(0)
        expect(self.page.get_by_role("button", name="Day before")).to_be_disabled()
        self.enter()                                                # opening shows the present day
        expect(self.tid("summary-day")).to_have_text("15")
        self.is_present()

    def test_the_past_stays_in_sight_and_never_mixes_with_the_present(self):
        many()
        call("POST", "/releases", FEED, {"package": "later", "version": "1.0.0", "day": 9})
        self.opened()
        expect(self.page.locator("#urgent-rows > *")).to_have_count(5)
        self.look_back(3)
        self.agrees(day=3)
        expect(self.page.locator("#urgent")).to_be_hidden()
        self.page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        self.assertGreater(self.page.evaluate("scrollY"), 500)
        expect(self.page.locator("#past")).to_be_in_viewport()
        held = []
        self.page.route(lambda url: "/summary?as_of=2" in url, lambda r: held.append(r))
        self.page.get_by_role("button", name="Day before").click()
        self.page.wait_for_timeout(80)
        expect(self.page.locator("#past")).to_contain_text("end of day 3")     # all of it, until all is there
        self.agrees(day=3)
        held[0].abort()
        expect(self.page.locator("#unreachable")).to_be_visible()
        self.agrees(day=3)
        self.page.unroute_all()
        self.tid("dashboard-refresh").click()
        expect(self.page.locator("#unreachable")).to_be_hidden()
        self.agrees(day=3)
        self.enter("nonsense")
        expect(self.tid("dashboard-error")).to_be_visible()
        self.assert_closed()
        self.is_present()

    def test_a_day_that_cannot_be_shown(self):
        self.open_page(NARROW)
        story()
        self.opened()
        self.look_back(8)
        self.assertLess(self.page.locator("#past").bounding_box()["height"], 135)  # it stays in sight, so it must be small
        self.page.get_by_role("button", name="Back to the present").click()
        self.is_present()
        self.page.get_by_role("button", name="Look at an earlier day").click()
        field = self.page.locator("#day")
        for text in ("16", "", "-1", "1.5", "99999999999999999999"):
            field.fill(text)
            field.press("Enter")
            expect(self.page.locator("#day-error")).to_have_text("Enter a day from 0 to 15.")
            expect(field).to_be_focused()
        self.page.route(lambda url: "as_of" in url, lambda r: r.fulfill(status=422, json={"error": {"code": "validation_failed", "message": "x"}}))
        field.fill("3")
        field.press("Enter")                                        # taken over from an earlier stage: no history
        expect(self.page.locator("#day-error")).to_contain_text("Day 3 cannot be read")
        self.is_present()
        self.agrees()
        self.page.unroute_all()
        field.fill("15")
        field.press("Enter")                                        # the present day is not the past
        expect(self.page.locator("#day-form")).to_be_hidden()
        self.is_present()

    def test_from_one_earlier_day_to_any_other(self):
        story()
        self.opened()
        self.look_back(12)
        jump = self.page.locator("#jump")
        for day in (2, 14, 0):
            jump.fill(str(day))
            jump.press("Enter")
            expect(self.page.locator("#past")).to_contain_text(f"end of day {day}")
            expect(jump).to_have_value(str(day))
            expect(jump).to_be_focused()
            self.agrees(day=day)
        jump.fill("16")
        jump.press("Enter")
        expect(self.page.locator("#jump-error")).to_have_text("Enter a day from 0 to 15.")
        self.agrees(day=0)
        jump.fill("15")
        self.page.get_by_role("button", name="Go", exact=True).click()
        expect(self.tid("summary-day")).to_have_text("15")
        self.is_present()

    def test_what_we_know_now_and_what_was_known_then(self):
        revised()
        self.opened()
        self.look_back(5)
        now = self.page.get_by_label("what we know now")
        then = self.page.get_by_label("what was known that day")
        expect(now).to_be_checked()
        expect(self.page.locator("#past")).to_contain_text("As we know it now, with what was reported later")
        self.agrees(day=5)
        self.assertEqual(self.rows(), ["exposure-d1/A1", "exposure-d2/A1"])
        expect(self.tid("exposure-d1/A1-state")).to_have_text("exploited")
        then.check()
        self.wait_rows(["d1/A1"])
        self.agrees(day=5, then=True)
        expect(self.tid("exposure-d1/A1-state")).to_have_text("open")
        expect(self.page.locator("#past")).to_contain_text("As it was known that day, without what was reported later")
        expect(then).to_be_focused()
        self.assertEqual(self.counts()["heron"][:3], [1, 0, 0])
        self.tid("exposures-ecosystem").select_option("heron")      # the choice stays with the filter, a refresh and another day
        self.agrees("heron", day=5, then=True)
        self.tid("dashboard-refresh").click()
        self.agrees("heron", day=5, then=True)
        self.page.get_by_role("button", name="Day before").click()
        expect(self.page.locator("#past")).to_contain_text("end of day 4")
        self.agrees("heron", day=4, then=True)
        expect(then).to_be_checked()
        now.check()
        self.agrees("heron", day=4)
        expect(now).to_be_checked()
        then.check()
        self.agrees("heron", day=4, then=True)
        self.page.get_by_role("button", name="Back to the present").click()
        expect(self.tid("summary-day")).to_have_text("20")
        self.agrees("heron")
        self.look_back(5)                                           # the present has forgotten the choice
        expect(now).to_be_checked()
        self.agrees("heron", day=5)

    def test_accepted_risk_is_shown_and_not_urgent(self):
        small_fleet()
        accept("d1", "A1", 12, 10)
        accept("d1", "A2", 40, 10)
        accept("d2", "A3", 11, 10)
        self.opened()
        self.agrees()
        self.assertEqual([self.tid(f"exposure-{i}-state").inner_text() for i in ("d1/A1", "d1/A2", "d1/A3", "d2/A3")],
                         ["open", "exploited", "open", "open"])
        for i, day in (("d1/A1", 12), ("d1/A2", 40), ("d2/A3", 11)):
            expect(self.tid(f"exposure-{i}")).to_contain_text(f"risk accepted until day {day}")
        self.assertNotIn("accepted", self.tid("exposure-d1/A3").inner_text())
        expect(self.page.locator("#verdict")).to_have_text("The risk of all that is exploited is accepted for now")
        expect(self.page.locator("#urgent-note")).to_contain_text("Left out: 1 exploited with the risk accepted")
        expect(self.page.locator("#urgent-table")).to_be_hidden()
        self.assertEqual(self.counts(), {"plain": [0, 0, 0], "wren": [2, 0, 0, 1], "heron": [1, 0, 0, 1], "crane": [1, 1, 0, 1]})
        page = call("GET", "/exposures?limit=500", OPS)             # also when only a part was counted
        part = {"exposures": page["exposures"][:2], "has_more": True}
        self.page.route(lambda url: "limit=500" in url, lambda r: r.fulfill(json=part if "after" not in r.request.url else {"exposures": [], "has_more": True}))
        self.tid("dashboard-refresh").click()
        expect(self.page.locator("#counts-note")).to_contain_text("Partial")
        expect(self.page.locator("#verdict")).to_have_text("The risk of all that is exploited is accepted for now")
        self.page.unroute_all()
        call("POST", "/releases", FEED, {"package": "later", "version": "1.0.0", "day": 13})
        self.tid("dashboard-refresh").click()                       # the acceptance of A1 has ended
        expect(self.page.locator("#urgent-rows > *")).to_have_count(1)
        expect(self.tid("exposure-d1/A1-state")).to_have_text("overdue")
        expect(self.page.locator("#verdict")).to_have_text("Some exposures are past their fix-by day")

    def test_after_taking_over_an_older_service(self):
        """The document of a real stage-2 service, exported on day 6: nothing before that day can be read."""
        export = pathlib.Path(__file__).parent.parent / "contract" / "stage-2-export.json"
        call("POST", "/_test/import", body=json.loads(export.read_text())["document"])
        self.opened()
        self.agrees()
        self.page.get_by_role("button", name="Look at an earlier day").click()
        self.page.locator("#day").fill("3")
        self.page.locator("#day").press("Enter")
        expect(self.page.locator("#day-error")).to_contain_text("Day 3 cannot be read")
        self.is_present()
        self.agrees()
        release("crane", "later", day=8)
        self.tid("dashboard-refresh").click()
        expect(self.tid("summary-day")).to_have_text("8")
        self.page.locator("#day").fill("6")
        self.page.locator("#day").press("Enter")
        expect(self.page.locator("#past")).to_contain_text("end of day 6")
        self.agrees(day=6)
        self.page.get_by_role("button", name="Day before").click()
        expect(self.page.locator("#jump-error")).to_contain_text("Day 5 cannot be read")
        expect(self.page.locator("#past")).to_contain_text("end of day 6")
        self.agrees(day=6)
        self.page.get_by_role("button", name="Day after").click()
        expect(self.page.locator("#past")).to_contain_text("end of day 7")
        self.agrees(day=7)

    def test_what_was_known_before_a_takeover_cannot_be_read(self):
        """A real stage-3 document of day 10: its days can be read, but not what was known on them."""
        export = pathlib.Path(__file__).parent.parent / "contract" / "stage-3-export.json"
        call("POST", "/_test/import", body=json.loads(export.read_text())["document"])
        release("crane", "later", day=12)
        self.opened()
        self.look_back(3)
        self.agrees(day=3)
        now, then = self.page.get_by_label("what we know now"), self.page.get_by_label("what was known that day")
        then.click()
        expect(self.page.locator("#jump-error")).to_contain_text("What was known on day 3 cannot be read")
        expect(now).to_be_checked()                                 # the choice goes back to what is shown
        expect(self.page.locator("#past")).to_contain_text("As we know it now")
        self.agrees(day=3)
        self.page.locator("#jump").fill("11")
        self.page.locator("#jump").press("Enter")
        expect(self.page.locator("#past")).to_contain_text("end of day 11")
        expect(self.page.locator("#jump-error")).to_be_hidden()
        then.check()
        expect(self.page.locator("#past")).to_contain_text("As it was known that day")
        self.agrees(day=11, then=True)
        self.page.locator("#jump").fill("9")                        # from there to a day of which it is not known
        self.page.locator("#jump").press("Enter")
        expect(self.page.locator("#jump-error")).to_contain_text("What was known on day 9 cannot be read")
        expect(self.page.locator("#past")).to_contain_text("end of day 11")
        expect(then).to_be_checked()
        self.agrees(day=11, then=True)

    def test_what_brings_a_package_in(self):
        reset()
        for name in ("libz", "ring-a"):
            release("wren", name, requires=["ring-b"] if name == "ring-a" else [])
        release("wren", "ring-b", requires=["ring-a"])
        tops = [f"app-{i}" for i in range(6)]
        for name in tops:
            release("wren", name, requires=["libz"])
        advise("A1", "wren", "libz")
        advise("A2", "wren", "app-0")
        advise("A3", "wren", "ring-a")
        scan("d1", [("wren", n) for n in ("libz", "ring-a", "ring-b", *tops)])
        scan("d2", [("wren", "libz"), ("wren", "app-1"), ("wren", "app-0")])
        self.opened()
        self.agrees()
        cell = lambda i: self.tid(f"exposure-{i}").locator(".cell-package")
        expect(self.tid("exposure-d1/A1-package")).to_have_text("wren libz")
        expect(cell("d1/A1").locator("summary")).to_have_text("and 3 more")
        self.assertFalse(cell("d1/A1").get_by_text("app-5").is_visible())
        cell("d1/A1").locator("summary").press("Enter")
        self.assertTrue(cell("d1/A1").get_by_text("app-5").is_visible())
        self.assertEqual(cell("d1/A2").inner_text(), "wren app-0")              # top-level itself: nothing to add
        expect(cell("d1/A3")).to_contain_text("no top-level package brings it in")
        expect(cell("d2/A1")).to_contain_text("brought in by app-0, app-1")

    def test_the_keyboard_is_enough(self):
        small_fleet()
        keyboard = self.page.keyboard
        order = []
        keyboard.press("Tab")
        keyboard.type(OPS)
        keyboard.press("Enter")
        expect(self.tid("summary-day")).to_be_visible()
        for _ in range(5):
            order.append(self.page.evaluate("""() => { const e = document.activeElement; const s = getComputedStyle(e);
                return [e.id, s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2] }"""))
            keyboard.press("Tab")
        self.assertEqual(order, [[i, True] for i in ("token", "show-token", "open", "refresh", "look-back")])
        self.tid("exposures-ecosystem").focus()
        keyboard.type("heron")
        self.wait_rows(["d1/A1"])
        self.page.locator("#look-back").focus()
        keyboard.press("Enter")
        keyboard.type("4")
        keyboard.press("Enter")
        expect(self.page.locator("#past")).to_contain_text("end of day 4")
        expect(self.page.get_by_role("button", name="Back to the present")).to_be_focused()
        keyboard.press("Enter")
        self.is_present()
        expect(self.page.locator("#look-back")).to_be_focused()

    def test_the_token_is_not_kept(self):
        small_fleet()
        self.opened()
        self.assertEqual(self.page.evaluate("[localStorage.length, sessionStorage.length, document.cookie]"), [0, 0, ""])
        self.page.reload()
        expect(self.tid("dashboard-token")).to_have_value("")
        self.assert_closed()

    def test_contrast_names_and_plain_text(self):
        small_fleet()
        self.opened()
        expect(self.page.locator("#urgent-rows > *")).to_have_count(2)
        self.assertEqual(self.page.evaluate(CONTRAST), [])
        self.look_back(9)
        self.agrees(day=9)
        self.assertEqual(self.page.evaluate(CONTRAST), [])
        self.enter("nonsense")
        expect(self.tid("dashboard-error")).to_be_visible()
        self.assertEqual(self.page.evaluate(CONTRAST), [])
        unnamed = self.page.evaluate("""() => [...document.querySelectorAll('input,select,button')]
            .filter(e => !(e.labels?.length || e.textContent.trim() || e.ariaLabel)).map(e => e.id)""")
        self.assertEqual([i for i in unnamed if i != "urgent-more"], [])
        self.assertEqual(self.page.evaluate("""() => [...document.querySelectorAll('[data-testid]')]
            .filter(e => getComputedStyle(e).textTransform !== 'none').length"""), 0)

    def test_every_state_fits_both_widths(self):
        long = ["payments." + "eu-west-1:" * 5 + str(i) for i in range(2)]
        for viewport in (WIDE, NARROW, {"width": 320, "height": 640}):
            with self.subTest(width=viewport["width"]):
                self.open_page(viewport)
                small_fleet()
                self.shoot("1-before")
                self.page.route("**/summary", lambda r: None)
                self.enter()
                self.page.wait_for_timeout(50)
                self.shoot("2-loading")
                self.page.unroute("**/summary")
                self.enter("nonsense")
                expect(self.tid("dashboard-error")).to_be_visible()
                self.shoot("3-unknown-token")
                self.enter(TEAM)
                expect(self.tid("dashboard-error")).to_contain_text("belongs to")
                self.shoot("4-team-token")
                self.opened()
                expect(self.page.locator("#urgent-rows > *")).to_have_count(2)
                self.shoot("5-open-full")
                self.tid("exposures-ecosystem").select_option("plain")
                expect(self.page.locator("#empty-title")).to_be_visible()
                self.shoot("6-none-in-ecosystem-full")
                self.page.route("**/summary", lambda r: r.abort())
                self.tid("dashboard-refresh").click()
                expect(self.page.locator("#unreachable")).to_be_visible()
                self.shoot("7-unreachable")
                self.page.unroute("**/summary")
                reset(ops="tok-ops-b")
                self.tid("dashboard-refresh").click()
                expect(self.tid("dashboard-error")).to_contain_text("no longer works")
                self.shoot("8-token-replaced")
                self.opened("tok-ops-b")
                self.tid("exposures-ecosystem").select_option("")
                expect(self.page.locator("#empty-title")).to_have_text("No open exposures")
                self.shoot("9-nothing-open")
                many()
                call("POST", "/advisories/ADV-0002/exploited", FEED, {"day": 8})
                self.opened()
                expect(self.page.locator("#urgent-rows > *")).to_have_count(5)
                self.shoot("10-many")
                self.page.evaluate("document.getElementById('list-title').scrollIntoView()")
                self.shoot("11-many-list")
                reset(long)
                release("crane", "very-long-name-" * 4 + "x")
                advise("ADV:" + "2026-" * 12, "crane", "very-long-name-" * 4 + "x", severity=95)
                for d in long:
                    scan(d, [("crane", "very-long-name-" * 4 + "x")])
                self.opened()
                self.shoot("12-long-names-full")
                story()
                self.opened()
                self.page.get_by_role("button", name="Look at an earlier day").click()
                self.shoot("13-choosing-a-day")
                self.page.get_by_role("button", name="Look at an earlier day").click()
                self.look_back(8)
                expect(self.page.locator("#urgent-rows > *")).to_have_count(1)
                self.shoot("14-the-past-full")
                revised()
                self.opened()
                self.look_back(5)
                self.page.get_by_label("what was known that day").check()
                self.wait_rows(["d1/A1"])
                self.shoot("15-as-it-was-known-full")
                small_fleet()
                accept("d1", "A1", 12, 10)
                self.opened()
                expect(self.page.locator("#urgent-rows > *")).to_have_count(1)
                self.shoot("16-accepted-risk-full")


# Every visible text against the first opaque background behind it: 4.5 to 1, or 3 to 1 when large.
CONTRAST = """() => {
  const rgb = (c) => (c.match(/[\\d.]+/g) ?? []).map(Number);
  const light = ([r, g, b]) => [r, g, b].map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const bad = [];
  for (const e of document.querySelectorAll('body *')) {
    if (!e.checkVisibility() || ![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())) continue;
    const style = getComputedStyle(e);
    let behind = e, back;
    do { back = rgb(getComputedStyle(behind).backgroundColor); behind = behind.parentElement; } while (behind && back[3] === 0);
    const [a, b] = [light(rgb(style.color)), light(back)].sort((x, y) => y - x);
    const size = parseFloat(style.fontSize), large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if ((a + 0.05) / (b + 0.05) < (large ? 3 : 4.5)) bad.push([e.tagName, e.textContent.slice(0, 20), style.color, back.join()]);
  }
  return bad;
}"""


if __name__ == "__main__":
    unittest.main()
