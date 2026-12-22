"""kill -9 while late scans, amendments, flags, acceptances and plans are being written by 20 clients; afterwards every
answered request is repeated the same, and the state equals that of a fresh copy, for pairs of as_of and known too.
Usage: killlate.py <image> <port>"""
import json, random, sys, time
from pathlib import Path
from threading import Thread
sys.path.append(str(Path(__file__).resolve().parents[1] / "stage1"))
from svc import Svc
image, port = sys.argv[1], int(sys.argv[2]); s = Svc(image, f"reviewer-kl-{port}", port); b = None; bad = []
try:
    ids = [f"d{i:02}" for i in range(20)]
    assert s.raw("POST", "/_test/reset", body={"teams": [{"team_id": "t", "token": "tt"}], "feed_token": "f", "scanner_token": "s", "ops_token": "o", "deployments": [{"deployment_id": d, "team_id": "t", "criticality": 3, "windows": [0, 1, 2, 3, 4, 5, 6]} for d in ids]})[0] == 204
    n = 0
    def do(p, t, x):
        global n; n += 1; a = s.raw("POST", p, t, f"i{n}", x, keep=True); assert a[0] < 300, a
    for p in range(4):
        for v in range(6): do("/releases", "f", {"ecosystem": "wren", "package": f"p{p}", "version": f"1.{v}.0", "day": 0, "requires": [{"package": f"p{p+1}", "range": {"introduced": None, "fixed": None}}] if p < 3 else []})
    for a in range(12): do("/advisories", "f", {"advisory_id": f"A{a}", "ecosystem": "wren", "package": f"p{a%4}", "ranges": [{"introduced": None, "fixed": f"1.{1+a%5}.0"}], "severity": 30 + a * 5, "likelihood": 9, "day": 1})
    for d in ids: do(f"/deployments/{d}/scans", "s", {"day": 2, "packages": [{"ecosystem": "wren", "package": f"p{p}", "version": "1.0.0"} for p in range(4)]})
    day = 20
    for rnd in range(3):
        done, stop = [], [False]
        def w(k):
            r = random.Random(rnd * 100 + k); i = 0
            while not stop[0]:
                i += 1; z = r.random(); now = day + rnd * 10 + i // 12; d = ids[k]
                q = (f"/deployments/{d}/scans", "s", {"day": max(0, now - r.randint(0, 14)), "packages": [{"ecosystem": "wren", "package": f"p{p}", "version": f"1.{r.randint(0, 5)}.0"} for p in r.sample(range(4), r.randint(1, 4))]}) if z < .6 else \
                    (f"/advisories/A{r.randrange(12)}/amendments", "f", {"day": now, "severity": r.randint(0, 100)}) if z < .75 else (f"/advisories/A{r.randrange(12)}/exploited", "f", {"day": now, "since": max(1, now - 9)}) if z < .8 else \
                    ("/acceptances", "o", {"deployment_id": d, "advisory_id": f"A{r.randrange(12)}", "until": now + 3, "day": now}) if z < .95 else ("/plans", "o", {"day": now, "slots": 5})
                key = f"r{rnd}-{k}-{i}"
                try: a = s.raw("POST", q[0], q[1], key, q[2])
                except Exception: return
                done.append((q, key, a[:2]))
        ts = [Thread(target=w, args=(k,)) for k in range(20)]; [t.start() for t in ts]; time.sleep(.6); s.kill(); stop[0] = True; [t.join() for t in ts]; boot = s.start()
        lost = [x for x in done if s.raw("POST", x[0][0], x[0][1], x[1], x[0][2], keep=True)[:2] != x[2]]; kinds = {}
        for _, _, a in done: kinds[a[0]] = kinds.get(a[0], 0) + 1
        print(f"round {rnd}: {len(done)} answered {kinds}, {len(lost)} repeated differently {str(lost[:1])[:300]}; boot {boot:.1f} s", flush=True); bad += lost
        if b is None: b = Svc(image, f"reviewer-kl-{port+1}", port + 1)
        assert b.raw("POST", "/_test/import", body=s.raw("GET", "/_test/export")[1])[0] == 204
        hi = s.raw("GET", "/summary", "o")[1]["day"]; off = 0; m = 0
        for a in range(0, hi + 1):
            for k in {None, a, min(hi, a + 5), hi}:
                q = f"?as_of={a}" + (f"&known={k}" if k is not None else "")
                for p in ("/summary", "/exposures"): m += 1; off += s.raw("GET", p + q, "o", keep=True)[:2] != b.raw("GET", p + q, "o", keep=True)[:2]
        print(f"   {m} past reads, {off} differ from a fresh copy", flush=True); bad += [off] * bool(off)
finally: s.rm(); b and b.rm()
print("FAILED" if bad else "ALL PASS")
