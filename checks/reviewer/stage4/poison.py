"""A journal line that cannot be applied: as the last one it is dropped with a log line and the rest is kept; in the
middle it stops the start loudly. Host only. Usage: poison.py host:<folder> <port>"""
import glob, json, os, sys
from pathlib import Path
sys.path.append(str(Path(__file__).resolve().parents[1] / "stage1"))
import svc; from svc import Svc
port = int(sys.argv[2]); bad = []
for where in ("last", "middle"):
    log = f"/tmp/rev-{port}.log"; Path(log).unlink(missing_ok=True); s = Svc(sys.argv[1], "x", port)
    try:
        s.raw("POST", "/_test/reset", body={"teams": [{"team_id": "t", "token": "tt"}], "feed_token": "f", "scanner_token": "s", "ops_token": "o", "deployments": [{"deployment_id": "d1", "team_id": "t", "criticality": 3, "windows": [0]}]})
        a = [s.raw("POST", "/releases", "f", f"k{i}", {"package": "p", "version": f"1.{i}.0", "day": i})[:2] for i in range(3)]; before = s.raw("GET", "/_test/export")[1]; s.kill()
        j = glob.glob(s.env["DATA_DIR"] + "/*.ndjson")[0]; lines = open(j).read().splitlines(keepends=True); poison = json.loads(lines[-1]); poison["key"] = "evil"; poison["effect"] = {"type": "exploited", "advisory_id": "nope", "day": 9, "since": 9}; p = json.dumps(poison) + "\n"
        open(j, "w").writelines(lines + [p] if where == "last" else lines[:-1] + [p, lines[-1]])
        try: s.proc = __import__("subprocess").Popen(["node", s.host + "/src/main.ts"], env=s.env, stdout=open(log, "a"), stderr=-2); up = s.healthy(8)
        except RuntimeError: up = None
        text = [l for l in open(log).read().splitlines() if l and not l.startswith("listening")]
        if where == "last":
            same = up is not None and s.raw("GET", "/_test/export")[1] == before; again = up is not None and s.raw("POST", "/releases", "f", "k1", {"package": "p", "version": "1.1.0", "day": 1})[:2] == a[1]; new = up is not None and s.raw("POST", "/releases", "f", "evil", {"package": "p", "version": "9.0.0", "day": 9})[0]
            ok = same and again and new == 201 and bool(text); up2 = ok and s.restart(); ok = ok and s.raw("GET", "/summary", "o")[1]["day"] == 9
            print("ok  " if ok else "FAIL", "last line: starts", up is not None, "state as before", same, "retry", again, "key free", new, "| log:", text[:1])
        else: ok = up is None and bool(text); print("ok  " if ok else "FAIL", "middle line: does not start:", up is None, "| log:", [l for l in text if "rror" in l or "journal" in l][:2])
        bad += [where] * (not ok)
    finally:
        try: s.proc.kill()
        except Exception: pass
sys.exit(bool(bad))
