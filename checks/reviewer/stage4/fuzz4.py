"""Differential fuzz of stage 4 against model4.
fuzz4.py <image4> <port> <seed> <steps> [starting] [from=<image>] [old=1|2|3] [seeds=n]"""
import json, random, sys
from pathlib import Path
for d in ("stage3", "stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
import fuzz as F, fuzz2 as F2, fuzz3 as F3, order as O
from svc import Svc
from model import Model
from model2 import Model2
from model3 import Model3
from model4 import Model4
CLS = {"1": Model, "2": Model2, "3": Model3}
class Fuzz4(F3.Fuzz3):
    log = None
    def day(self):
        r = self.r.random()
        return self.m.day if r < .62 else self.m.day + self.r.choice([1, 1, 1, 2, 3, 7, 15]) if r < .96 else max(0, self.m.day - 1)
    def make(self):
        r, m = self.r, self.m
        if not isinstance(m, Model4): return super().make()
        x = r.random(); key = f"k{r.randrange(10**9)}" if r.random() < .97 else "dup"
        live = [a for a, v in m.adv.items() if v["withdrawn_day"] is None]
        if x < .07 and m.adv:
            a = r.choice(list(m.adv) if r.random() < .15 else live or list(m.adv)) if r.random() < .97 else "zz"; b = {"day": self.day()}
            if r.random() < .75: b["ranges"] = self.ranges2(m.adv[a]["ecosystem"] if a in m.adv else "plain")
            if r.random() < .5: b["severity"] = r.choice([0, 39, 40, 69, 70, 89, 90, 100, 101 if r.random() < .1 else 55])
            return ("POST", f"/advisories/{a}/amendments", {}, self.who("feed"), key, self.spoil(b) if r.random() < .08 else b)
        if x < .085 and m.adv: return ("POST", f"/advisories/{r.choice(live or ['zz'])}/withdrawal", {}, self.who("feed"), key, {"day": self.day(), **({"x": 1} if r.random() < .05 else {})})
        if x < .12 and m.adv:
            d = self.day(); b = {"day": d}
            if r.random() < .8: b["since"] = r.choice([d, max(0, d - 1), max(0, d - 5), max(0, d - 20), r.randint(0, d), r.choice([d + 1, -1, None, "1", 1.5])])
            return ("POST", f"/advisories/{r.choice(list(m.adv))}/exploited", {}, self.who("feed"), key, b)
        if x < .20:
            open_ = list(m.exp); d, a = r.choice(open_) if open_ and r.random() < .85 else (r.choice(list(m.dep) + ["zz"]), r.choice(list(m.adv) + ["zz"])); day = self.day(); b = {"deployment_id": d, "advisory_id": a, "until": day + r.choice([0, 0, 1, 2, 5, 30, -1 if r.random() < .2 else 3]), "day": day}
            return ("POST", "/acceptances", {}, self.who(r.choice(["ops", "team", "team"])), key, self.spoil(b) if r.random() < .06 else b)
        if x < .42 and m.rel:      # scans, mostly late
            ks = r.sample(sorted(m.rel), r.randint(0, min(9, len(m.rel)))); run = [{**self.named(e, q), "version": O.respell(e, r.choice(m.rel[e, q])[0], r)} for e, q in ks]
            return ("POST", f"/deployments/{r.choice(list(m.dep))}/scans", {}, self.who("scanner"), key, {"day": max(0, m.day + r.choice([0, 1, 0, -1, -1, -2, -3, -5, -8, -13, -14, -14, -15, -16])), "packages": run})
        req = super().make(); method, path, qy, tok, key, body = req
        if method == "GET" and "as_of" in qy and path in ("/summary", "/exposures"):
            a = qy["as_of"]; good = a.isdigit() and m.floor <= int(a) <= m.day
            if r.random() < .6:
                lo = max(int(a), m.low) if good else m.low
                qy = {**qy, "known": str(r.randint(lo, max(lo, m.day))) if r.random() < .93 else r.choice(["", "-1", "x", str(m.day + 1), str(max(0, lo - 1))])}
        elif method == "GET" and path in ("/summary", "/exposures") and r.random() < .02 and not ({"limit", "after", "ecosystem", "deployment_id"} & set(qy)): qy = {**qy, "known": str(m.day)}
        return (method, path, qy, tok, key, body)
    def step(self):
        if self.log is not None and not isinstance(self.m, Model4):      # an older stage: note what it accepts
            make = self.make; box = []
            def once(): box.append(make()); return box[-1]
            self.make = once; keys = len(self.m.keys)
            try: super().step()
            finally: self.__dict__.pop("make", None)
            method, path, _, tok, key, body = box[0]
            if method == "POST" and len(self.m.keys) > keys:
                k = list(self.m.keys)[-1]
                if self.m.keys[k][1][0] < 300: seg = path.strip("/").split("/"); self.log.append((seg[0] if len(seg) == 1 else seg[2], seg[1] if len(seg) > 1 else None, json.loads(json.dumps(body))))
        else: super().step()
    def to_stage4(self, new):
        st, doc, _ = self.s.raw("GET", "/_test/export"); assert st == 200
        a = new.raw("POST", "/_test/import", body=doc); assert a[0] == 204, a
        self.s, self.m = new, Model4.taken_over(self.m, json.loads(json.dumps(self.body0)), self.log)
    def every_pair(self, most=220):
        """The past once more: pairs of as_of and known, exposures and summary; deployments for as_of alone."""
        m = self.m; ops = [t for t, w in m.tok.items() if w[0] == "ops"][0]; near = sorted({x for d in m.ends for x in (d - 1, d) if m.floor <= x <= m.day}); n = 0
        pairs = [(a, None) for a in near] + [(a, k) for a in near for k in near if k >= max(a, m.low)]
        for a, k in (pairs if len(pairs) <= most else self.r.sample(pairs, most)):
            q = {"as_of": str(a), **({"known": str(k)} if k is not None else {})}
            for p, x in (("/summary", {}), ("/exposures", {"limit": "500"}), *([("/deployments/" + self.r.choice(list(m.dep)), {})] if k is None else [])):
                req = ("GET", p, {**q, **x}, ops, None, None); want = m.handle(*req); got = self.send(req); n += 1
                if (got[0], got[1]) != want: self.fail(req, want, (got[0], got[1]), "the past differs")
        return n
def main():
    image, port, seed, steps = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]); opts = dict(a.split("=", 1) if "=" in a else (a, "1") for a in sys.argv[5:])
    starting = "starting" in opts; s = Svc(image, f"reviewer-f4-{port}", port, env=["PLANNER=starting"] if starting else []); one = Svc(opts["from"], f"reviewer-f4-{port}-old", port + 100) if "from" in opts else None; total = {}
    if starting:
        orig = Model4.check_plan
        Model4.check_plan = lambda self, day, slots, ups: orig(self, day, slots, ups) or (None if F3.subset(self.starting(day, slots), ups) else f"singles of the starting policy missing: {self.starting(day, slots)}")
    try:
        for sd in range(seed, seed + int(opts.get("seeds", 4))):
            f = Fuzz4(one or s, sd, False, CLS[opts["old"]] if one else Model4); f.log = [] if one else None; olds = []; n = 0
            for i in range(steps):
                if one and i == steps // 3: f.to_stage4(s); olds = list(f.sent)
                if olds and i < steps // 3 + 150 and f.r.random() < .5: F2.replay(f, olds)
                f.step()
                if i and i % (steps // 3) == steps // 6 and (not one or i > steps // 3):
                    if f.r.random() < .5: s.restart()
                    else:
                        st, doc, _ = s.raw("GET", "/_test/export"); assert st == 200, st
                        assert s.raw("POST", "/_test/reset", body=F2._reset(random.Random(1)))[0] == 204
                        a = s.raw("POST", "/_test/import", body=doc); assert a[0] == 204, a
                    if not one or i > steps // 3: n += f.every_pair(60)
            n += f.every_pair()
            for k, v in f.seen.items(): total[k] = total.get(k, 0) + v
            kinds = {}
            for k, _, b in f.m.log: kinds[k] = kinds.get(k, 0) + 1
            made = [p for p in f.m.plans.values() if p]
            print("seed", sd, "ok", f.n + n, "requests; past reads", n, "day", f.m.day, "exposures", len(f.m.exp), "accepted", len(f.m.acc), {k: kinds.get(k, 0) for k in ("scans", "amendments", "withdrawal", "exploited", "acceptances")}, "plans", len(made), "upgrades", sum(map(len, made)), flush=True)
        print("answers:", dict(sorted(total.items()))); print("log:", s.logs()[:2])
    finally: s.rm(); one and one.rm()
if __name__ == "__main__": main()
