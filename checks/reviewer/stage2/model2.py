"""Reference model of stage 2, from the spec, on top of my stage-1 model. A package is (ecosystem, name)."""
import functools, json, re, sys
from pathlib import Path
sys.path.insert(1, str(Path(__file__).resolve().parents[1] / "stage1"))
import model as M1
from model import Err, bad, integer, shape, name, windows, PKG, ID, fix_days
import order as O

def eco_of(b):
    e = b.get("ecosystem", "plain")
    if not isinstance(e, str) or e not in O.ECOS: raise bad()
    return e
def vers(e, t):
    if not O.valid(e, t): raise bad()

class Model2(M1.Model):
    """rel: package -> [[text, yanked]]"""
    def __init__(self, reset):
        super().__init__(reset); self.freezes = []

    @classmethod
    def taken_over(cls, old):
        """What a stage-2 service must know after importing the stage-1 service's export."""
        m = cls.__new__(cls); m.__dict__.update(old.__dict__); m.freezes = []
        m.rel = {("plain", p): [[v, False] for v in vs] for p, vs in old.rel.items()}
        m.adv = {a: {"advisory_id": a, "ecosystem": "plain", **{k: v for k, v in x.items() if k != "advisory_id"}} for a, x in old.adv.items()}
        m.dep = {d: {**x, "packages": {("plain", p): v for p, v in x["packages"].items()}} for d, x in old.dep.items()}
        return m

    def find(self, pk, text):
        return next((r for r in self.rel.get(pk, ()) if O.cmp(pk[0], r[0], text) == 0), None)
    @staticmethod
    def pk(b): return eco_of(b), b["package"]

    def record(self, d):
        r = super().record({}) if False else self.dep[d]
        return {"deployment": {"deployment_id": d, "team_id": r["team_id"], "criticality": r["criticality"], "windows": r["windows"],
                "packages": [{"ecosystem": e, "package": p, "version": v} for (e, p), v in sorted(r["packages"].items())], "last_scan_day": r["last"]}}
    def settle(self, d, day):
        pk = self.dep[d]["packages"]
        for a, adv in self.adv.items():
            k = (adv["ecosystem"], adv["package"])
            if k in pk and O.inside(k[0], pk[k], adv["ranges"]): self.exp.setdefault((d, a), day)
            else: self.exp.pop((d, a), None)
    def rows(self, team=None, eco=None):
        out = []
        for (d, a), opened in sorted(self.exp.items()):
            r, adv = self.dep[d], self.adv[a]
            if (team and r["team_id"] != team) or (eco and adv["ecosystem"] != eco): continue
            fb = opened + fix_days(adv["severity"])
            out.append({"deployment_id": d, "advisory_id": a, "ecosystem": adv["ecosystem"], "package": adv["package"], "version": r["packages"][adv["ecosystem"], adv["package"]],
                        "opened_day": opened, "fix_by": fb, "exploited": adv["exploited_day"] is not None, "overdue": self.day > fb})
        return out

    # ---- plans
    def open_on(self, d, day):
        return day % 7 in self.dep[d]["windows"] and not any(f["deployment_id"] == d and f["from"] <= day <= f["until"] for f in self.freezes)
    def closers(self, e):
        k = (e["ecosystem"], e["package"]); rs = self.adv[e["advisory_id"]]["ranges"]
        return sorted((v for v, gone in self.rel.get(k, ()) if not gone and O.cmp(k[0], v, e["version"]) > 0 and not O.inside(k[0], v, rs)),
                      key=functools.cmp_to_key(lambda a, b: O.cmp(k[0], a, b)))
    @staticmethod
    def cost(ups):
        groups = []
        for u in ups:
            if u["ecosystem"] == "plain" or not any(g["ecosystem"] == u["ecosystem"] and g["package"] == u["package"] and O.cmp(u["ecosystem"], g["version"], u["version"]) == 0 for g in groups):
                groups.append(u)
        return len(groups)
    def starting(self, day, slots):
        cand = sorted(((-self.weight(e, day), e["deployment_id"], e["advisory_id"]), i) for i, e in enumerate(self.rows()))
        rows, ups, seen, used, groups = self.rows(), [], set(), 0, set()
        for _, i in cand:
            e = rows[i]; pair = (e["deployment_id"], e["ecosystem"], e["package"])
            if pair in seen or not self.open_on(e["deployment_id"], day): continue
            for v in self.closers(e):           # released texts: one text per version
                g = (e["ecosystem"], e["package"], v); joins = e["ecosystem"] != "plain" and g in groups
                if joins or used < slots:
                    used += not joins; groups.add(g); seen.add(pair)
                    ups.append({"deployment_id": pair[0], "ecosystem": pair[1], "package": pair[2], "version": v}); break
        return ups
    def check_plan(self, day, slots, ups):
        seen = set()
        for u in ups:
            if set(u) != {"deployment_id", "ecosystem", "package", "version"}: return f"fields {u}"
            d = u["deployment_id"]; k = (u["ecosystem"], u["package"])
            if d not in self.dep or not self.open_on(d, day): return f"window or freeze {u}"
            if k not in self.dep[d]["packages"]: return f"not run {u}"
            r = next((r for r in self.rel.get(k, ()) if r[0] == u["version"]), None)
            if not r: return f"not as released {u}"
            if r[1]: return f"yanked {u}"
            if O.cmp(k[0], u["version"], self.dep[d]["packages"][k]) <= 0: return f"not newer {u}"
            if (d, k) in seen: return f"twice {u}"
            seen.add((d, k))
        c = self.cost(ups)
        if c > slots: return f"{c} slots of {slots}"
        if c < slots:
            for e in self.rows():
                if (e["deployment_id"], (e["ecosystem"], e["package"])) not in seen and self.open_on(e["deployment_id"], day) and self.closers(e):
                    return f"rule 4: {c} of {slots}, {e} closable"
        return None

    # ---- requests
    def _handle(self, method, path, query, token, key, body):
        kind = path.strip("/")
        if method == "GET" and kind == "exposures":
            who = self.tok.get(token)
            if who and who[0] in ("ops", "team"):
                eco = query.get("ecosystem"); rest = {k: v for k, v in query.items() if k != "ecosystem"}
                only = rest.get("deployment_id")
                if only is not None and (only not in self.dep or (who[1] and self.dep[only]["team_id"] != who[1])): raise Err(404, "not_found")
                if eco is not None:
                    if eco not in O.ECOS: raise bad()
                    keep, self.rows = self.rows, functools.partial(self.rows, eco=eco)
                    try: return super()._handle(method, path, rest, token, key, body)
                    finally: del self.__dict__["rows"]
        if method == "POST" and kind in ("yanks", "freezes"):
            who = self.tok.get(token)
            if not who: raise Err(401, "unauthenticated")
            if who[0] not in {"yanks": ("feed",), "freezes": ("team", "ops")}[kind]: raise Err(403, "forbidden")
            # the same steps as every other request that changes state
            role = who[0]; self.caller = who
            if key is None or not 1 <= len(key) <= 200 or not isinstance(body, dict): raise bad()
            getattr(self, "v_" + kind)(body)
            k, canon = (*who, key), (path, json.dumps(body, sort_keys=True))
            if k in self.keys:
                if self.keys[k][0] != canon: raise Err(409, "idempotency_key_reuse")
                return self.keys[k][1]
            try:
                if body["day"] < self.day: raise Err(409, "stale_time")
                answer = getattr(self, "d_" + kind)(body); self.day = max(self.day, body["day"])
            except Err as e: answer = (e.status, e.code)
            self.keys[k] = (canon, tuple(json.loads(json.dumps(answer)))); return answer
        return super()._handle(method, path, query, token, key, body)

    def v_releases(self, b):
        shape(b, ("package", "version", "day"), ("ecosystem",)); name(b["package"], PKG); vers(eco_of(b), b["version"])
    def d_releases(self, b):
        if self.find(self.pk(b), b["version"]): raise Err(409, "already_released")
        self.rel.setdefault(self.pk(b), []).append([b["version"], False]); return 201, {"release": {**b, "ecosystem": eco_of(b)}}
    def v_advisories(self, b):
        shape(b, ("advisory_id", "package", "ranges", "severity", "likelihood", "day"), ("ecosystem",))
        e = eco_of(b); name(b["advisory_id"], ID); name(b["package"], PKG)
        if not isinstance(b["ranges"], list) or not 1 <= len(b["ranges"]) <= 10: raise bad()
        for r in b["ranges"]:
            shape(r, ("introduced", "fixed"))
            for x in r.values():
                if x is not None: vers(e, x)
            if None not in r.values() and O.cmp(e, r["introduced"], r["fixed"]) >= 0: raise bad()
        integer(b["severity"], 0, 100); integer(b["likelihood"], 0, 1000)
    def d_advisories(self, b): return super().d_advisories({**b, "ecosystem": eco_of(b)})
    def v_scans(self, b):
        shape(b, ("day", "packages"))
        if not isinstance(b["packages"], list): raise bad()
        for p in b["packages"]:
            shape(p, ("package", "version"), ("ecosystem",)); name(p["package"], PKG); vers(eco_of(p), p["version"])
        if len({self.pk(p) for p in b["packages"]}) != len(b["packages"]): raise bad()
    def d_scans(self, b, d):
        for p in b["packages"]:
            if not self.find(self.pk(p), p["version"]): raise Err(409, "unknown_release")
        self.dep[d]["packages"] = {self.pk(p): p["version"] for p in b["packages"]}
        self.dep[d]["last"] = b["day"]; self.settle(d, b["day"]); return 200, self.record(d)
    def v_yanks(self, b):
        shape(b, ("package", "version", "day"), ("ecosystem",)); name(b["package"], PKG); vers(eco_of(b), b["version"]); integer(b["day"], 0)
    def d_yanks(self, b):
        r = self.find(self.pk(b), b["version"])
        if not r: raise Err(409, "unknown_release")
        if r[1]: raise Err(409, "already_yanked")
        r[1] = True; return 200, {"yank": {"ecosystem": eco_of(b), "package": b["package"], "version": r[0], "day": b["day"]}}
    def v_freezes(self, b):
        shape(b, ("deployment_id", "from", "until", "day")); name(b["deployment_id"], ID)
        integer(b["day"], 0); integer(b["from"], b["day"]); integer(b["until"], b["from"])
    def d_freezes(self, b):
        d = self.dep.get(b["deployment_id"])
        if not d or (self.caller[1] and d["team_id"] != self.caller[1]): raise Err(404, "not_found")
        self.freezes.append(dict(b)); return 201, {"freeze": dict(b)}
