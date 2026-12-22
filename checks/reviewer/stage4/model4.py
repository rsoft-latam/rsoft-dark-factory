"""Reference model of stage 4: keeps only the list of accepted requests, in the order they were accepted, and works
every answer out again from it: the fleet on day D as known from a prefix of the list."""
import copy, json, re, sys
from pathlib import Path
for d in ("stage3", "stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
from model import Model, Err, bad, shape, name, integer, ID, fix_days
from model2 import Model2, eco_of
from model3 import Model3
import order as O

ROLE = {"releases": ("feed",), "advisories": ("feed",), "exploited": ("feed",), "amendments": ("feed",), "withdrawal": ("feed",), "yanks": ("feed",), "scans": ("scanner",),
        "changes": ("ops",), "tokens": ("ops",), "plans": ("ops",), "freezes": ("team", "ops"), "acceptances": ("team", "ops")}

class Model4(Model3):
    def __init__(self, reset):
        super().__init__(reset); self.start4(0)
    def keep(self): pass
    def start4(self, floor):
        self.base = {d: (x["criticality"], x["windows"]) for d, x in self.dep.items()}; self.log = []; self.low = floor; self.present()
    @classmethod
    def taken_over(cls, old, reset, log):
        """old: the model of the older stage; log: its accepted requests as (kind, id, body), replayed as moments."""
        m = cls(reset); src = old if isinstance(old, Model3) else Model3.taken_over(old)
        for k in ("tok", "held", "team", "rel", "req", "freezes", "plans", "keys", "day"): setattr(m, k, getattr(src, k))
        m.floor = src.floor; m.low = src.day; m.log = [(k, i, {**b, **({"ecosystem": eco_of(b)} if k == "advisories" else {})}) for k, i, b in log]; m.present(); return m

    # ---- the account: what was so on day `day`, from the first `cut` accepted requests
    def view(self, day, cut=None):
        log = self.log if cut is None else self.log[:cut]
        m = copy.copy(self); m.day = day; m.dep = {}; m.adv = {}; m.exp = {}; m.acc = {}
        scans = {d: [] for d in self.base}; changes = {d: [] for d in self.base}; hist = {}; flag = {}
        for seq, (kind, i, b) in enumerate(log):
            at = (b["day"], seq)
            if kind == "exploited": flag[i] = b.get("since", b["day"])            # known whenever it was told
            if b["day"] > day: continue
            if kind == "scans": scans[i].append((at, {self.pk(p): p["version"] for p in b["packages"]}))
            elif kind == "changes": changes[i].append((at, b))
            elif kind == "advisories": hist[b["advisory_id"]] = [(at, {**{k: v for k, v in b.items() if k != "day"}, "published_day": b["day"]})]
            elif kind == "amendments": hist[i].append((at, {**hist[i][-1][1], **{k: v for k, v in b.items() if k != "day"}, "amended_day": b["day"]}))
            elif kind == "withdrawal": hist[i].append((at, {**hist[i][-1][1], "withdrawn_day": b["day"]}))
            elif kind == "acceptances" and b["until"] >= day: k = (b["deployment_id"], b["advisory_id"]); m.acc[k] = max(b["until"], m.acc.get(k, 0))
        for a, h in hist.items():
            x = h[-1][1]; f = flag.get(a)
            m.adv[a] = {"advisory_id": a, "ecosystem": x["ecosystem"], "package": x["package"], "ranges": x["ranges"], "severity": x["severity"], "likelihood": x["likelihood"], "published_day": x["published_day"],
                        "exploited_day": f if f is not None and f <= day else None, "amended_day": x.get("amended_day"), "withdrawn_day": x.get("withdrawn_day")}
        for d, (crit, win) in self.base.items():
            for _, b in changes[d]: crit, win = b.get("criticality", crit), b.get("windows", win)
            ss = sorted(scans[d], key=lambda s: s[0]); run = ss[-1][1] if ss else {}
            m.dep[d] = {"team_id": self.dep[d]["team_id"], "deployment_id": d, "criticality": crit, "windows": win, "packages": run, "last": ss[-1][0][0] if ss else None}
            for a, h in hist.items():
                k = (h[0][1]["ecosystem"], h[0][1]["package"])
                if k not in run: continue
                # walk over all moments of either kind; the exposure runs from where rule 2 last began to hold
                opened = None
                for at in sorted([s[0] for s in ss] + [x[0] for x in h]):
                    s = next((s[1] for s in reversed(ss) if s[0] <= at), {}); x = next((x[1] for x in reversed(h) if x[0] <= at), None)
                    holds = x is not None and x.get("withdrawn_day") is None and k in s and O.inside(k[0], s[k], x["ranges"])
                    opened = None if not holds else at[0] if opened is None else opened
                if opened is not None: m.exp[d, a] = opened
        return m
    def present(self):
        v = self.view(self.day); self.dep, self.adv, self.exp, self.acc = v.dep, v.adv, v.exp, v.acc
    def cut(self, known):
        return next((i for i, (_, _, b) in enumerate(self.log) if b["day"] > known), None)
    @property
    def ends(self): return {b["day"]: 1 for _, _, b in self.log} or {0: 1}
    @ends.setter
    def ends(self, _): pass

    def rows(self, team=None, eco=None):
        got = super().rows(team, eco)
        for r in got:
            r["accepted_until"] = self.acc.get((r["deployment_id"], r["advisory_id"]))
            if r["accepted_until"] is not None: r["overdue"] = False
        return got
    def weight(self, e, day):
        return 0 if (e["deployment_id"], e["advisory_id"]) in self.acc else super().weight(e, day)
    # plans: an accepted exposure is owed nothing. Asked for day `day`, so the account of that day counts.
    def on(self, day):
        v = self.view(max(day, self.day)); v.exp = {k: o for k, o in v.exp.items() if k not in v.acc}; return v
    def check_plan(self, day, slots, ups): return Model3.check_plan(self.on(day), day, slots, ups)
    def starting(self, day, slots): return Model3.starting(self.on(day), day, slots)

    # ---- requests
    def handle(self, method, path, query, token, key, body):
        try: return self._handle(method, path, query, token, key, body)
        except Err as e: return e.status, e.code
    def _handle(self, method, path, query, token, key, body):
        seg = path.strip("/").split("/")
        if method == "GET":
            if seg[0] == "advisories": return Model._handle(self, method, path, {}, token, key, body)
            if seg[0] == "deployments": query = {k: v for k, v in query.items() if k != "known"}
            rest = {k: v for k, v in query.items() if k not in ("as_of", "known")}; now = Model2._handle(self, method, path, rest, token, key, body)     # earlier refusals first
            if "as_of" not in query and "known" not in query: return now
            def day(text, lo, hi):
                if text is None or not re.fullmatch(r"[0-9]+", text) or not lo <= int(text) <= hi: raise bad()
                return int(text)
            d = day(query.get("as_of"), self.floor, self.day); cut = None
            if "known" in query: cut = self.cut(day(query["known"], max(d, self.low), self.day))
            return Model2._handle(self.view(d, cut), method, path, rest, token, key, body)
        who = self.tok.get(token)
        if not who: raise Err(401, "unauthenticated")
        kind = seg[0] if len(seg) == 1 else seg[2]
        if who[0] not in ROLE[kind]: raise Err(403, "forbidden")
        self.caller = who; target = seg[1] if len(seg) > 1 else None
        if seg[0] == "advisories" and target is not None and target not in self.adv: raise Err(404, "not_found")
        if seg[0] == "deployments" and target not in self.dep: raise Err(404, "not_found")
        if key is None or not 1 <= len(key) <= 200 or not isinstance(body, dict): raise bad()
        getattr(self, "v_" + kind)(body); integer(body.get("day"), 0)
        k, canon = (*who, key), (path, json.dumps(body, sort_keys=True))
        if k in self.keys:
            if self.keys[k][0] != canon: raise Err(409, "idempotency_key_reuse")
            return self.keys[k][1]
        try:
            if body["day"] < (max(self.day - 14, self.low) if kind == "scans" else self.day): raise Err(409, "stale_time")
            answer = getattr(self, "d_" + kind)(body, *([target] if target is not None else []))
        except Err as e: answer = (e.status, e.code)
        if answer[0] < 300:
            if kind not in ("advisories", "exploited", "amendments", "withdrawal", "scans", "changes"): self.add(kind, target, body)
        self.keys[k] = (canon, tuple(json.loads(json.dumps(answer)))); return answer
    def add(self, kind, target, body):
        self.log.append((kind, target, json.loads(json.dumps(body)))); self.day = max(self.day, body["day"]); self.present()

    def d_advisories(self, b):
        if b["advisory_id"] in self.adv: raise Err(409, "already_exists")
        self.add("advisories", None, {**b, "ecosystem": eco_of(b)}); return 201, {"advisory": dict(self.adv[b["advisory_id"]])}
    def alive(self, a):
        if self.adv[a]["withdrawn_day"] is not None: raise Err(409, "withdrawn")
    def v_exploited(self, b):
        shape(b, ("day",), ("since",)); integer(b["day"], 0)
        if "since" in b: integer(b["since"], 0, b["day"])
    def d_exploited(self, b, a):
        self.alive(a)
        if self.adv[a]["exploited_day"] is not None: raise Err(409, "already_exploited")
        if b.get("since", b["day"]) < self.adv[a]["published_day"]: raise Err(409, "before_publication")
        self.add("exploited", a, b); return 200, {"advisory": dict(self.adv[a])}
    def v_amendments(self, b):
        shape(b, ("day",), ("ranges", "severity"))
        if len(b) < 2: raise bad()
        e = self.adv_eco; full = {"advisory_id": "x", "package": "x", "ecosystem": e, "likelihood": 0, "day": b["day"], "ranges": b.get("ranges", [{"introduced": None, "fixed": None}]), "severity": b.get("severity", 1)}
        self.v_advisories(full)
    def d_amendments(self, b, a): self.alive(a); self.add("amendments", a, b); return 200, {"advisory": dict(self.adv[a])}
    def v_withdrawal(self, b): shape(b, ("day",))
    def d_withdrawal(self, b, a): self.alive(a); self.add("withdrawal", a, b); return 200, {"advisory": dict(self.adv[a])}
    def d_scans(self, b, d):
        for p in b["packages"]:
            if not self.find(self.pk(p), p["version"]): raise Err(409, "unknown_release")
        self.add("scans", d, b); return 200, self.record(d)
    def d_changes(self, b, d): self.add("changes", d, b); return 200, self.record(d)
    def v_acceptances(self, b):
        shape(b, ("deployment_id", "advisory_id", "until", "day")); name(b["deployment_id"], ID); name(b["advisory_id"], ID); integer(b["day"], 0); integer(b["until"], b["day"])
    def d_acceptances(self, b):
        d = self.dep.get(b["deployment_id"])
        if not d or (self.caller[1] and d["team_id"] != self.caller[1]): raise Err(404, "not_found")
        if (b["deployment_id"], b["advisory_id"]) not in self.exp: raise Err(409, "not_exposed")
        return 201, {"acceptance": {"deployment_id": b["deployment_id"], "advisory_id": b["advisory_id"], "from": b["day"], "until": b["until"]}}
_h = Model4._handle
def _with_eco(self, method, path, *rest):
    seg = path.strip("/").split("/")
    if seg[-1] == "amendments" and seg[1] in self.adv: self.adv_eco = self.adv[seg[1]]["ecosystem"]
    return _h(self, method, path, *rest)
Model4._handle = _with_eco
