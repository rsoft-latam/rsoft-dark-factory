"""Ordinary fleets (50 to 100 deployments, few requirements, many free slots), something happening between the plans; nobody need carry them out.
Rules 3 and 4 by exact search. Usage: ordinary.py <image> <port> <seed> <seconds> [starting]"""
import json, random, sys, time, os
from pathlib import Path
for d in ("stage3", "stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
from svc import Svc
from model4 import Model4
image, port, seed, secs = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), float(sys.argv[4]); ECO = ["plain", "wren", "heron", "crane"]
if image.startswith("host:") and os.path.exists(f"/tmp/rev-{port}.log"): os.remove(f"/tmp/rev-{port}.log")
s = Svc(image, f"reviewer-ord-{port}", port, env=["PLANNER=starting"] if "starting" in sys.argv else []); bad = []; plans = fleets = req_n = full = posts = 0; end = time.time() + secs; slow = 0; v = lambda i: f"1.{i}.0"
try:
    while time.time() < end and len(bad) < 5:
        r = random.Random(seed * 1000 + fleets); fleets += 1; AWAY = "away" in sys.argv; T = 2 if AWAY else 8; D = 120 if AWAY else r.randint(50, 100); V = r.randint(8, 16); P = [(ECO[i % 4], f"p{i:02}") for i in range(16)]; most = r.choice([1, 1, 1, 2])
        body = {"teams": [{"team_id": f"t{i}", "token": f"tt{i}"} for i in range(T)], "feed_token": "f", "scanner_token": "s", "ops_token": "o", "deployments": [{"deployment_id": f"d{i}", "team_id": f"t{i % T}", "criticality": r.randint(1, 5), "windows": list(range(7)) if r.random() < .8 else r.sample(range(7), 3)} for i in range(D)]}
        assert s.raw("POST", "/_test/reset", body=body, keep=True)[0] == 204; m = Model4(json.loads(json.dumps(body))); real = m.present; n = 0; day = 0
        def both(path, tok, b):
            global posts, slow
            k = f"k{len(m.keys)}-{tok}"; a = s.raw("POST", path, tok, k, b, keep=True); w = m.handle("POST", path, {}, tok, k, b); posts += 1; slow = max(slow, a[2]); assert a[0] == w[0], (path, b, a[:2], w); return a[1], k
        m.present = lambda: None                                # the account is worked out once the filling is over
        def needs(e, p, i):
            out = []
            for q in r.sample([x for x in P if x[0] == e and x[1] != p], r.choice([0, 1, 1, most])):
                lo = r.randint(max(0, i - 2), min(i, V - 1)); out.append({"package": q[1], "range": {"introduced": v(lo) if r.random() < .7 else None, "fixed": v(lo + r.randint(2, 6)) if r.random() < .5 else None}})
            return out
        nxt = {p: V for p in P}
        for e, p in P:
            for i in range(V): both("/releases", "f", {"ecosystem": e, "package": p, "version": v(i), "day": 0, "requires": needs(e, p, i)})
        scan = lambda d, hi: both(f"/deployments/d{d}/scans", "s", {"day": day, "packages": [{"ecosystem": e, "package": p, "version": v(r.randint(0, hi))} for e, p in r.sample(P, r.randint(8, 16))]})
        m.present = real
        for a in range(r.randint(15, 40)): e, p = r.choice(P); both("/advisories", "f", {"advisory_id": f"A{a}", "ecosystem": e, "package": p, "ranges": [{"introduced": r.choice([None, None, v(r.randint(0, 2))]), "fixed": v(r.randint(3, V))}], "severity": r.randint(1, 100), "likelihood": 9, "day": 0})
        m.present = lambda: None
        for d in range(D): scan(d, 4)
        m.present = real; m.present()
        for step in range(14):
            day += r.choice([1, 1, 1, 3, 20]); what = r.choice(["release", "yank", "scan", "amend", "withdraw", "flag", "accept", "none", "release", "yank"]); e, p = r.choice(P); live = [a for a, x in m.adv.items() if x["withdrawn_day"] is None]
            if AWAY and step:      # everybody reports, and nothing that was planned has been done
                m.present = lambda: None
                for d in range(D):
                    run = m.dep[f"d{d}"]["packages"]; both(f"/deployments/d{d}/scans", "s", {"day": day, "packages": [{"ecosystem": e_, "package": p_, "version": x} for (e_, p_), x in run.items()]})
                m.present = real; m.present()
            if what == "release": both("/releases", "f", {"ecosystem": e, "package": p, "version": v(nxt[e, p]), "day": day, "requires": needs(e, p, V)}); nxt[e, p] += 1
            elif what == "yank": both("/yanks", "f", {"ecosystem": e, "package": p, "version": v(nxt[e, p] - 1), "day": day}) if (("yk", e, p, nxt[e, p]) not in m.keys and not m.__dict__.setdefault("yk", set()) & {(e, p, nxt[e, p])}) else None; m.__dict__.setdefault("yk", set()).add((e, p, nxt[e, p]))
            elif what == "scan": [scan(r.randrange(D), 6) for _ in range(3)]
            elif what == "amend": both(f"/advisories/{r.choice(live)}/amendments", "f", {"day": day, "ranges": [{"introduced": None, "fixed": v(r.randint(1, V))}]})
            elif what == "withdraw": both(f"/advisories/{r.choice(live)}/withdrawal", "f", {"day": day})
            elif what == "flag": both(f"/advisories/{r.choice(live)}/exploited", "f", {"day": day})
            elif what == "accept" and m.exp: d, a = r.choice(sorted(m.exp)); both("/acceptances", "o", {"deployment_id": d, "advisory_id": a, "until": day + 3, "day": day})
            slots = r.choice([60, 300, 1000, 1000]); most_up = 0; ans, k = both("/plans", "o", {"day": day, "slots": slots}); ups = ans["plan"]["upgrades"]; plans += 1; why = m.check_plan(day, slots, ups); m.adopt(("ops", None), k, ups); full += m.cost(ups) < slots
            if why: bad.append((fleets, step, day, slots, what)); print("WRONG fleet", fleets, "step", step, "day", day, "after", what, why[:260], flush=True)
            if time.time() > end + 15: break
    lines = s.logs(); cnt = lambda t: sum(t in l for l in lines)
    print(f"{fleets} fleets, {plans} plans, {full} with slots left over (rule 4 counts), {posts} requests all as the model says, slowest {slow*1e3:.0f} ms; wrong {len(bad)}; log: cut off {cnt('cut off')}, quick {cnt('quick planner')}, starting {cnt('starting policy')}")
finally: s.rm()
