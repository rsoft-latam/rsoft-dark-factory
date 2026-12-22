"""One slot left, and a set that costs exactly one because its other move joins a group already in the plan.
Usage: lastslot.py <image> <port>"""
import sys
from pathlib import Path
for d in ("stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
from svc import Svc
image, port = sys.argv[1], int(sys.argv[2]); bad = 0
for env in ([], ["PLANNER=starting"]):
    s = Svc(image, f"reviewer-last-{port}", port, env=env)
    try:
        for trap in (False, True):
            for slots in (2, 1, 3):
                ids = ["d0", "d1", "d2"]; n = [0]
                def P(p, t, b): n[0] += 1; a = s.raw("POST", p, t, f"k{n[0]}", b, keep=True); assert a[0] in (200, 201), a; return a[1]
                s.raw("POST", "/_test/reset", body={"teams": [{"team_id": "t", "token": "tt"}], "feed_token": "f", "scanner_token": "s", "ops_token": "o", "deployments": [{"deployment_id": d, "team_id": "t", "criticality": 3, "windows": [0, 1, 2, 3, 4, 5, 6]} for d in ids]}, keep=True)
                rq = lambda a, b: [{"package": "lib", "range": {"introduced": a, "fixed": b}}]
                for p, v, q in (("lib", "1.0.0", []), ("lib", "1.1.0", []), ("client", "1.0.0", rq(None, "1.1.0")), ("client", "2.0.0", rq("1.1.0", None))): P("/releases", "f", {"ecosystem": "wren", "package": p, "version": v, "day": 0, "requires": q})
                P("/advisories", "f", {"advisory_id": "A", "ecosystem": "wren", "package": "lib", "ranges": [{"introduced": None, "fixed": "1.1.0"}], "severity": 50, "likelihood": 10, "day": 0})
                if trap: P("/advisories", "f", {"advisory_id": "T", "ecosystem": "wren", "package": "lib", "ranges": [{"introduced": "1.1.0", "fixed": None}], "severity": 95, "likelihood": 10, "day": 0})
                w = lambda p: {"ecosystem": "wren", "package": p, "version": "1.0.0"}
                P("/deployments/d0/scans", "s", {"day": 0, "packages": [w("lib")]})
                for d in ids[1:]: P(f"/deployments/{d}/scans", "s", {"day": 0, "packages": [w("lib"), w("client")]})
                u = P("/plans", "o", {"day": 1, "slots": slots})["plan"]["upgrades"]; used = len({(x["package"], x["version"]) for x in u}); want = {1: 1, 2: 3, 3: 5}[slots]; ok = len(u) >= want and used == min(slots, 2); bad += not ok
                print(f"{'ok  ' if ok else 'FAIL'} {'starting' if env else 'full'} planner, {slots} slots, {'worse advisory on the fix' if trap else 'plain case'}: {len(u)} upgrades in {used} slots, at least {want} owed")
    finally: s.rm()
sys.exit(bool(bad))
