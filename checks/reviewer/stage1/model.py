"""Independent reference model of Exposure stage 1, written from the spec only.
Used as the oracle of a differential fuzzer. handle() -> (status, body-or-code)."""
import json, re

VER = re.compile(r"(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})")
PKG = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
ID = re.compile(r"[A-Za-z0-9_.:-]{1,64}")


class Err(Exception):
    def __init__(self, status, code):
        self.status, self.code = status, code


def bad():
    return Err(422, "validation_failed")


def ver(t):
    m = VER.fullmatch(t) if isinstance(t, str) else None
    if not m:
        raise bad()
    return tuple(map(int, m.groups()))


def integer(v, lo, hi=None):
    if type(v) is not int or v < lo or (hi is not None and v > hi):
        raise bad()
    return v


def shape(b, required, optional=()):
    if not isinstance(b, dict) or not set(required) <= set(b) or set(b) - set(required) - set(optional):
        raise bad()


def name(v, pattern):
    if not isinstance(v, str) or not pattern.fullmatch(v):
        raise bad()
    return v


def windows(v):
    if not isinstance(v, list) or not v:
        raise bad()
    for w in v:
        integer(w, 0, 6)
    if len(set(v)) != len(v):
        raise bad()


def inside(v, ranges):
    at = ver(v)
    return any((r["introduced"] is None or at >= ver(r["introduced"])) and
               (r["fixed"] is None or at < ver(r["fixed"])) for r in ranges)


def fix_days(sev):
    return 7 if sev >= 90 else 30 if sev >= 70 else 90 if sev >= 40 else 180


class Model:
    def __init__(self, reset):
        self.team = {t["team_id"]: t["token"] for t in reset["teams"]}
        self.tok = {t["token"]: ("team", t["team_id"]) for t in reset["teams"]}
        for r in ("feed", "scanner", "ops"):
            self.tok[reset[r + "_token"]] = (r, None)
        self.held = set(self.tok)
        self.dep = {d["deployment_id"]: {**d, "packages": {}, "last": None} for d in reset["deployments"]}
        self.rel, self.adv, self.exp, self.plans, self.keys = {}, {}, {}, {}, {}
        self.day = 0

    # ---- helpers
    def record(self, d):
        r = self.dep[d]
        return {"deployment": {"deployment_id": d, "team_id": r["team_id"], "criticality": r["criticality"],
                               "windows": r["windows"],
                               "packages": [{"package": p, "version": v} for p, v in sorted(r["packages"].items())],
                               "last_scan_day": r["last"]}}

    def settle(self, d, day):
        """Open and close deployment d's exposures (rule 2)."""
        pk = self.dep[d]["packages"]
        for a, adv in self.adv.items():
            holds = adv["package"] in pk and inside(pk[adv["package"]], adv["ranges"])
            if holds and (d, a) not in self.exp:
                self.exp[d, a] = day
            elif not holds:
                self.exp.pop((d, a), None)

    def rows(self, team=None):
        out = []
        for (d, a), opened in sorted(self.exp.items()):
            r, adv = self.dep[d], self.adv[a]
            if team and r["team_id"] != team:
                continue
            fb = opened + fix_days(adv["severity"])
            out.append({"deployment_id": d, "advisory_id": a, "package": adv["package"],
                        "version": r["packages"][adv["package"]], "opened_day": opened, "fix_by": fb,
                        "exploited": adv["exploited_day"] is not None, "overdue": self.day > fb})
        return out

    def weight(self, e, day):
        adv = self.adv[e["advisory_id"]]
        x = adv["exploited_day"]
        return self.dep[e["deployment_id"]]["criticality"] * adv["severity"] * \
            (10 if x is not None and x <= day else 1) * (5 if day > e["fix_by"] else 1)

    def starting(self, day, slots):
        """§14 to the letter."""
        cand = []
        for e in self.rows():
            r = self.dep[e["deployment_id"]]
            if day % 7 not in r["windows"]:
                continue
            rs = self.adv[e["advisory_id"]]["ranges"]
            t = [v for v in sorted(self.rel.get(e["package"], ()), key=ver)
                 if ver(v) > ver(e["version"]) and not inside(v, rs)]
            if t:
                cand.append((-self.weight(e, day), e["deployment_id"], e["advisory_id"], e["package"], t[0]))
        ups, seen = [], set()
        for _, d, _, p, v in sorted(cand):
            if len(ups) >= slots:
                break
            if (d, p) not in seen:
                seen.add((d, p))
                ups.append({"deployment_id": d, "package": p, "version": v})
        return ups

    def check_plan(self, day, slots, ups):
        """Rules 3 and 4 against the state before the plan. Returns a problem or None."""
        if len(ups) > slots:
            return "too many"
        seen = set()
        for u in ups:
            if set(u) != {"deployment_id", "package", "version"}:
                return f"fields {u}"
            r = self.dep.get(u["deployment_id"])
            if not r or day % 7 not in r["windows"]:
                return f"window {u}"
            if u["package"] not in r["packages"]:
                return f"not run {u}"
            if u["version"] not in self.rel.get(u["package"], ()) or \
                    ver(u["version"]) <= ver(r["packages"][u["package"]]):
                return f"version {u}"
            if (u["deployment_id"], u["package"]) in seen:
                return f"twice {u}"
            seen.add((u["deployment_id"], u["package"]))
        if len(ups) < slots:
            for e in self.rows():
                if day % 7 in self.dep[e["deployment_id"]]["windows"] and (e["deployment_id"], e["package"]) not in seen:
                    for v in self.rel.get(e["package"], ()):
                        if ver(v) > ver(e["version"]) and not inside(v, self.adv[e["advisory_id"]]["ranges"]):
                            return f"rule 4: {len(ups)}/{slots}, {e} closable by {v}"
        return None

    # ---- requests
    def handle(self, method, path, query, token, key, body):
        """body: parsed JSON, or the string "<raw>" sentinel for malformed."""
        try:
            return self._handle(method, path, query, token, key, body)
        except Err as e:
            return e.status, e.code

    def _handle(self, method, path, query, token, key, body):
        who = self.tok.get(token)
        if not who:
            raise Err(401, "unauthenticated")
        role, team = who
        seg = path.strip("/").split("/")
        need = lambda *r: (_ for _ in ()).throw(Err(403, "forbidden")) if role not in r else None
        if method == "GET":
            if seg[0] == "deployments":
                need("ops", "team")
                d = self.dep.get(seg[1])
                if not d or (team and d["team_id"] != team):
                    raise Err(404, "not_found")
                return 200, self.record(seg[1])
            if seg[0] == "advisories":
                need("ops")
                if seg[1] not in self.adv:
                    raise Err(404, "not_found")
                return 200, {"advisory": self.adv[seg[1]]}
            if seg[0] == "summary":
                need("ops")
                rows = self.rows()
                return 200, {"day": self.day, "open_exposures": len(rows), "overdue": sum(r["overdue"] for r in rows),
                             "exploited_open": sum(r["exploited"] for r in rows),
                             "risk": sum(self.weight(r, self.day) for r in rows)}
            need("ops", "team")
            only = query.get("deployment_id")
            if only is not None and (only not in self.dep or (team and self.dep[only]["team_id"] != team)):
                raise Err(404, "not_found")
            lim = query.get("limit", "100")
            if not re.fullmatch(r"[1-9][0-9]{0,2}", lim) or int(lim) > 500:
                raise bad()
            after = query.get("after")
            if after is not None:
                after = tuple(after.split("/"))
                if len(after) != 2 or not all(ID.fullmatch(x) for x in after):
                    raise bad()
            rows = [r for r in self.rows(team) if (only is None or r["deployment_id"] == only) and
                    (after is None or (r["deployment_id"], r["advisory_id"]) > after)]
            return 200, {"exposures": rows[:int(lim)], "has_more": len(rows) > int(lim)}
        # POST
        kind = seg[0] if len(seg) == 1 else seg[2]
        need({"releases": "feed", "advisories": "feed", "exploited": "feed", "scans": "scanner"}.get(kind, "ops"))
        if kind == "exploited" and seg[1] not in self.adv:
            raise Err(404, "not_found")
        if kind in ("scans", "changes") and seg[1] not in self.dep:
            raise Err(404, "not_found")
        if key is None or not 1 <= len(key) <= 200 or not isinstance(body, dict):
            raise bad()
        getattr(self, "v_" + kind)(body)
        integer(body.get("day"), 0)
        k = (role, team, key)
        canon = (path, json.dumps(body, sort_keys=True))
        if k in self.keys:
            was, answer = self.keys[k]
            if was != canon:
                raise Err(409, "idempotency_key_reuse")
            return answer
        try:
            if body["day"] < self.day:
                raise Err(409, "stale_time")
            answer = getattr(self, "d_" + kind)(body, *seg[1:2])
            self.day = max(self.day, body["day"])
        except Err as e:
            answer = (e.status, e.code)
        self.keys[k] = (canon, tuple(json.loads(json.dumps(answer))))
        return answer

    def v_releases(self, b):
        shape(b, ("package", "version", "day")); name(b["package"], PKG); ver(b["version"])

    def d_releases(self, b):
        if b["version"] in self.rel.get(b["package"], ()):
            raise Err(409, "already_released")
        self.rel.setdefault(b["package"], []).append(b["version"])
        return 201, {"release": dict(b)}

    def v_advisories(self, b):
        shape(b, ("advisory_id", "package", "ranges", "severity", "likelihood", "day"))
        name(b["advisory_id"], ID); name(b["package"], PKG)
        if not isinstance(b["ranges"], list) or not 1 <= len(b["ranges"]) <= 10:
            raise bad()
        for r in b["ranges"]:
            shape(r, ("introduced", "fixed"))
            i, f = (None if r[x] is None else ver(r[x]) for x in ("introduced", "fixed"))
            if i and f and i >= f:
                raise bad()
        integer(b["severity"], 0, 100); integer(b["likelihood"], 0, 1000)

    def d_advisories(self, b):
        if b["advisory_id"] in self.adv:
            raise Err(409, "already_exists")
        a = {k: v for k, v in b.items() if k != "day"}
        self.adv[b["advisory_id"]] = {**a, "published_day": b["day"], "exploited_day": None}
        for d in self.dep:
            self.settle(d, b["day"])
        return 201, {"advisory": dict(self.adv[b["advisory_id"]])}

    def v_exploited(self, b):
        shape(b, ("day",))

    def d_exploited(self, b, a):
        if self.adv[a]["exploited_day"] is not None:
            raise Err(409, "already_exploited")
        self.adv[a]["exploited_day"] = b["day"]
        return 200, {"advisory": dict(self.adv[a])}

    def v_scans(self, b):
        shape(b, ("day", "packages"))
        if not isinstance(b["packages"], list):
            raise bad()
        for p in b["packages"]:
            shape(p, ("package", "version")); name(p["package"], PKG); ver(p["version"])
        if len({p["package"] for p in b["packages"]}) != len(b["packages"]):
            raise bad()

    def d_scans(self, b, d):
        for p in b["packages"]:
            if p["version"] not in self.rel.get(p["package"], ()):
                raise Err(409, "unknown_release")
        self.dep[d]["packages"] = {p["package"]: p["version"] for p in b["packages"]}
        self.dep[d]["last"] = b["day"]
        self.settle(d, b["day"])
        return 200, self.record(d)

    def v_changes(self, b):
        shape(b, ("day",), ("criticality", "windows"))
        if len(b) < 2:
            raise bad()
        if "criticality" in b:
            integer(b["criticality"], 1, 5)
        if "windows" in b:
            windows(b["windows"])

    def d_changes(self, b, d):
        self.dep[d].update({k: v for k, v in b.items() if k != "day"})
        return 200, self.record(d)

    def v_tokens(self, b):
        if "role" in b:
            shape(b, ("role", "token", "day"))
            if b["role"] not in ("feed", "scanner"):
                raise bad()
        else:
            shape(b, ("team_id", "token", "day")); name(b["team_id"], ID)
        if not isinstance(b["token"], str) or not b["token"]:
            raise bad()

    def d_tokens(self, b):
        if "team_id" in b and b["team_id"] not in self.team:
            raise Err(404, "not_found")
        if b["token"] in self.held:
            raise Err(409, "token_taken")
        who = (b["role"], None) if "role" in b else ("team", b["team_id"])
        self.tok = {t: w for t, w in self.tok.items() if w != who}
        self.tok[b["token"]] = who
        self.held.add(b["token"])
        return 200, {"token": {k: v for k, v in b.items() if k != "token"}}

    def v_plans(self, b):
        shape(b, ("day", "slots")); integer(b["slots"], 0, 1000)

    def d_plans(self, b):
        """The upgrades are the service's choice: the caller fills them in with adopt()."""
        if b["day"] in self.plans:
            raise Err(409, "already_planned")
        self.plans[b["day"]] = None
        return 201, {"plan": {"day": b["day"], "slots": b["slots"], "upgrades": "?"}}

    def adopt(self, caller, key, upgrades):
        canon, (status, ans) = self.keys[caller[0], caller[1], key]
        ans["plan"]["upgrades"] = upgrades
        self.plans[ans["plan"]["day"]] = upgrades
