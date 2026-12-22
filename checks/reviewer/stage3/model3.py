"""Reference model of stage 3 on top of my stage-2 model: requirements, via, rules 3 and 4, as_of."""
import copy, functools, json, re, sys
from pathlib import Path
for d in ("stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
from model import Err, bad, shape, name, integer, PKG
from model2 import Model2, eco_of, vers
import order as O

def in_range(e, v, r): return v is not None and O.inside(e, v, [r])

class Model3(Model2):
    def __init__(self, reset):
        super().__init__(reset); self.start3(0)
    def start3(self, floor):
        self.req, self.floor, self.ends = {}, floor, {}; self.keep()
    @classmethod
    def taken_over(cls, old):
        m = cls.__new__(cls)
        src = old if isinstance(old, Model2) else Model2.taken_over(old)
        m.__dict__.update(src.__dict__); m.start3(m.day); return m
    def keep(self):
        self.ends[self.day] = ({k: v for k, v in self.exp.items()}, {d: {**x, "packages": dict(x["packages"])} for d, x in self.dep.items()}, {a: dict(x) for a, x in self.adv.items()})
    def at(self, day):
        """The model as it stood at the end of `day`."""
        m = copy.copy(self); m.exp, m.dep, m.adv = self.ends[max(d for d in self.ends if d <= day)]; m.day = day; return m

    # ---- requirements
    def needs(self, pk, text):
        r = self.find(pk, text)
        return [((pk[0], q["package"]), q["range"]) for q in self.req.get((pk, r[0]), ())] if r else []
    def via(self, running):
        edges = {k: [q for q, _ in self.needs(k, v) if q in running] for k, v in running.items()}
        tops = [k for k in running if not any(k in e for o, e in edges.items() if o != k)]
        out = {k: set() for k in running}
        for t in tops:
            todo, seen = [t], {t}
            while todo:
                k = todo.pop(); out[k].add(t[1])
                for q in edges[k]:
                    if q not in seen: seen.add(q); todo.append(q)
        return {k: sorted(v) for k, v in out.items()}
    def rows(self, team=None, eco=None):
        got = super().rows(team, eco); memo = {}
        for r in got:
            d = r["deployment_id"]
            if d not in memo: memo[d] = self.via(self.dep[d]["packages"])
            r["via"] = memo[d][r["ecosystem"], r["package"]]
        return got
    def broken(self, d, moved):
        """Requirements of or on a moved package that would not hold: first one, or None."""
        run = {**self.dep[d]["packages"], **moved}
        for k, v in run.items():
            for q, rng in self.needs(k, v):
                if (k in moved or q in moved) and not in_range(q[0], run.get(q), rng): return k, q, rng
        return None
    def group_cost(self, groups, moved):
        return sum(k[0] == "plain" or (k, v) not in groups for k, v in moved.items())
    def newer(self, d, k):
        return [r[0] for r in self.rel.get(k, ()) if not r[1] and O.cmp(k[0], r[0], self.dep[d]["packages"][k]) > 0]
    def repair(self, d, has, groups, left, first, limit=None):
        """Smallest set that contains `first` and may join the plan, or None. Exact: a broken requirement can only be
        mended by moving the required package into the range or the requiring package to another release."""
        best = None; seen = set(); todo = [first]
        while todo:          # breadth first: fewest upgrades first
            nxt = []
            for s in todo:
                key = frozenset(s.items())
                if key in seen: continue
                seen.add(key)
                if self.group_cost(groups, s) > left: continue
                b = self.broken(d, {**has, **s})
                if b is None: return s
                k, q, rng = b; run = self.dep[d]["packages"]
                if q in run and q not in s and q not in has: nxt += [{**s, q: v} for v in self.newer(d, q) if in_range(q[0], v, rng)]
                if k not in s and k not in has: nxt += [{**s, k: v} for v in self.newer(d, k)]
            todo = nxt
        return best
    def plan_state(self, ups):
        has, groups = {}, set()
        for u in ups:
            k = (u["ecosystem"], u["package"]); has.setdefault(u["deployment_id"], {})[k] = u["version"]; groups.add((k, u["version"]))
        return has, groups
    def check_plan(self, day, slots, ups):
        seen = set()
        for u in ups:
            if set(u) != {"deployment_id", "ecosystem", "package", "version"}: return f"fields {u}"
            d, k = u["deployment_id"], (u["ecosystem"], u["package"])
            if d not in self.dep or not self.open_on(d, day): return f"window or freeze {u}"
            if k not in self.dep[d]["packages"] or u["version"] not in self.newer(d, k): return f"not a newer allowed release {u}"
            if (d, k) in seen: return f"twice {u}"
            seen.add((d, k))
        c = self.cost(ups)
        if c > slots: return f"{c} slots of {slots}"
        has, groups = self.plan_state(ups)
        for d, moved in has.items():
            b = self.broken(d, moved)
            if b: return f"requirement broken on {d}: {b} by {moved}"
        if c < slots:
            for e in super().rows():
                d, k = e["deployment_id"], (e["ecosystem"], e["package"])
                if k in has.get(d, {}) or not self.open_on(d, day): continue
                for v in self.closers(e):
                    s = self.repair(d, has.get(d, {}), groups, slots - c, {k: v})
                    if s: return f"rule 4: {c} of {slots} slots, {d} could close {e['advisory_id']} with {s}"
        return None
    def starting(self, day, slots):
        """The part of the starting policy that leaves no choice: single upgrades until a walk adds none."""
        rows = super().rows(); order = sorted(rows, key=lambda e: (-self.weight(e, day), e["deployment_id"], e["advisory_id"])); ups = []
        while True:
            added = False
            for e in order:
                d, k = e["deployment_id"], (e["ecosystem"], e["package"])
                has, groups = self.plan_state(ups); left = slots - self.cost(ups)
                if not self.open_on(d, day) or k in has.get(d, {}): continue
                for v in self.closers(e):
                    if self.group_cost(groups, {k: v}) <= left and self.broken(d, {**has.get(d, {}), k: v}) is None:
                        ups.append({"deployment_id": d, "ecosystem": k[0], "package": k[1], "version": v}); added = True; break
            if not added: return ups

    # ---- requests
    def handle(self, method, path, query, token, key, body):
        before = self.day
        out = super().handle(method, path, query, token, key, body)
        if method == "POST" and out[0] < 300: self.keep()
        return out
    def _handle(self, method, path, query, token, key, body):
        if method == "GET" and "as_of" in query and path.startswith("/advisories"): query = {k: v for k, v in query.items() if k != "as_of"}
        if method == "GET" and "as_of" in query:
            rest = {k: v for k, v in query.items() if k != "as_of"}; text = query["as_of"]
            if re.fullmatch(r"[0-9]+", text) and self.floor <= int(text) <= self.day:
                return Model3._handle(self.at(int(text)), method, path, rest, token, key, body)
            super()._handle(method, path, rest, token, key, body)      # earlier refusals first
            if path.startswith("/advisories"): return super()._handle(method, path, rest, token, key, body)
            raise bad()
        return super()._handle(method, path, query, token, key, body)
    def v_releases(self, b):
        shape(b, ("package", "version", "day"), ("ecosystem", "requires")); name(b["package"], PKG); e = eco_of(b); vers(e, b["version"])
        if "requires" in b:
            q = b["requires"]
            if not isinstance(q, list) or len(q) > 10: raise bad()
            for x in q:
                shape(x, ("package", "range")); name(x["package"], PKG); r = x["range"]; shape(r, ("introduced", "fixed"))
                for t in r.values():
                    if t is not None: vers(e, t)
                if None not in r.values() and O.cmp(e, r["introduced"], r["fixed"]) >= 0: raise bad()
            names = [x["package"] for x in q]
            if len(set(names)) != len(names) or b["package"] in names: raise bad()
    def d_releases(self, b):
        st, a = super().d_releases({k: v for k, v in b.items() if k != "requires"})
        q = b.get("requires", []); self.req[self.pk(b), b["version"]] = q
        return st, {"release": {**a["release"], "requires": q}}
