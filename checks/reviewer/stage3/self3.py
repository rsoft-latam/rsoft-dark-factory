import sys, json, time
from pathlib import Path
for d in ("stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
import fuzz3; from model3 import Model3; from urllib.parse import urlsplit, parse_qsl
class Fake:
    def raw(self, method, path, token=None, key=None, body=None, data=None, **_):
        if path == "/_test/reset": self.m = Model3(json.loads(json.dumps(body))); return 204, None, 0
        u = urlsplit(path); b = json.loads(data) if data else body; pre = None
        if u.path == "/plans" and isinstance(b, dict) and type(b.get("day")) is int and type(b.get("slots")) is int: pre = greedy(self.m, b["day"], b["slots"])
        st, a = self.m.handle(method, u.path, dict(parse_qsl(u.query, keep_blank_values=True)), token, key, b)
        if st == 201 and isinstance(a, dict) and "plan" in a and a["plan"]["upgrades"] == "?": self.m.adopt(self.m.tok[token], key, pre); a = {"plan": {**a["plan"], "upgrades": pre}}
        return st, json.loads(json.dumps(a)) if st < 400 else {"error": {"code": a, "message": ""}}, 0
def greedy(m, day, slots):
    ups = m.starting(day, slots)
    while True:
        has, groups = m.plan_state(ups); left = slots - m.cost(ups); got = None
        if left:
            for e in Model3.__mro__[1].rows(m):
                d, k = e["deployment_id"], (e["ecosystem"], e["package"])
                if k in has.get(d, {}) or not m.open_on(d, day): continue
                for v in m.closers(e):
                    got = m.repair(d, has.get(d, {}), groups, left, {k: v})
                    if got: break
                if got: break
        if not got: return ups
        global sets; sets += 1; ups = ups + [{"deployment_id": d, "ecosystem": k[0], "package": k[1], "version": v} for k, v in got.items()]
sets = 0; t = time.time()
for sd in range(4):
    f = fuzz3.Fuzz3(Fake(), sd, False)
    for _ in range(1200): f.step()
    print(sd, "exposures", len(f.m.exp), "via", sum(bool(r["via"]) and r["via"] != [r["package"]] for r in f.m.rows()), "empty via", sum(not r["via"] for r in f.m.rows()), "upgrades", sum(len(p or []) for p in f.m.plans.values()), "sets", sets, f"{time.time() - t:.0f}s", {k: v for k, v in f.seen.items() if k[0] in (422, 201)})
