"""Explicit edges the fuzzer cannot phrase: raw bytes, check order, headers, numbers, reset bodies.
Usage: edges.py <image> <port>"""
import json, sys
from svc import Svc, code
image, port = sys.argv[1], int(sys.argv[2])
fails = []
def check(name, got, status, want=None):
    ok = got[0] == status and (want is None or code(got) == want)
    if not ok: fails.append(name); print("FAIL", name, "want", status, want, "got", str(got[:2])[:300], flush=True)
BODY = {"teams": [{"team_id": "t1", "token": "a"}, {"team_id": "t2", "token": "b"}],
        "deployments": [{"deployment_id": "d1", "team_id": "t1", "criticality": 3, "windows": [3, 0]},
                        {"deployment_id": "..", "team_id": "t2", "criticality": 1, "windows": [6]}],
        "feed_token": "f", "scanner_token": "s", "ops_token": "o"}
s = Svc(image, f"reviewer-edge-{port}", port)
V = "validation_failed"
try:
    R = lambda b: s.raw("POST", "/_test/reset", body=b)
    check("reset", R(BODY), 204)
    def mut(f):
        b = json.loads(json.dumps(BODY)); f(b); return b
    for n, f in {
        "extra field": lambda b: b.update(x=1), "missing teams": lambda b: b.pop("teams"), "missing token": lambda b: b.pop("ops_token"),
        "dup team id": lambda b: b["teams"][1].update(team_id="t1"), "dup token": lambda b: b["teams"][1].update(token="a"),
        "team token = feed token": lambda b: b["teams"][1].update(token="f"), "ops = feed": lambda b: b.update(ops_token="f"), "empty token": lambda b: b.update(feed_token=""),
        "empty team token": lambda b: b["teams"][0].update(token=""), "token number": lambda b: b.update(feed_token=3), "dup deployment": lambda b: b["deployments"][1].update(deployment_id="d1"),
        "unknown team": lambda b: b["deployments"][1].update(team_id="t9"), "criticality 0": lambda b: b["deployments"][0].update(criticality=0), "criticality 6": lambda b: b["deployments"][0].update(criticality=6),
        "criticality true": lambda b: b["deployments"][0].update(criticality=True), "windows empty": lambda b: b["deployments"][0].update(windows=[]), "windows 7": lambda b: b["deployments"][0].update(windows=[7]),
        "windows twice": lambda b: b["deployments"][0].update(windows=[1, 1]), "windows text": lambda b: b["deployments"][0].update(windows=["1"]), "windows null": lambda b: b["deployments"][0].update(windows=None),
        "id with slash": lambda b: b["teams"][1].update(team_id="a/b"), "id 65": lambda b: b["teams"][1].update(team_id="a" * 65), "extra in team": lambda b: b["teams"][0].update(name="x"),
        "extra in deployment": lambda b: b["deployments"][0].update(packages=[]), "teams object": lambda b: b.update(teams={}), "deployment null": lambda b: b["deployments"].append(None)}.items():
        check("reset " + n, R(mut(f)), 422, V)
    for raw in (b"", b"{", b"[]", b"null", b"\xff\xfe", b'{"teams":[],}'): check(f"reset raw {raw}", s.raw("POST", "/_test/reset", data=raw), 422, V)
    got = s.raw("GET", "/deployments/d1", "o"); check("state untouched by refused resets", got, 200)
    assert got[1]["deployment"] == {**BODY["deployments"][0], "packages": [], "last_scan_day": None}, got
    check("GET /deployments/..", s.raw("GET", "/deployments/..", "b"), 200); check("GET /deployments/%2E%2E", s.raw("GET", "/deployments/%2e%2E", "b"), 200)
    check("GET /deployments/%64%31", s.raw("GET", "/deployments/%64%31", "a"), 200); check("bad escape", s.raw("GET", "/deployments/%zz", "o"), 404, "not_found")
    # order: token, caller, path, body, key, stale, state
    rel = {"package": "p", "version": "1.0.0", "day": 5}
    P = lambda path, tok, key, b=None, **k: s.raw("POST", path, tok, key, b, **k)
    check("no token first", P("/deployments/zz/scans", None, None, {"x": 1}), 401, "unauthenticated")
    check("wrong scheme", s.raw("GET", "/summary", headers={"Authorization": "Basic o"}), 401, "unauthenticated")
    check("bare token", s.raw("GET", "/summary", headers={"Authorization": "o"}), 401, "unauthenticated")
    check("empty bearer", s.raw("GET", "/summary", headers={"Authorization": "Bearer "}), 401, "unauthenticated")
    check("caller before path", P("/deployments/zz/scans", "f", None, {"x": 1}), 403, "forbidden")
    check("path before body", P("/deployments/zz/scans", "s", None, {"x": 1}), 404, "not_found")
    check("path before body (exploited)", P("/advisories/zz/exploited", "f", None, {"x": 1}), 404, "not_found")
    check("path before body (changes)", P("/deployments/zz/changes", "o", None, {}), 404, "not_found")
    check("team on ops advisory", s.raw("GET", "/advisories/zz", "a"), 403, "forbidden"); check("feed reads deployment", s.raw("GET", "/deployments/d1", "f"), 403, "forbidden")
    check("scanner reads exposures", s.raw("GET", "/exposures", "s"), 403, "forbidden"); check("feed reads advisory", s.raw("GET", "/advisories/zz", "f"), 403, "forbidden")
    check("team asks plan", P("/plans", "a", None, {}), 403, "forbidden"); check("team gives token", P("/tokens", "a", "k", {}), 403, "forbidden")
    check("other team's deployment", s.raw("GET", "/deployments/d1", "b"), 404, "not_found"); check("other team's exposures", s.raw("GET", "/exposures?deployment_id=d1", "b"), 404, "not_found")
    check("release ok", P("/releases", "f", "k1", rel), 201)
    check("no key", P("/releases", "f", None, {**rel, "day": 0}), 422, V); check("empty key", P("/releases", "f", "", {**rel, "day": 0}), 422, V); check("key 201", P("/releases", "f", "x" * 201, rel), 422, V)
    check("body before stale", P("/releases", "f", "k2", {**rel, "day": 0, "version": "1"}), 422, V)
    check("stale before state", P("/releases", "f", "k3", {**rel, "day": 0}), 409, "stale_time"); check("state", P("/releases", "f", "k4", rel), 409, "already_released")
    check("key before stale", P("/releases", "f", "k1", {**rel, "day": 0}), 409, "idempotency_key_reuse")
    check("key on another path", P("/advisories", "f", "k1", {"advisory_id": "A", "package": "p", "ranges": [{"introduced": None, "fixed": None}], "severity": 1, "likelihood": 0, "day": 5}), 409, "idempotency_key_reuse")
    check("same key, other caller", P("/plans", "o", "k1", {"day": 5, "slots": 0}), 201)
    check("order of fields does not matter", P("/releases", "f", "k1", data=b'{ "day":5,"version":"1.0.0", "package":"p"}'), 201)
    for raw in (b"", b"{", b"null", b"3", b'"x"', b"\xff", b'{"package":"p","version":"2.0.0","day":5'): check(f"release raw {raw}", P("/releases", "f", "kr", data=raw), 422, V)
    for d in (-1, 5.5, "5", None, True, [5]): check(f"day {d!r}", P("/releases", "f", "kd", {**rel, "day": d}), 422, V)
    for v in ("1.0", "1.0.0.0", "01.0.0", "1.00.0", "v1.0.0", "1.0.0-a", " 1.0.0", "1.0.0\n", "+1.0.0", "1.0.1000000000", "1..0", "", 1, None, "1.0.0\u0000", "\u0661.0.0"): check(f"version {v!r}", P("/releases", "f", "kv", {**rel, "version": v}), 422, V)
    for p in ("", "A", "-a", "a_b", "a.b", "a" * 65, "a\n", None, 3, "é"): check(f"package {p!r}", P("/releases", "f", "kp", {**rel, "package": p}), 422, V)
    adv = {"advisory_id": "A", "package": "new", "ranges": [{"introduced": "1.0.0", "fixed": "1.2.0"}], "severity": 75, "likelihood": 1000, "day": 5}
    A = lambda n, **k: check("advisory " + n, P("/advisories", "f", "ka", {**adv, **k}), 422, V)
    A("no ranges", ranges=[]); A("11 ranges", ranges=adv["ranges"] * 11); A("equal", ranges=[{"introduced": "1.0.0", "fixed": "1.0.0"}]); A("backwards", ranges=[{"introduced": "1.10.0", "fixed": "1.9.0"}])
    A("no fixed", ranges=[{"introduced": "1.0.0"}]); A("extra", ranges=[{"introduced": None, "fixed": None, "x": 1}]); A("null range", ranges=[None]); A("text", ranges="x"); A("sev 101", severity=101); A("sev -1", severity=-1); A("sev bool", severity=True)
    A("lik 1001", likelihood=1001); A("lik 1.5", likelihood=1.5); A("id", advisory_id="a/b"); A("id empty", advisory_id=""); A("published_day", published_day=1); A("second range bad", ranges=[adv["ranges"][0], {"introduced": "x", "fixed": None}])
    check("10 ranges, package without release", P("/advisories", "f", "kA", {**adv, "ranges": adv["ranges"] * 10}), 201)
    T = lambda n, st, c, **b: check("token " + n, P("/tokens", "o", "kt" + n, {"day": 5, **b}), st, c)
    T("ops", 422, V, role="ops", token="z"); T("both", 422, V, role="feed", team_id="t1", token="z"); T("neither", 422, V, token="z"); T("empty", 422, V, role="feed", token=""); T("unknown team", 404, "not_found", team_id="zz", token="z")
    T("own", 409, "token_taken", role="feed", token="f"); T("ops's", 409, "token_taken", team_id="t1", token="o"); T("ok", 200, None, team_id="t1", token="a2"); T("held before", 409, "token_taken", team_id="t2", token="a"); T("null", 422, V, role=None, token="z")
    check("old token", s.raw("GET", "/deployments/d1", "a"), 401, "unauthenticated"); check("new token", s.raw("GET", "/deployments/d1", "a2"), 200)
    ans = P("/tokens", "o", "ktok", {"day": 5, "team_id": "t1", "token": "a2"})
    if "a2" in json.dumps(ans[1]): fails.append("answer repeats token"); print("FAIL answer repeats the token")
    for b in ({"day": 5}, {"criticality": 3}, {"day": 5, "criticality": None}, {"day": 5, "windows": []}, {"day": 5, "windows": [1, 1]}, {"day": 5, "criticality": 3, "x": 1}, {"day": 5, "criticality": 6}): check(f"change {b}", P("/deployments/d1/changes", "o", "kc", b), 422, V)
    for b in ({"day": 5, "slots": -1}, {"day": 5, "slots": 1001}, {"day": 5, "slots": 1.5}, {"day": 5}, {"day": 5, "slots": True}): check(f"plan {b}", P("/plans", "o", "kpl", b), 422, V)
    check("plan 1000 slots", P("/plans", "o", "kp1", {"day": 6, "slots": 1000}), 201)
    for x in ("limit=0", "limit=501", "limit=", "limit=abc", "limit=1.5", "after=", "after=x", "after=a/b/c", "after=/", "after=a%20b/c"): check(f"exposures?{x}", s.raw("GET", "/exposures?" + x, "o"), 422, V)
    for x in ("limit=1", "limit=500", "after=zz/zz", "after=..%2FA"): check(f"exposures?{x}", s.raw("GET", "/exposures?" + x, "o"), 200)
    big = s.raw("POST", "/releases", "f", "big", data=b'{"package":"p","version":"2.0.0","day":6,"x":"' + b"a" * 5_000_000 + b'"}')
    check("5 MB body answered, not a crash", big, 422); check("still alive", s.raw("GET", "/health"), 200)
finally: s.rm()
print("FAILED" if fails else "ALL PASS", len(fails), fails); sys.exit(bool(fails))
