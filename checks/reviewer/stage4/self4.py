import sys, json, time
from pathlib import Path
for d in ("stage3", "stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
import fuzz4; from model4 import Model4; from model3 import Model3; from model2 import Model2; from urllib.parse import urlsplit, parse_qsl
class Fake:
    def raw(self, method, path, token=None, key=None, body=None, data=None, **_):
        if path == "/_test/reset": self.m = Model4(json.loads(json.dumps(body))); return 204, None, 0
        u = urlsplit(path); b = json.loads(data) if data else body; pre = None
        if u.path == "/plans" and isinstance(b, dict) and type(b.get("day")) is int and type(b.get("slots")) is int: pre = greedy(self.m, b["day"], b["slots"])
        st, a = self.m.handle(method, u.path, dict(parse_qsl(u.query, keep_blank_values=True)), token, key, b)
        if st == 201 and isinstance(a, dict) and "plan" in a and a["plan"]["upgrades"] == "?": self.m.adopt(self.m.tok[token], key, pre); a = {"plan": {**a["plan"], "upgrades": pre}}
        return st, json.loads(json.dumps(a)) if st < 400 else {"error": {"code": a, "message": ""}}, 0
def greedy(m, day, slots):
    ups = m.starting(day, slots); v = m.on(day)
    while True:
        has, groups = v.plan_state(ups); left = slots - v.cost(ups); got = None
        if left:
            for e in Model2.rows(v):
                d, k = e["deployment_id"], (e["ecosystem"], e["package"])
                if k in has.get(d, {}) or not v.open_on(d, day): continue
                for x in v.closers(e):
                    got = v.repair(d, has.get(d, {}), groups, left, {k: x})
                    if got: break
                if got: break
        if not got: return ups
        ups = ups + [{"deployment_id": d, "ecosystem": k[0], "package": k[1], "version": x} for k, x in got.items()]
if __name__ == "__main__":
    t = time.time(); tot = {}
    for sd in range(3):
        f = fuzz4.Fuzz4(Fake(), sd, False, Model4)
        for _ in range(700): f.step()
        n = f.every_pair(60); kinds = {}
        for k, _, b in f.m.log: kinds[k] = kinds.get(k, 0) + 1
        print(sd, "day", f.m.day, "exposures", len(f.m.exp), "accepted", len(f.m.acc), kinds, f"{time.time() - t:.0f}s", flush=True)
        for k, v in f.seen.items(): tot[k] = tot.get(k, 0) + v
    print(dict(sorted(tot.items())))
