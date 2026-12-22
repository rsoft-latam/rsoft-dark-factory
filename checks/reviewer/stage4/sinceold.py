"""A flag whose `since` lies before the highest day of a document taken over from an older stage, then a kill.
Usage: sinceold.py <image4> <port> <old image> <1|2|3>"""
import sys
from pathlib import Path
sys.path.append(str(Path(__file__).resolve().parents[1] / "stage1"))
from svc import Svc
new, port, oldi, old = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
a, b = Svc(oldi, f"reviewer-so-{port}-old", port + 100), Svc(new, f"reviewer-so-{port}", port)
try:
    assert a.raw("POST", "/_test/reset", body={"teams": [{"team_id": "t", "token": "tt"}], "feed_token": "f", "scanner_token": "s", "ops_token": "o", "deployments": [{"deployment_id": "d1", "team_id": "t", "criticality": 3, "windows": [0, 1, 2, 3, 4, 5, 6]}]})[0] == 204
    for k, (p, t, x) in enumerate([("/releases", "f", {"package": "lib", "version": "1.0.0", "day": 0}), ("/deployments/d1/scans", "s", {"day": 2, "packages": [{"package": "lib", "version": "1.0.0"}]}), ("/advisories", "f", {"advisory_id": "A", "package": "lib", "ranges": [{"introduced": None, "fixed": None}], "severity": 50, "likelihood": 5, "day": 3}), ("/releases", "f", {"package": "lib", "version": "1.1.0", "day": 10})]): assert a.raw("POST", p, t, f"k{k}", x)[0] < 300
    assert b.raw("POST", "/_test/import", body=a.raw("GET", "/_test/export")[1])[0] == 204
    r = b.raw("POST", "/advisories/A/exploited", "f", "flag", {"day": 12, "since": 6}); print("flag with since 6 on a document of day 10:", r[0], str(r[1])[:200])
    now = b.raw("GET", "/summary", "o")[:2]; print("summary:", now); b.kill()
    try: b.start() if not b.host else (b.start()); print("starts after a kill; summary", b.raw("GET", "/summary", "o")[:2]); 
    except RuntimeError as e: print("DOES NOT START AGAIN:", str(e)[:100])
    ok = r[0] == 200 and now[1]["exploited_open"] == 1 and now[1]["risk"] == 1500; print("ok" if ok else "FAIL")
finally: a.rm(); b.rm()
