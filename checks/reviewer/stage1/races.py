"""Concurrency, kill -9 in the middle of writes, export/import into a fresh container.
Usage: races.py <image> <port>"""
import json, random, sys, time
from threading import Thread
from svc import Svc, code
image, port = sys.argv[1], int(sys.argv[2])
F, S, O = "f", "s", "o"
BODY = {"teams": [{"team_id": f"t{i}", "token": f"tt{i}"} for i in range(4)],
        "deployments": [{"deployment_id": f"d{i}", "team_id": f"t{i%4}", "criticality": 3, "windows": [0,1,2,3,4,5,6]} for i in range(60)],
        "feed_token": F, "scanner_token": S, "ops_token": O}
fails = []
def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name, "" if ok else str(info)[:600], flush=True)
    if not ok: fails.append(name)
def tally(rs):
    t = {}
    for r in rs: k = (r[0], code(r)); t[k] = t.get(k, 0) + 1
    return t
s = Svc(image, f"reviewer-race-{port}", port)
made = [s]
try:
    P = lambda path, tok, key, body: (("POST", path), {"token": tok, "key": key, "body": body})
    G = lambda path, tok=O: (("GET", path), {"token": tok})
    def fresh(): assert s.raw("POST", "/_test/reset", body=BODY)[0] == 204
    slow = 0.0
    # ---- same key, 50 at once
    fresh()
    for n in range(5):
        rs = s.burst([P("/releases", F, f"same{n}", {"package": "a", "version": f"1.0.{n}", "day": 0})] * 50)
        slow = max(slow, *(r[2] for r in rs))
        check(f"same key release x50 #{n}", all(r[0] == 201 and r[1] == rs[0][1] for r in rs), tally(rs))
    # ---- different keys, same effect: one wins
    rs = s.burst([P("/releases", F, f"rk{i}", {"package": "a", "version": "2.0.0", "day": 0}) for i in range(50)])
    check("50 keys one release", tally(rs) == {(201, None): 1, (409, "already_released"): 49}, tally(rs))
    rs2 = s.burst([P("/releases", F, f"rk{i}", {"package": "a", "version": "2.0.0", "day": 0}) for i in range(50)])
    check("50 replays equal the first answers", [r[:2] for r in rs] == [r[:2] for r in rs2])
    adv = {"advisory_id": "A", "package": "a", "ranges": [{"introduced": None, "fixed": "2.0.0"}], "severity": 90, "likelihood": 5, "day": 0}
    rs = s.burst([P("/advisories", F, f"ak{i}", adv) for i in range(50)])
    check("50 keys one advisory", tally(rs) == {(201, None): 1, (409, "already_exists"): 49}, tally(rs))
    # ---- 50 scans of different deployments together with reads
    rs = s.burst([P(f"/deployments/d{i}/scans", S, f"sc{i}", {"day": 0, "packages": [{"package": "a", "version": "1.0.0"}]}) for i in range(50)])
    check("50 scans", tally(rs) == {(200, None): 50}, tally(rs))
    check("50 exposures", s.raw("GET", "/summary", O)[1]["open_exposures"] == 50)
    rs = s.burst([P("/advisories/A/exploited", F, f"x{i}", {"day": 1}) for i in range(50)])
    check("50 keys one flag", tally(rs) == {(200, None): 1, (409, "already_exploited"): 49}, tally(rs))
    rs = s.burst([P("/plans", O, f"p{i}", {"day": 1, "slots": 3 + i}) for i in range(50)])
    check("50 keys one plan", tally(rs) == {(201, None): 1, (409, "already_planned"): 49}, tally(rs))
    rs = s.burst([P("/plans", O, "pk", {"day": 2, "slots": 7})] * 50)
    check("same key plan x50", all(r[0] == 201 and r[1] == rs[0][1] for r in rs) and len(rs[0][1]["plan"]["upgrades"]) == 7, tally(rs))
    rs = s.burst([P("/plans", O, "pz", {"day": 3, "slots": i}) for i in range(50)])
    check("same key different bodies", tally(rs) == {(201, None): 1, (409, "idempotency_key_reuse"): 49}, tally(rs))
    rs = s.burst([P("/tokens", O, f"t{i}", {"role": "feed", "token": f"nf{i}", "day": 3}) for i in range(50)])
    check("50 tokens all given", tally(rs) == {(200, None): 50}, tally(rs))
    live = [i for i in range(50) if s.raw("POST", "/releases", token=f"nf{i}", key=f"live{i}", body={"package": "b", "version": f"1.0.{i}", "day": 3})[0] == 201]
    check("only one of 50 tokens lives", len(live) == 1, live); F2 = f"nf{live[0]}"
    rs = s.burst([P("/tokens", O, f"u{i}", {"team_id": f"t{i%4}", "token": "sametoken", "day": 3}) for i in range(50)])
    check("50 ask for one token", tally(rs) == {(200, None): 1, (409, "token_taken"): 49}, tally(rs))
    days = random.Random(1).sample(range(4, 54), 50)
    rs = s.burst([P("/releases", F2, f"d{d}", {"package": "c", "version": f"1.0.{d}", "day": d}) for d in days])
    check("racing days: accepted or stale", {k for k in tally(rs)} <= {(201, None), (409, "stale_time")} and s.raw("GET", "/summary", O)[1]["day"] == 53, tally(rs))
    # ---- kill -9 in the middle of writes; every answered request must still be true
    for rnd in range(4):
        fresh()
        answered, stop = [], [False]
        def writer(w):
            n = 0
            while not stop[0]:
                body = {"package": f"w{w}", "version": f"1.{rnd}.{n}", "day": n // 50}; key = f"w{w}-{n}"; n += 1
                try: r = s.raw("POST", "/releases", token=F, key=key, body=body, timeout=5)
                except Exception: return
                if r[0]: answered.append((body, key, r[:2]))
        ts = [Thread(target=writer, args=(w,)) for w in range(20)]
        for t in ts: t.start()
        time.sleep(0.15 + 0.15 * rnd); s.kill(); stop[0] = True
        for t in ts: t.join()
        boot = s.start()
        wrong = []
        for body, key, first in answered:
            r = s.raw("POST", "/releases", token=F, key=key, body=body, keep=True)
            if r[:2] != first: wrong.append((body, first, r[:2]))
            if first[0] == 201:
                r = s.raw("POST", "/releases", token=F, key=key + "!", body={**body, "day": 10**6}, keep=True)
                if code(r) != "already_released": wrong.append((body, r[:2]))
        check(f"kill -9 round {rnd}: {len(answered)} answered, boot {boot:.2f}s", not wrong and len(answered) > 20, wrong[:3])
    # ---- export into a fresh container; same answers, same replays
    fresh()
    s.raw("POST", "/releases", F, "r1", {"package": "a", "version": "1.0.0", "day": 0}); s.raw("POST", "/releases", F, "r2", {"package": "a", "version": "2.0.0", "day": 0})
    s.raw("POST", "/advisories", F, "a1", adv); s.raw("POST", "/deployments/d1/scans", S, "s1", {"day": 2, "packages": [{"package": "a", "version": "1.0.0"}]})
    refusal = s.raw("POST", "/releases", F, "stale", {"package": "a", "version": "3.0.0", "day": 1})
    plan = s.raw("POST", "/plans", O, "p1", {"day": 4, "slots": 5}); s.raw("POST", "/tokens", O, "t1", {"role": "feed", "token": "newfeed", "day": 4})
    doc = s.raw("GET", "/_test/export")
    check("export 200", doc[0] == 200)
    b = Svc(image, f"reviewer-race2-{port+1}", port + 1); made.append(b)
    check("import 204", b.raw("POST", "/_test/import", body=doc[1])[0] == 204)
    def same(where):
        check(where + ": reads equal", all(s.raw("GET", p, O)[:2] == b.raw("GET", p, O)[:2] for p in ("/summary", "/exposures", "/deployments/d1", "/advisories/A")))
        check(where + ": plan replay", b.raw("POST", "/plans", O, "p1", {"slots": 5, "day": 4})[:2] == plan[:2])
        check(where + ": refusal replay under the new token", b.raw("POST", "/releases", "newfeed", "stale", {"package": "a", "version": "3.0.0", "day": 1})[:2] == refusal[:2] and code(refusal) == "stale_time")
        check(where + ": old token unknown and taken", b.raw("GET", "/summary", F)[0] == 401 and code(b.raw("POST", "/tokens", O, where, {"role": "scanner", "token": F, "day": 4})) == "token_taken")
    same("imported"); b.restart(); same("imported then killed")
    before = b.raw("GET", "/_test/export")[1]
    bads = [None, [], {}, 1, "x", {"teams": []}, BODY]
    def walk(v, path=()):
        if isinstance(v, dict):
            for k in v: yield from walk(v[k], path + (k,))
        elif isinstance(v, list):
            for k in range(len(v)): yield from walk(v[k], path + (k,))
        else: yield path
    leaves = list(walk(doc[1])); rr = random.Random(5)
    for path in rr.sample(leaves, min(60, len(leaves))):
        d = json.loads(json.dumps(doc[1])); v = d
        for k in path[:-1]: v = v[k]
        old = v[path[-1]]
        v[path[-1]] = old + 1 if type(old) is int else (old + "x" if isinstance(old, str) else 7)
        bads.append(d)
    got = [b.raw("POST", "/_test/import", data=json.dumps(x).encode()) for x in bads]
    check(f"{len(bads)} foreign or edited documents refused", all(r[0] == 422 and code(r) == "validation_failed" for r in got),
          [(i, r[0], leaves and i) for i, r in enumerate(got) if r[0] != 422])
    check("refused imports changed nothing", b.raw("GET", "/_test/export")[1] == before)
    check("reset after import empties", b.raw("POST", "/_test/reset", body=BODY)[0] == 204 and b.raw("GET", "/summary", O)[1] == {"day": 0, "open_exposures": 0, "overdue": 0, "exploited_open": 0, "risk": 0})
    check("restart after reset keeps it empty", b.restart() < 60 and b.raw("GET", "/summary", O)[1]["day"] == 0 and b.raw("GET", "/deployments/d1", O)[1]["deployment"]["last_scan_day"] is None)
    check("burst answers under 1 s", slow < 1, slow)
finally:
    for x in made: x.rm()
print("FAILED:" if fails else "ALL PASS", fails); sys.exit(bool(fails))
