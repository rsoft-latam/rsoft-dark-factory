"""Differential fuzz of stage 3 against model3. fuzz3.py <image3> <port> <seed> <steps> [starting] [from=<image>] [old=1|2]"""
import json, random, sys
from pathlib import Path
for d in ("stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
import fuzz as F, fuzz2 as F2, order as O
from svc import Svc
from model import Model
from model2 import Model2
from model3 import Model3
F2.P[:] = ["a", "libz", "constructor", "a-b", "b", "c9"]
class Fuzz3(F2.Fuzz2):
    def __init__(self, s, seed, starting, cls=Model3):
        super().__init__(s, seed, starting); self.m = cls(json.loads(json.dumps(self.body0))); self.eco2 = self.r.sample(O.ECOS, 2)
    def version(self, eco):
        p = self.pool.setdefault(eco, [v for v in (O.make(eco, self.r) for _ in range(16)) if O.valid(eco, v)])
        v = self.r.choice(p); return O.respell(eco, v, self.r) if self.r.random() < .3 else v
    def make(self):
        r, m = self.r, self.m; req = super().make(); method, path, qy, tok, key, body = req
        if not isinstance(m, Model3): return req
        if method == "GET" and r.random() < .5 and not (path == "/exposures" and any(k in qy for k in ("limit", "after", "ecosystem", "deployment_id")) and r.random() < .3):
            lo = m.floor; day = r.randint(lo, m.day) if r.random() < .5 else r.choice([d for d in m.ends]) + r.choice([0, 0, -1, 1])
            x = str(max(0, day)) if r.random() < .93 else r.choice(["", "-1", "x", "1.5", str(m.day + 1), "1e1", " 1"])
            faults = lambda q: q.get("limit") in ("0", "501", "-1", "x", "", "1.5") or q.get("after", "A/a").count("/") != 1 or q.get("after", "").startswith("/") or q.get("after", "").endswith("/") or "é" in q.get("after", "") or q.get("ecosystem", "plain") not in O.ECOS
            return (method, path, {**qy, "as_of": x}, tok, key, body) if not faults(qy) else req
        if path == "/releases" and isinstance(body, dict) and req not in self.sent and r.random() < .75 and isinstance(body.get("package"), str):
            e = body.get("ecosystem", "plain")
            if e in O.ECOS:
                q = [{"package": p, "range": self.ranges2(e)[0]} for p in r.sample([p for p in F2.P if p != body["package"]], r.choice([1, 1, 2, 3]))]
                if r.random() < .12:
                    w = r.randrange(9)
                    if w == 0: q = None
                    elif w == 1: q.append(dict(q[0]))
                    elif w == 2: q[0]["package"] = body["package"]
                    elif w == 3: q[0]["ecosystem"] = e
                    elif w == 4: q[0]["range"] = None
                    elif w == 5: q[0]["range"] = {"introduced": O.spoil(self.version(e), r), "fixed": None}
                    elif w == 6: q[0].pop("range")
                    elif w == 7: q = [{"package": f"p{i}", "range": {"introduced": None, "fixed": None}} for i in range(r.choice([10, 11]))]
                    else: v = self.version(e); q[0]["range"] = {"introduced": v, "fixed": O.respell(e, v, r)}
                return (method, path, qy, tok, key, {**body, "requires": q})
        return req
    def to_stage3(self, new):
        st, doc, _ = self.s.raw("GET", "/_test/export"); assert st == 200
        a = new.raw("POST", "/_test/import", body=doc); assert a[0] == 204, a
        self.s, self.m = new, Model3.taken_over(self.m)
def subset(pre, ups):
    k = lambda u: str(sorted(u.items())); have = {k(u) for u in ups}; return all(k(u) in have for u in pre)
def main():
    image, port, seed, steps = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]); opts = dict(a.split("=", 1) if "=" in a else (a, "1") for a in sys.argv[5:])
    starting = "starting" in opts; env = ["PLANNER=starting"] if starting else []
    s = Svc(image, f"reviewer-f3-{port}", port, env=env); one = Svc(opts["from"], f"reviewer-f3-{port}-old", port + 100) if "from" in opts else None; total = {}; via = broken = plans = sets = 0
    try:
        for sd in range(seed, seed + int(opts.get("seeds", 4))):
            f = Fuzz3(one or s, sd, False, {"1": Model, "2": Model2}[opts["old"]] if one else Model3); step = f.step; m0 = None
            if starting and sd == seed:         # the singles of the policy must be in the plan; the sets leave a choice
                orig = f.m.check_plan.__func__
                def both(self, day, slots, ups): return orig(self, day, slots, ups) or (None if subset(self.starting(day, slots), ups) else f"singles of the starting policy missing: {self.starting(day, slots)}")
                Model3.check_plan = both
            olds = []
            for i in range(steps):
                if one and i == steps // 3: f.to_stage3(s); olds = list(f.sent)
                if olds and i < steps // 3 + 150 and f.r.random() < .5: F2.replay(f, olds)
                f.step()
                if i and i % (steps // 3) == steps // 6 and (not one or i > steps // 3):
                    if f.r.random() < .5: s.restart()
                    else:
                        st, doc, _ = s.raw("GET", "/_test/export"); assert st == 200, st
                        assert s.raw("POST", "/_test/reset", body=F2._reset(random.Random(1)))[0] == 204
                        a = s.raw("POST", "/_test/import", body=doc); assert a[0] == 204, a
            # every day since the floor, read once more at the end
            ops = [t for t, w in f.m.tok.items() if w[0] == "ops"][0]; days = sorted({x for d in f.m.ends for x in (d, d + 1) if f.m.floor <= x <= f.m.day})
            for d in days:
                for p, q in (("/summary", {}), ("/exposures", {"limit": "500"}), ("/deployments/" + f.r.choice(list(f.m.dep)), {})):
                    req = ("GET", p, {**q, "as_of": str(d)}, ops, None, None); want = f.m.handle(*req); got = f.send(req); have = (got[0], got[1])
                    if have != want: f.fail(req, want, have, "past differs at the end")
            for k, v in f.seen.items(): total[k] = total.get(k, 0) + v
            made = [p for p in f.m.plans.values() if p]
            print("seed", sd, "ok", f.n + 3 * len(days), "requests; days read again", len(days), "exposures", len(f.m.exp), "with via", sum(bool(r["via"]) and r["via"] != [r["package"]] for r in f.m.rows()), "plans", len(made), "upgrades", sum(map(len, made)), flush=True)
        print("answers:", dict(sorted(total.items()))); print("log:", s.logs()[:2])
    finally: s.rm(); one and one.rm()
if __name__ == "__main__": main()
