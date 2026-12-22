"""Requirements made to be difficult for the search of rule 4. Usage: hard.py <image> <port> [deployments]"""
import json, random, sys, time
from threading import Thread
from pathlib import Path
for d in ("stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
from svc import Svc, code
from model3 import Model3
image, port = sys.argv[1], int(sys.argv[2]); N = int(sys.argv[3]) if len(sys.argv) > 3 else 300; KINDS = sys.argv[4].split(",") if len(sys.argv) > 4 else ["random", "narrow", "chain", "parity", "ceilings"]
s = Svc(image, f"reviewer-hard-{port}", port)
def build(kind, seed, eco):
    r = random.Random(seed); P = [f"h{i:02}" for i in range(30)]; V = 30; rel = []
    v = lambda i: f"1.{i}.0"
    for i, p in enumerate(P):
        for k in range(V):
            others = [q for q in P if q != p]
            if kind == "random": req = [(q, *sorted(r.sample(range(0, V + 1), 2))) for q in r.sample(others, 10)]
            elif kind == "narrow": req = [(q, a := r.randrange(V - 3), a + r.randint(2, 6)) for q in r.sample(others, 10)]
            elif kind == "chain": req = [(P[j], k, k + 2) for j in range(i + 1, min(30, i + 11))]           # everybody moves together
            elif kind == "parity": req = [(P[(i + j) % 30], (a := r.randrange(1, V - 8)), a + 14) for j in range(1, 11)] if k else []
            else: req = [(q, 0, r.randint(12, 30)) for q in r.sample(others, 10)]                            # "ceilings"
            rel.append({"ecosystem": eco, "package": p, "version": v(k), "day": 0, "requires": [{"package": q, "range": {"introduced": v(a), "fixed": v(b)}} for q, a, b in req]})
    adv = [{"advisory_id": f"A{i}", "ecosystem": eco, "package": P[i % 30], "ranges": [{"introduced": None, "fixed": v(1 + i % 20)}], "severity": 50 + i % 50, "likelihood": 100, "day": 0} for i in range(60)]
    rq = lambda a, b: [{"package": "zeasy", "range": {"introduced": a, "fixed": b}}]
    rel += [{"ecosystem": eco, "package": "zeasy", "version": x, "day": 0} for x in (v(0), v(1))] + [{"ecosystem": eco, "package": "zclient", "version": v(0), "day": 0, "requires": rq(None, v(1))}, {"ecosystem": eco, "package": "zclient", "version": v(1), "day": 0, "requires": rq(v(1), None)}]
    adv += [{"advisory_id": "EASY", "ecosystem": eco, "package": "zeasy", "ranges": [{"introduced": None, "fixed": v(1)}], "severity": 10, "likelihood": 1, "day": 0}, {"advisory_id": "TRAP", "ecosystem": eco, "package": "zeasy", "ranges": [{"introduced": v(1), "fixed": None}], "severity": 99, "likelihood": 1, "day": 0}]
    return P, rel, adv
try:
    bad = []
    for kind in KINDS:
        for eco in ("plain", "wren"):
            body = {"teams": [{"team_id": "t", "token": "tt"}], "feed_token": "f", "scanner_token": "s", "ops_token": "o", "deployments": [{"deployment_id": f"d{i:03}", "team_id": "t", "criticality": 1 + i % 5, "windows": [0, 1, 2, 3, 4, 5, 6]} for i in range(N)]}
            assert s.raw("POST", "/_test/reset", body=body)[0] == 204; P, rel, adv = build(kind, 7, eco); r = random.Random(3)
            for i, x in enumerate(rel): a = s.raw("POST", "/releases", "f", f"r{i}", x, keep=True); assert a[0] == 201, a
            for i, x in enumerate(adv): assert s.raw("POST", "/advisories", "f", f"a{i}", x, keep=True)[0] == 201
            scans = {}; slow_scan = 0
            for i in range(N):
                run = [{"ecosystem": eco, "package": p, "version": f"1.{r.choice([0, 0, 0, 1, 2])}.0"} for p in P] if i < N - 10 else [{"ecosystem": eco, "package": p, "version": "1.0.0"} for p in ("zeasy", "zclient")]; scans[f"d{i:03}"] = run
                a = s.raw("POST", f"/deployments/d{i:03}/scans", "s", f"s{i}", {"day": 0, "packages": run}, keep=True); assert a[0] == 200; slow_scan = max(slow_scan, a[2])
            times, used, simple = [], [], []
            m = Model3(json.loads(json.dumps(body)))          # rule 3 by the model; rule 4 cannot be searched here
            for x in rel: m.v_releases(x); m.d_releases(x)
            for d, run in scans.items(): m.dep[d]["packages"] = {(eco, p["package"]): p["version"] for p in run}
            for j, slots in enumerate((36, 1000, 1)):
                a = s.raw("POST", "/plans", "o", f"p{j}", {"day": 1 + j, "slots": slots}, timeout=120); assert a[0] == 201, a[:2]
                ups = a[1]["plan"]["upgrades"]; times.append(round(a[2] * 1e3)); used.append(len(ups)); has, _ = m.plan_state(ups)
                left = slots - m.cost(ups); made = sum(u["package"] == "zeasy" for u in ups)
                simple.append(made)
                if left >= 2 and made < 10: bad.append((kind, eco, slots, f"{left} slots left, {made} of 10 simple pairs made"))
                if m.cost(ups) > slots or any(m.broken(d, x) for d, x in has.items()): bad.append((kind, eco, slots, "rule 3"))
            out = [None] * 50
            def ask(i): out[i] = s.raw("POST", "/plans", "o", f"b{i}", {"day": 10 + i, "slots": 1000}, timeout=120, later=True)
            ts = [Thread(target=ask, args=(i,)) for i in range(50)]
            for t in ts: t.start(); time.sleep(.0005)
            for t in ts: t.join()
            g = s.raw("GET", "/exposures?limit=500", "o")[2]
            print(f"{kind:9}{eco:6} single plans {times} ms with {used} upgrades, simple pairs {simple} of 10; 50 in flight {max(a[2] for a in out)*1e3:.0f} ms; scan {slow_scan*1e3:.0f} ms, exposures {g*1e3:.0f} ms{'  OVER 1 s' if max(*times, max(a[2] for a in out)*1e3) > 1000 else ''}", flush=True)
            time.sleep(.2)
    lines = s.logs(); kinds = {}
    for l in lines: k = " ".join(w for w in l.split() if not any(c.isdigit() for c in w))[:110]; kinds[k] = kinds.get(k, 0) + 1
    print("log:", kinds); print("broken:", bad)
finally: s.rm()
