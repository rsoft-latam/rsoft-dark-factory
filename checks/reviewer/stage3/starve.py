"""Is an easy fix still made when many other deployments hold exposures that nothing can close?
27 packages per deployment are held back by 3 others without a newer release. The last deployments also run one
package that a single upgrade fixes. Usage: starve.py <image> <port> [blocked deployments] [severity of the easy one] [starting]"""
import sys
from pathlib import Path
for d in ("stage2", "stage1"): sys.path.append(str(Path(__file__).resolve().parents[1] / d))
from svc import Svc
image, port = sys.argv[1], int(sys.argv[2]); B = int(sys.argv[3]) if len(sys.argv) > 3 else 290; sev = int(sys.argv[4]) if len(sys.argv) > 4 else 0
s = Svc(image, f"reviewer-starve-{port}", port, env=["PLANNER=starting"] if "starting" in sys.argv else [])
try:
    ids = [f"d{i:03}" for i in range(300)]; P = lambda n, x, y: s.raw("POST", n, x, y[0], y[1], keep=True)
    assert s.raw("POST", "/_test/reset", body={"teams": [{"team_id": "t", "token": "tt"}], "feed_token": "f", "scanner_token": "s", "ops_token": "o", "deployments": [{"deployment_id": d, "team_id": "t", "criticality": 3, "windows": [0, 1, 2, 3, 4, 5, 6]} for d in ids]})[0] == 204
    rel = [("easy", v, []) for v in ("1.0.0", "1.1.0")] + [(f"b{i:02}", f"1.{v}.0", []) for i in range(27) for v in range(30)] + [(f"h{j}", "1.0.0", [{"package": f"b{i:02}", "range": {"introduced": None, "fixed": "1.1.0"}} for i in range(9 * j, 9 * j + 9)]) for j in range(3)]
    if "pair" in sys.argv:      # the fix needs a second package moved with it
        rel += [("client", "1.0.0", [{"package": "easy", "range": {"introduced": None, "fixed": "1.1.0"}}]), ("client", "2.0.0", [{"package": "easy", "range": {"introduced": "1.1.0", "fixed": None}}])]
    for k, (p, v, q) in enumerate(rel): a = P("/releases", "f", (f"r{k}", {"package": p, "version": v, "day": 0, "requires": q})); assert a[0] == 201, a
    for i in range(27): assert P("/advisories", "f", (f"a{i}", {"advisory_id": f"B{i:02}", "package": f"b{i:02}", "ranges": [{"introduced": None, "fixed": "1.1.0"}], "severity": 80, "likelihood": 100, "day": 0}))[0] == 201
    assert P("/advisories", "f", ("ae", {"advisory_id": "EASY", "package": "easy", "ranges": [{"introduced": None, "fixed": "1.1.0"}], "severity": sev, "likelihood": 100, "day": 0}))[0] == 201
    if "trap" in sys.argv:      # the only release that closes it is itself covered by a worse advisory: rule 4 asks for it all the same
        assert P("/advisories", "f", ("at", {"advisory_id": "TRAP", "package": "easy", "ranges": [{"introduced": "1.1.0", "fixed": None}], "severity": 95, "likelihood": 100, "day": 0}))[0] == 201
    for i, d in enumerate(ids):
        run = ([{"package": f"b{k:02}", "version": "1.0.0"} for k in range(27)] + [{"package": f"h{j}", "version": "1.0.0"} for j in range(3)]) if i < B else [{"package": "easy", "version": "1.0.0"}] + ([{"package": "client", "version": "1.0.0"}] if "pair" in sys.argv else [])
        assert P(f"/deployments/{d}/scans", "s", (f"s{i}", {"day": 0, "packages": run}))[0] == 200
    a = s.raw("POST", "/plans", "o", "p", {"day": 1, "slots": 1000}, timeout=60); ups = a[1]["plan"]["upgrades"]; want = (300 - B) * (2 if "pair" in sys.argv else 1)
    print(f"{'ok  ' if len(ups) == want else 'FAIL'} {B} deployments blocked, {300 - B} with {"a pair" if "pair" in sys.argv else "an easy fix"} of severity {sev}, 1,000 slots: {len(ups)} upgrades, {want} owed by rule 4; {a[2] * 1e3:.0f} ms; log {s.logs()[:1]}")
finally: s.rm()
