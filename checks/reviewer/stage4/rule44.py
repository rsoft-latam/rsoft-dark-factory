"""Many small fleets with tight requirements, one or two plans each: rules 3 and 4 by exact search.
Usage: rule4.py <image> <port> <seed> <cases> [starting]"""
import json, random, sys
from pathlib import Path
for d in ("stage3", "stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
from svc import Svc
from model4 import Model4 as Model3
image, port, seed, cases = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
s = Svc(image, f"reviewer-r44-{port}", port, env=["PLANNER=starting"] if "starting" in sys.argv else []); sets = owed = plans = 0; bad = []
try:
    for c in range(cases):
        r = random.Random(seed * 100000 + c); eco = r.choice(["plain", "wren"]); P = [f"p{i}" for i in range(r.randint(3, 7))]; V = r.randint(2, 5); D = r.randint(1, 3); v = lambda i: f"1.{i}.0"
        body = {"teams": [{"team_id": "t", "token": "tt"}], "feed_token": "f", "scanner_token": "s", "ops_token": "o", "deployments": [{"deployment_id": f"d{i}", "team_id": "t", "criticality": r.randint(1, 5), "windows": [0, 1, 2, 3, 4, 5, 6]} for i in range(D)]}
        assert s.raw("POST", "/_test/reset", body=body, keep=True)[0] == 204; m = Model3(json.loads(json.dumps(body))); n = 0
        def both(path, tok, b):
            global n_; k = f"k{len(m.keys)}-{tok}"; a = s.raw("POST", path, tok, k, b, keep=True); w = m.handle("POST", path, {}, tok, k, b); assert a[0] == w[0], (a[:2], w); return a[1], k
        for p in P:
            for i in range(V):
                req = []
                for q in r.sample([x for x in P if x != p], r.choice([0, 1, 1, 2, min(3, len(P) - 1)])):
                    a, b = sorted(r.sample(range(V + 1), 2)); lo = max(0, i - 1) if r.random() < .6 else a; req.append({"package": q, "range": {"introduced": v(lo) if r.random() < .8 else None, "fixed": v(lo + r.randint(1, 2)) if r.random() < .6 else None}})
                both("/releases", "f", {"ecosystem": eco, "package": p, "version": v(i), "day": 0, "requires": req})
        for a in range(r.randint(1, 3)):
            lo = r.choice([None, v(0)]); both("/advisories", "f", {"advisory_id": f"A{a}", "ecosystem": eco, "package": r.choice(P), "ranges": [{"introduced": lo, "fixed": v(r.randint(1, V))}], "severity": r.randint(1, 100), "likelihood": 9, "day": 0})
        for d in range(D): both(f"/deployments/d{d}/scans", "s", {"day": 0, "packages": [{"ecosystem": eco, "package": p, "version": v(r.choice([0, 0, 0, 1]) % V)} for p in r.sample(P, r.randint(2, len(P)))]})
        if r.random() < .3: both("/yanks", "f", {"ecosystem": eco, "package": r.choice(P), "version": v(V - 1), "day": 0})
        for d, a in sorted(m.exp):
            if r.random() < .45: both("/acceptances", "o", {"deployment_id": d, "advisory_id": a, "until": r.choice([0, 1, 1, 5]), "day": 0})
        if r.random() < .3 and m.adv: both(f"/advisories/{r.choice(list(m.adv))}/amendments", "f", {"day": 0, "ranges": [{"introduced": None, "fixed": v(r.randint(1, V))}]})
        for day in (1, 2):
            slots = r.choice([0, 1, 2, 3, 4, 6, 1000]); ans, k = both("/plans", "o", {"day": day, "slots": slots}); ups = ans["plan"]["upgrades"]; plans += 1
            singles = m.starting(day, slots); why = m.check_plan(day, slots, ups)
            if "starting" in sys.argv and not why:
                h = lambda u: str(sorted(u.items())); why = None if {h(u) for u in singles} <= {h(u) for u in ups} else f"singles missing {singles}"
            sets += len(ups) > len(singles); owed += bool(m.check_plan(day, slots, singles)); m.adopt(("ops", None), k, ups)
            if why: bad.append((c, day, slots, why)); print("WRONG case", c, "day", day, "slots", slots, why[:600], "\n plan", ups, flush=True)
        if len(bad) > 3: break
    print(f"{plans} plans, in {owed} of them single upgrades alone would break rule 4; wrong {len(bad)}; log {s.logs()[:2]}")
finally: s.rm()
