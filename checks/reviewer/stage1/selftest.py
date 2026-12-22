"""Runs the fuzzer against the model itself, so a failure later is the service's and not the fuzzer's."""
import json, sys
import fuzz
from model import Model
from urllib.parse import urlsplit, parse_qsl
class Fake:
    def raw(self, method, path, token=None, key=None, body=None, data=None, **_):
        if path == "/_test/reset": self.m = Model(json.loads(json.dumps(body))); return 204, None, 0
        u = urlsplit(path)
        b = json.loads(data) if data else body
        pre = self.m.starting(b["day"], b["slots"]) if u.path == "/plans" and isinstance(b, dict) and type(b.get("day")) is int and type(b.get("slots")) is int else None
        st, a = self.m.handle(method, u.path, dict(parse_qsl(u.query, keep_blank_values=True)), token, key, b)
        if st == 201 and "plan" in a and a["plan"]["upgrades"] == "?":
            self.m.adopt(self.m.tok[token], key, pre); a = {"plan": {**a["plan"], "upgrades": pre}}
        return st, json.loads(json.dumps(a)) if st < 400 else {"error": {"code": a, "message": ""}}, 0
tot = {}
for sd in range(8):
    f = fuzz.Fuzz(Fake(), sd, True)
    for _ in range(1500): f.step()
    for k, v in f.seen.items(): tot[k] = tot.get(k, 0) + v
print(dict(sorted(tot.items())))
