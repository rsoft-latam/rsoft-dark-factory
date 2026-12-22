"""Differential fuzz of stage 2 against model2. Usage:
fuzz2.py <image2> <port> <seed> <steps> [starting] [from=<image1>]
With from=, the first third of each seed runs on the stage-1 service, whose export is then imported."""
import json, random, sys
from pathlib import Path
sys.path.insert(1, str(Path(__file__).resolve().parents[1] / "stage1"))
import fuzz as F, order as O
from svc import Svc
from model import Model
from model2 import Model2
P = ["a", "libz", "constructor", "a-b"]

class Fuzz2(F.Fuzz):
    def __init__(self, s, seed, starting, fake=False):
        super().__init__(s, seed, starting); self.m = Model2(json.loads(json.dumps(self.body0))); self.pool = {}
    @property
    def body0(self): return self._body
    def version(self, eco):
        p = self.pool.setdefault(eco, [v for v in (O.make(eco, self.r) for _ in range(40)) if O.valid(eco, v)])
        v = self.r.choice(p); return O.respell(eco, v, self.r) if self.r.random() < .3 else v
    def named(self, eco, p): return {"package": p} if eco == "plain" and self.r.random() < .5 else {"ecosystem": eco, "package": p}
    def ranges2(self, eco):
        import functools
        out = []
        for _ in range(self.r.choice([1, 1, 2, 3, 10])):
            a, b = sorted((self.version(eco), self.version(eco)), key=functools.cmp_to_key(lambda x, y: O.cmp(eco, x, y)))
            out.append({"introduced": self.r.choice([a, a, None]), "fixed": self.r.choice([b, b, None])})
        return out
    def make(self):
        r, m = self.r, self.m
        if r.random() < .35 or not isinstance(m, Model2):
            req = super().make(); method, path, qy, tok, key, body = req
            if isinstance(m, Model2) and path == "/exposures" and r.random() < .5:
                fault = any(k in ("limit", "after") for k in qy)
                req = (method, path, {**qy, "ecosystem": r.choice(list(O.ECOS) * 3 + ([] if fault else ["", "pip", "Plain"]))}, tok, key, body)
            if method == "GET" or path in ("/tokens", "/plans") or "changes" in path or "exploited" in path or req in self.sent or not isinstance(m, Model2): return req
        kind = r.choices(["rel", "adv", "scan", "yank", "freeze", "plan"], [20, 12, 26, 6, 6, 8])[0]
        eco, p, day, key = r.choice(O.ECOS), r.choice(P), self.day(), f"k{r.randrange(10**9)}" if r.random() < .97 else "dup"
        if kind == "rel": path, role, b = "/releases", "feed", {**self.named(eco, p), "version": self.version(eco), "day": day}
        elif kind == "yank":
            ks = [k for k in m.rel]; (eco, p) = r.choice(ks) if ks and r.random() < .9 else (eco, p)
            v = r.choice(m.rel[eco, p])[0] if (eco, p) in m.rel and r.random() < .9 else self.version(eco)
            path, role, b = "/yanks", "feed", {**self.named(eco, p), "version": O.respell(eco, v, r), "day": day}
        elif kind == "freeze":
            a = day + r.choice([0, 0, 1, 3, -1] if r.random() < .3 else [0, 0, 1, 3]); path, role = "/freezes", r.choice(["ops", "team"])
            b = {"deployment_id": r.choice(list(m.dep) + ["zz"]), "from": a, "until": a + r.choice([0, 1, 6, 30] + ([-1] if r.random() < .2 else [])), "day": day}
        elif kind == "adv": path, role, b = "/advisories", "feed", {"advisory_id": r.choice(F.NASTY_IDS + [f"B{i}" for i in range(60)]), **self.named(eco, p), "ranges": self.ranges2(eco), "severity": r.choice([0, 39, 40, 69, 70, 89, 90, 100]), "likelihood": 5, "day": day}
        elif kind == "plan": path, role, b = "/plans", "ops", {"day": day, "slots": r.choice([0, 1, 1, 2, 3, 5, 1000])}
        else:
            ks = r.sample(sorted(m.rel), r.randint(0, min(9, len(m.rel)))); run = []
            for e, q in ks: run.append({**self.named(e, q), "version": O.respell(e, r.choice(m.rel[e, q])[0], r) if r.random() < .98 else self.version(e)})
            if run and r.random() < .03: run.append(dict(run[0]))
            path, role, b = f"/deployments/{r.choice(list(m.dep))}/scans", "scanner", {"day": day, "packages": run}
        if r.random() < .1:
            b = self.spoil(b)
            spots = [x for x in [b, *(y for v in (b or {}).values() if isinstance(v, list) for y in v)] if isinstance(x, dict) and "version" in x] if isinstance(b, dict) else []
            if spots and r.random() < .6:
                x = r.choice(spots); x[r.choice(["version", "ecosystem"])] = r.choice([None, "pip", "", "Plain", "heron", O.spoil(self.version(eco), r)])
        return ("POST", path, {}, self.who(role), key, b)
    def to_stage2(self, new):
        st, doc, _ = self.s.raw("GET", "/_test/export"); assert st == 200
        a = new.raw("POST", "/_test/import", body=doc); assert a[0] == 204, a
        self.s, self.m = new, Model2.taken_over(self.m)

_reset = F.reset_body
def remember(r):
    b = _reset(r); Fuzz2._body = json.loads(json.dumps(b)); return b
F.reset_body = remember

def main():
    image, port, seed, steps = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
    starting = "starting" in sys.argv[5:]; old = next((a[5:] for a in sys.argv[5:] if a.startswith("from=")), None); env = ["PLANNER=starting"] if starting else []
    s = Svc(image, f"reviewer-fz-{port}", port, env=env); one = Svc(old, f"reviewer-fz-{port}-one", port + 100, env=env) if old else None; total = {}
    try:
        for sd in range(seed, seed + 4):
            f = Fuzz2(one or s, sd, starting)
            if one: f.m = Model(json.loads(json.dumps(Fuzz2._body)))
            for i in range(steps):
                if one and i == steps // 3: f.to_stage2(s); olds = list(f.sent)
                if one and steps // 3 < i < steps // 3 + 200 and olds: f.r.random() < .5 and replay(f, olds)
                f.step()
                if i and i % (steps // 3) == steps // 6 and (not one or i > steps // 3):
                    if f.r.random() < .5: s.restart()
                    else:
                        st, doc, _ = s.raw("GET", "/_test/export"); assert st == 200, st
                        assert s.raw("POST", "/_test/reset", body=_reset(random.Random(1)))[0] == 204
                        a = s.raw("POST", "/_test/import", body=doc); assert a[0] == 204, a
            for k, v in f.seen.items(): total[k] = total.get(k, 0) + v
            print("seed", sd, "ok", f.n, "requests; exposures", len(f.m.exp), "freezes", len(f.m.freezes), "yanked", sum(x[1] for v in f.m.rel.values() for x in v), flush=True)
        print("answers:", dict(sorted(total.items()))); print("log:", s.logs()[:2])
    finally: s.rm(); one and one.rm()

def replay(f, olds):
    """Ask an old stage-1 request again through the usual comparison."""
    req = f.r.choice(olds); keep = f.make; f.make = lambda: req
    try: f.step()
    finally: del f.__dict__["make"]
if __name__ == "__main__": main()
