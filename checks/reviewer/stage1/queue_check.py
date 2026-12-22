"""The request queue and the warm-up: order, disconnects, import/export among waiting requests, same key twice,
nothing left of the warm-up. Usage: queue_check.py <image> <port>"""
import json, socket, sys, time
from threading import Thread
from svc import Svc, code
image, port = sys.argv[1], int(sys.argv[2]); fails = []
def check(n, ok, info=""):
    print(("ok   " if ok else "FAIL ") + n, "" if ok else str(info)[:500], flush=True)
    if not ok: fails.append(n)
s = Svc(image, f"reviewer-queue-{port}", port); b = None
try:
    # --- warm-up: a first start is an empty service, and a restart changes nothing
    e0 = s.raw("GET", "/_test/export")[1]; st = json.loads(e0["state"])
    check("first start exports an empty state", not any(v for v in st.values()) and "deployment-" not in e0["state"] and "package-" not in e0["state"], e0["state"][:300])
    check("no token works on a first start", s.raw("GET", "/summary", "o")[0] == 401)
    import subprocess
    size = lambda: subprocess.run(["docker", "exec", s.name, "sh", "-c", "ls -A /data; wc -lc < /data/journal.ndjson"], capture_output=True, text=True).stdout.split()
    j0 = size(); s.restart(); check("restart of an empty service: same export, same journal", s.raw("GET", "/_test/export")[1] == e0 and size() == j0, (j0, size()))
    body = {"teams": [{"team_id": "t", "token": "tt"}], "deployments": [{"deployment_id": f"d{i:03}", "team_id": "t", "criticality": 3, "windows": [0, 1, 2, 3, 4, 5, 6]} for i in range(300)], "feed_token": "f", "scanner_token": "s", "ops_token": "o"}
    assert s.raw("POST", "/_test/reset", body=body)[0] == 204
    for p in range(30):
        for v in range(10): s.raw("POST", "/releases", "f", f"r{p}.{v}", {"package": f"p{p}", "version": f"1.{v}.0", "day": 0}, keep=True)
    for a in range(300): s.raw("POST", "/advisories", "f", f"a{a}", {"advisory_id": f"A{a}", "package": f"p{a%30}", "ranges": [{"introduced": None, "fixed": f"1.{1+a%9}.0"}], "severity": a % 101, "likelihood": 9, "day": 0}, keep=True)
    for d in range(300): s.raw("POST", f"/deployments/d{d:03}/scans", "s", f"s{d}", {"day": 0, "packages": [{"package": f"p{p}", "version": "1.0.0"} for p in range(30)]}, keep=True)
    e1 = s.raw("GET", "/_test/export")[1]; j1 = size(); s.restart()
    check("restart of a filled service: same export, same journal", s.raw("GET", "/_test/export")[1] == e1 and size() == j1)
    # --- order: 50 releases for rising days, sent 2 ms apart behind a plan: first come, first served, none stale
    out = [None] * 50
    def send(i): out[i] = s.raw("POST", "/plans", "o", "op", {"day": 1, "slots": 1000}) if i == 0 else s.raw("POST", "/releases", "f", f"o{i}", {"package": "q", "version": f"1.0.{i}", "day": i + 1})
    ts = [Thread(target=send, args=(i,)) for i in range(50)]
    for t in ts: t.start(); time.sleep(0.002)
    for t in ts: t.join()
    check("50 in flight answered in order of arrival, each with its own answer", all(a[0] == 201 for a in out) and all(out[i][1]["release"]["version"] == f"1.0.{i}" for i in range(1, 50)), [a[:2] for a in out if a[0] != 201][:3])
    # --- clients that leave: whole requests sent, connection closed at once, others in flight
    def leave(i):
        data = json.dumps({"package": "gone", "version": f"1.0.{i}", "day": 60}).encode()
        c = socket.create_connection(("127.0.0.1", port)); c.sendall(f"POST /releases HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer f\r\nIdempotency-Key: g{i}\r\nContent-Length: {len(data)}\r\n\r\n".encode() + data); c.close()
    def half(i):
        c = socket.create_connection(("127.0.0.1", port)); c.sendall(b"POST /releases HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer f\r\nIdempotency-Key: h\r\nContent-Length: 500\r\n\r\n{\"package\":"); c.close()
    ts = [Thread(target=f, args=(i,)) for i in range(15) for f in (leave, half)]; stay = []
    ts += [Thread(target=lambda i=i: stay.append(s.raw("POST", "/plans" if i == 0 else f"/deployments/d{i:03}/changes", "o", f"st{i}", {"day": 60, "slots": 500} if i == 0 else {"day": 60, "criticality": 2}))) for i in range(20)]
    for t in ts: t.start()
    for t in ts: t.join()
    check("20 clients that stay are answered while 30 leave", len(stay) == 20 and all(a[0] in (200, 201) for a in stay), [a[:2] for a in stay if a[0] >= 300][:2])
    again = [s.raw("POST", "/releases", "f", f"g{i}", {"package": "gone", "version": f"1.0.{i}", "day": 60}) for i in range(15)]
    check("a retry after leaving: one effect, 201", all(a[0] == 201 for a in again), [a[:2] for a in again if a[0] != 201][:2])
    check("a half-sent request changed nothing and its key is free", s.raw("POST", "/releases", "f", "h", {"package": "half", "version": "1.0.0", "day": 60})[0] == 201)
    # --- same key twice in the line behind a plan
    rs = s.burst([(("POST", "/plans"), {"token": "o", "key": "tw", "body": {"day": 61, "slots": 900}})] * 25 + [(("POST", "/plans"), {"token": "o", "key": "tw", "body": {"day": 61, "slots": 901}})] * 25)
    won = {json.dumps(a[1], sort_keys=True) for a in rs if a[0] == 201}
    check("one key, two bodies, 50 in line: one answer repeated, the others reuse", len(won) == 1 and sum(a[0] == 201 for a in rs) == 25 and sum(code(a) == "idempotency_key_reuse" for a in rs) == 25)
    # --- import and export in the line with others
    doc = s.raw("GET", "/_test/export")[1]; text = json.dumps(doc).encode()
    rs = s.burst([(("GET", "/summary"), {"token": "o"})] * 20 + [(("GET", "/_test/export"), {})] * 5 + [(("POST", "/_test/import"), {"data": text})] + [(("GET", "/exposures?limit=500"), {"token": "o"})] * 24)
    reads = rs[:25] + rs[26:]
    check(f"import among 49 others: 204 in {rs[25][2]:.2f} s, others at most {max(a[2] for a in reads):.2f} s, all the same state", rs[25][0] == 204 and all(a[0] == 200 for a in reads) and len({json.dumps(a[1]) for a in rs[:20]}) == 1 and all(a[1] == doc for a in rs[20:25]) and max(a[2] for a in reads) < 1)
    # --- mixed writes, kill -9, then the state against its own export in a fresh container
    done = []; stop = [False]
    def w(k):
        n = 0
        while not stop[0]:
            n += 1; r = [("/releases", "f", {"package": f"w{k}", "version": f"1.0.{n}", "day": 70}), (f"/deployments/d{k:03}/scans", "s", {"day": 70, "packages": [{"package": "p0", "version": f"1.{n%10}.0"}]}), (f"/deployments/d{k:03}/changes", "o", {"day": 70, "criticality": 1 + n % 5}), ("/plans", "o", {"day": 70, "slots": n % 9}), ("/tokens", "o", {"team_id": "t", "token": f"t{k}.{n}", "day": 70})][n % 5]
            try: a = s.raw("POST", r[0], r[1], f"m{k}-{n}", r[2])
            except Exception: return
            done.append((r, f"m{k}-{n}", a[:2]))
    ts = [Thread(target=w, args=(k,)) for k in range(25)]; [t.start() for t in ts]; time.sleep(1); s.kill(); stop[0] = True; [t.join() for t in ts]; s.start()
    lost = [x for x in done if s.raw("POST", x[0][0], x[0][1], x[1], x[0][2], keep=True)[:2] != x[2]]
    check(f"kill -9 during mixed writes: {len(done)} answered, all repeated the same", not lost and len(done) > 100, lost[:2])
    b = Svc(image, f"reviewer-queue-{port+1}", port + 1); d = s.raw("GET", "/_test/export")[1]
    check("import into a fresh container", b.raw("POST", "/_test/import", body=d)[0] == 204)
    lost = [x for x in done if b.raw("POST", x[0][0], x[0][1], x[1], x[0][2], keep=True)[:2] != x[2]]
    check("the fresh container repeats them too and shows the same state", not lost and b.raw("GET", "/summary", "o")[1] == s.raw("GET", "/summary", "o")[1] and b.raw("GET", "/_test/export")[1] == d, lost[:2])
    check("log has no error", not [l for l in s.logs() if "quick planner" not in l], [l for l in s.logs() if "quick planner" not in l][:3])
finally:
    s.rm(); b and b.rm()
print("FAILED" if fails else "ALL PASS", fails)
