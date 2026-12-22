"""Differential fuzz: random requests (valid, invalid, retried, stale) to the service and the model.
Every answer compared whole; plans checked by rules 3/4 (equality with section 14 if STARTING).
Usage: fuzz.py <image> <port> <seed> <steps> [starting]"""
import json, random, sys
from urllib.parse import urlencode, quote
from svc import Svc, code
from model import Model

NASTY_IDS = [".", "..", "a.b", "a-b", "a", "A", "a:b", "__proto__", "constructor", "toString", "_", "9", "10", "x" * 64]
PKGS = ["constructor", "a", "a-b", "a0", "libz", "9", "z" * 64]
JUNK = [None, True, "1", 1.5, -1, [], {}, "", 10**6]

def reset_body(r):
    ids = r.sample(NASTY_IDS, 8)
    teams = ids[:3]
    return {"teams": [{"team_id": t, "token": f"tt{i}"} for i, t in enumerate(teams)],
            "deployments": [{"deployment_id": d, "team_id": r.choice(teams), "criticality": r.randint(1, 5),
                             "windows": r.sample(range(7), r.choice([1, 2, 7]))} for d in r.sample(NASTY_IDS, 8)],
            "feed_token": "f0", "scanner_token": "s0", "ops_token": "o0"}

def version(r):
    return ".".join(str(r.choice([0, 1, 2, 9, 10, 999999999])) for _ in range(3))

class Fuzz:
    def __init__(self, s, seed, starting):
        self.r, self.s, self.starting = random.Random(seed), s, starting
        body = reset_body(self.r)
        assert s.raw("POST", "/_test/reset", body=body)[0] == 204
        self.m = Model(json.loads(json.dumps(body)))
        self.tokens = ["tt0", "tt1", "tt2", "f0", "s0", "o0"]
        self.sent, self.n, self.seen = [], 0, {}

    def day(self):
        r = self.r.random()
        return self.m.day if r < .7 else self.m.day + self.r.choice([1, 1, 2, 7, 30, 100]) if r < .93 else max(0, self.m.day - 1)

    def ranges(self):
        out = []
        for _ in range(self.r.choice([1, 1, 2, 3, 10])):
            a, b = version(self.r), version(self.r)
            if tuple(map(int, a.split("."))) > tuple(map(int, b.split("."))): a, b = b, a
            out.append({"introduced": self.r.choice([a, a, None]), "fixed": self.r.choice([b, b, None])})
        return out

    def who(self, role):
        if self.r.random() < .04: return self.r.choice(self.tokens + ["nope"])
        return [t for t, w in self.m.tok.items() if w[0] == role][0]

    def make(self):
        r, m = self.r, self.m
        kind = r.choices(["rel", "adv", "expl", "scan", "chg", "tok", "plan", "get", "again"],
                         [14, 10, 4, 22, 5, 3, 8, 25, 9])[0]
        key = f"k{r.randrange(10**9)}" if r.random() < .97 else r.choice(["", "x" * 200, "x" * 201, None, "dup"])
        if kind == "again" and self.sent:
            return r.choice(self.sent)
        if kind in ("again", "get"):
            tok = r.choice(list(m.tok)) if r.random() < .5 else self.who("ops")
            w = r.random()
            if w < .25: return ("GET", "/deployments/" + r.choice(NASTY_IDS), {}, tok, None, None)
            if w < .4: return ("GET", "/advisories/" + r.choice(NASTY_IDS), {}, tok, None, None)
            if w < .55: return ("GET", "/summary", {}, tok, None, None)
            qy = {}
            if r.random() < .4: qy["deployment_id"] = r.choice(NASTY_IDS)
            if r.random() < .6: qy["limit"] = r.choice(["1", "2", "3", "500", "0", "501", "-1", "x", "", "1.5"] + ["2"] * 8)
            if r.random() < .5: qy["after"] = r.choice(["a", "a/b/c", "/", "a/", "/a", "é/a", ""] +
                                                      [f"{r.choice(NASTY_IDS)}/{r.choice(NASTY_IDS)}" for _ in range(14)])
            # an unknown deployment with another bad parameter: order not stated; keep one fault
            if "deployment_id" in qy and r.random() < .9:
                qy = {k: v for k, v in qy.items() if k == "deployment_id" or (k == "limit" and v in ("1", "2", "3", "500"))}
            elif "deployment_id" in qy: qy = {"deployment_id": qy["deployment_id"]}
            return ("GET", "/exposures", qy, tok, None, None)
        day, p = self.day(), r.choice(PKGS)
        if kind == "rel": x = ("/releases", "feed", {"package": p, "version": version(r), "day": day})
        elif kind == "adv": x = ("/advisories", "feed", {"advisory_id": r.choice(NASTY_IDS + [f"A{i}" for i in range(30)]), "package": p,
              "ranges": self.ranges(), "severity": r.choice([0, 39, 40, 69, 70, 89, 90, 100]), "likelihood": r.choice([0, 1000, 5]), "day": day})
        elif kind == "expl": x = (f"/advisories/{r.choice(list(m.adv) + ['zz'])}/exploited", "feed", {"day": day})
        elif kind == "scan":
            run = [{"package": q, "version": r.choice(m.rel[q]) if r.random() < .99 else version(r)} for q in r.sample(sorted(m.rel), r.randint(0, len(m.rel)))]
            x = (f"/deployments/{r.choice(list(m.dep) + ['zz'] if r.random() < .1 else list(m.dep))}/scans", "scanner", {"day": day, "packages": run})
        elif kind == "chg":
            b = {"day": day}
            if r.random() < .7: b["criticality"] = r.randint(1, 5)
            if r.random() < .6: b["windows"] = r.sample(range(7), r.randint(1, 7))
            x = (f"/deployments/{r.choice(list(m.dep))}/changes", "ops", b)
        elif kind == "tok":
            t = r.choice(self.tokens) if r.random() < .3 else f"n{r.randrange(10**9)}"
            b = {"token": t, "day": day}
            if r.random() < .5: b["role"] = r.choice(["feed", "scanner", "feed", "scanner", "ops", "team"])
            if "role" not in b or r.random() < .1: b["team_id"] = r.choice(list(m.team) + ["zz"])
            x = ("/tokens", "ops", b)
        else: x = ("/plans", "ops", {"day": day, "slots": r.choice([0, 1, 2, 3, 5, 1000])})
        path, role, body = x
        if r.random() < .12: body = self.spoil(body)
        return ("POST", path, {}, self.who(role), key, body)

    def spoil(self, body):
        r, b = self.r, json.loads(json.dumps(body))
        spot, inner = b, [x for v in b.values() if isinstance(v, list) for x in v if isinstance(x, dict)]
        if inner and r.random() < .5: spot = r.choice(inner)
        w = r.random()
        if w < .3: spot[r.choice(["extra", "Day", "package ", "__proto__"])] = 1
        elif w < .6: spot.pop(r.choice(list(spot)))
        elif w < .95:
            field = r.choice(list(spot))     # a token HTTP cannot carry unchanged is not a fair one
            spot[field] = r.choice([None, 3, "", [], True]) if field == "token" else r.choice(JUNK + ["01.0.0", "1.0", "1.0.0 ", "1.0.0\n", "1.0.1234567890", "UP", "-a", "a" * 65, "v1.0.0", "١.0.0"])
        else: return r.choice([None, [], "x", 3])
        return b

    def send(self, req):
        method, path, qy, tok, key, body = req
        full = path + ("?" + urlencode(qy) if qy else "")
        kw = {} if method == "GET" else {"data": json.dumps(body).encode()}
        return self.s.raw(method, full, token=tok, key=key, keep=True, **kw)

    def step(self):
        req = self.make()
        method, path, qy, tok, key, body = req
        got = self.send(req)
        new_plan = path == "/plans" and method == "POST"
        before = {"day": self.m.day, "starting": None}
        if new_plan and isinstance(body, dict) and type(body.get("day")) is int and type(body.get("slots")) is int:
            pre = self.m.starting(body["day"], body["slots"]) if self.starting else None
            checker = lambda ups: self.m.check_plan(body["day"], body["slots"], ups)
        else: pre = checker = None
        want = self.m.handle(method, path, qy, tok, key, body)
        self.n += 1
        have = (got[0], code(got)) if got[0] >= 400 else (got[0], got[1])
        if want[0] == 201 and new_plan and want[1]["plan"]["upgrades"] == "?":
            ups = got[1]["plan"]["upgrades"] if got[0] == 201 else None
            problem = "refused" if ups is None else checker(ups)
            if not problem and self.starting and sorted(map(str, ([*sorted(u.items())] for u in ups))) != sorted(map(str, ([*sorted(u.items())] for u in pre))): problem = f"not the starting policy: {pre}"
            if problem: self.fail(req, want, have, problem)
            self.m.adopt(self.m.tok[tok], key, ups)
            want = (201, {"plan": {**want[1]["plan"], "upgrades": ups}})
        if have != want: self.fail(req, want, have, "differs")
        if got[2] > 1: self.fail(req, want, have, f"slow {got[2]}")
        self.seen[want[0], want[1] if isinstance(want[1], str) else ""] = self.seen.get((want[0], want[1] if isinstance(want[1], str) else ""), 0) + 1
        if method == "POST" and key and key != "dup" and len(key) <= 200:
            self.sent.append(req)
            if body and isinstance(body, dict) and "token" in body and isinstance(body["token"], str): self.tokens.append(body["token"])

    def fail(self, req, want, have, why):
        print(f"STEP {self.n}: {why}\n request {req}\n want {str(want)[:1500]}\n have {str(have)[:1500]}")
        raise SystemExit(1)

def main():
    image, port, seed, steps = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
    starting = "starting" in sys.argv[5:]
    s = Svc(image, f"reviewer-fuzz-{port}", port, env=["PLANNER=starting"] if starting else [])
    total = {}
    try:
        for sd in range(seed, seed + 6):
            f = Fuzz(s, sd, starting)
            for i in range(steps):
                f.step()
                if i and i % (steps // 3) == 0:
                    if f.r.random() < .5: s.restart()
                    else:   # export, wipe, import after another JSON library rewrote it
                        st, doc, _ = s.raw("GET", "/_test/export"); assert st == 200, st
                        assert s.raw("POST", "/_test/reset", body=reset_body(f.r))[0] == 204
                        a = s.raw("POST", "/_test/import", body=doc); assert a[0] == 204, a
            for k, v in f.seen.items(): total[k] = total.get(k, 0) + v
            print("seed", sd, "ok", f.n, "requests")
        print("answers by kind:", dict(sorted(total.items())))
    finally:
        s.rm()

if __name__ == "__main__":
    main()
