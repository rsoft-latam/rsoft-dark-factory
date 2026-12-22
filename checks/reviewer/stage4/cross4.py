"""My model playing the service in world_4's small quarters, with its full audit: two independent readings must agree."""
import sys, json, time
from pathlib import Path
from urllib.parse import urlencode
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "starfield-buildathon-2026/challenges/exposure/test"))
import world_4 as W
from self4 import Fake
class Svc:
    def __init__(self): self.f = Fake()
    def reset(self, b): self.f.raw("POST", "/_test/reset", body=b)
    def get(self, path, token, **p):
        st, a, _ = self.f.raw("GET", path + ("?" + urlencode(p) if p else ""), token=token)
        if st != 200: raise W.WorldError(f"{path} {p} {st} {a}")
        return a
    def post(self, path, token, body, key):
        st, a, _ = self.f.raw("POST", path, token=token, key=key, data=json.dumps(body)); return st, a
for prof in W.PROFILES:
    t = time.time(); w = W.World(W.make_quarter(int(sys.argv[1]) if len(sys.argv) > 1 else 3, deployments=10, teams=3, packages=12, advisories=70, days=34, profile=prof), Svc(), 4); w.play(); W.audit(w, days="all")
    print(prof, "agrees; late scans", sum(s[0] < max(x[0] for x in v) for v in w.scans.values() for s in v), "revisions", sum(len(v) - 1 for v in w.revisions.values()), "withdrawn", len(w.gone), "accepted", len(w.acceptances), "known views", len(w.knew), f"{time.time() - t:.0f}s", flush=True)
