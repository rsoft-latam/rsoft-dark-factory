"""Builder's densest state: 180,000 open exposures, 10 ranges per advisory, every deployment scanned in full on
each of 180 days. First export after a boot, and 50 plans for 50 days in flight together, sent in day order.
Usage: heavy.py <image> <port> [days=180]"""
import json, sys, time
from threading import Thread
sys.path.append(__import__("os").path.dirname(__file__))
from svc import Svc, code
sys.path.append(__import__("os").path.join(__import__("os").path.dirname(__import__("os").path.abspath(__file__)), "..", "stage3"))
from pastload import past_bursts
from known import known_bursts
E = ("plain", "wren", "heron", "crane")
eco = lambda n: E[int(n[1:]) % 4]
def P(n, v): return {"ecosystem": eco(n), "package": n, "version": {"plain": f"1.{v}.0", "wren": f"1.{v}.0-rc.1+b", "heron": f"1.{v}.0rc1", "crane": f"0:1.{v}~rc1-1"}[eco(n)]}
image, port = sys.argv[1], int(sys.argv[2]); DAYS = int(sys.argv[3]) if len(sys.argv) > 3 else 180
s = Svc(image, f"reviewer-heavy4-{port}", port)
def lane():          # one connection per sender
    x = Svc.__new__(Svc); x.port, x.kept = port, None; return x
def spread(jobs, n=8):
    bad = []
    def go(i):
        c = lane()
        for p, t, k, b in jobs[i::n]:
            a = c.raw("POST", p, t, k, b, keep=True)
            if a[0] >= 300: bad.append((p, a[:2]))
    ts = [Thread(target=go, args=(i,)) for i in range(n)]; [t.start() for t in ts]; [t.join() for t in ts]
    assert not bad, bad[:2]
try:
    ids = [f"d{i:03}" for i in range(300)]; names = [f"p{i:02}" for i in range(100)]
    assert s.raw("POST", "/_test/reset", body={"teams": [{"team_id": f"t{i}", "token": f"tt{i}"} for i in range(20)], "feed_token": "f", "scanner_token": "s", "ops_token": "o",
        "deployments": [{"deployment_id": d, "team_id": f"t{i%20}", "criticality": 1 + i % 5, "windows": list(range(7))} for i, d in enumerate(ids)]})[0] == 204
    spread([("/releases", "f", f"r{n}{i}", {**P(n, i), "day": 0}) for n in names for i in range(30)])
    def ten(i, n):
        v = lambda t: {"plain": f"{t}.0", "wren": f"{t}.0-a", "heron": f"{t}.dev0", "crane": f"{t}~~"}[eco(n)]
        return [{"introduced": v(f"0.{j}"), "fixed": v(f"0.{j}1")} for j in range(1, 10)][:9] + [{"introduced": v("1.0"), "fixed": v(f"1.{2 + i % 28}")}]
    spread([("/advisories", "f", f"a{i}", {"advisory_id": f"A{i:03}", "ecosystem": eco(names[i % 30]), "package": names[i % 30], "ranges": ten(i, names[i % 30]), "severity": i % 101, "likelihood": i, "day": 0}) for i in range(600)])
    t = time.monotonic()
    for day in range(DAYS):      # versions 1.0.0 and 1.1.0 in turn: every exposure stays open
        spread([(f"/deployments/{d}/scans", "s", f"s{day}-{d}", {"day": day, "packages": [P(n, day % 2) for n in names[:30]]}) for d in ids])
    print(f"filled in {time.monotonic() - t:.0f} s; open {s.raw('GET', '/summary', 'o')[1]['open_exposures']}", flush=True)
    for i in range(1):
        boot = s.restart(); e = s.raw("GET", "/_test/export"); print(f"boot {boot:.2f} s, first export {e[0]} {len(json.dumps(e[1])) / 1e6:.1f} MB {e[2] * 1e3:.0f} ms, second {s.raw('GET', '/_test/export')[2] * 1e3:.0f} ms", flush=True)
    past_bursts(s, "o", 0, DAYS - 1, ids, "dense", restart=False, plans=False) if "past" in sys.argv else None; known_bursts(s, "o", "s", "f", DAYS - 1, ids, {d: [P(n, (DAYS - 1) % 2) for n in names[:30]] for d in ids}, "dense")
    for slots in (36, 1000):
        base = s.raw("GET", "/summary", "o")[1]["day"]; out = [None] * 50
        def ask(i): out[i] = s.raw("POST", "/plans", "o", f"p{slots}-{i}", {"day": base + 1 + i, "slots": slots}, timeout=30)
        ts = [Thread(target=ask, args=(i,)) for i in range(50)]
        for t in ts: t.start(); time.sleep(0.0005)
        for t in ts: t.join()
        kinds = {}
        for a in out: kinds[a[0], code(a)] = kinds.get((a[0], code(a)), 0) + 1
        for a in out:       # everything runs 1.0.0 or 1.1.0 and every deployment is open daily: rules 3 and 4
            if a[0] == 201:
                u = a[1]["plan"]["upgrades"]; run = f"1.{(DAYS - 1) % 2}.0"
                pairs = {(x["deployment_id"], x["package"]) for x in u}; used = sum(eco(x["package"]) == "plain" for x in u) + len({(x["package"], x["version"]) for x in u if eco(x["package"]) != "plain"})
                known = {(n, P(n, i)["version"]): i for n in names[:30] for i in range(30)}
                assert len(pairs) == len(u) and used <= slots and (used == slots or len(u) == 9000) and all(known[x["package"], x["version"]] > (DAYS - 1) % 2 for x in u), ("rules", used, slots, len(u))
        print(f"50 plans for 50 days, {slots} slots, rules kept: slowest {max(a[2] for a in out) * 1e3:.0f} ms, {kinds}", flush=True)
    for kind in ("scans", "advisories", "changes", "yanks", "freezes"):    # half plans, half something that changes the state
        time.sleep(1.2); base = s.raw("GET", "/summary", "o")[1]["day"]; out = [None] * 50
        def mix(i):
            day, j = base + 1 + i // 2, i // 2
            if i % 2: r = ("/plans", "o", {"day": day, "slots": 36})
            elif kind == "scans": r = (f"/deployments/{ids[j]}/scans", "s", {"day": day, "packages": [P(n, 2 + j % 3) for n in names[:30]]})
            elif kind == "advisories": r = ("/advisories", "f", {"advisory_id": f"M{j}", "ecosystem": eco(names[j]), "package": names[j], "ranges": ten(j, names[j]), "severity": 50, "likelihood": 100, "day": day})
            elif kind == "yanks": r = ("/yanks", "f", {**P(names[j], 29), "day": day})
            elif kind == "freezes": r = ("/freezes", "o", {"deployment_id": ids[j], "from": day, "until": day + 60, "day": day})
            else: r = (f"/deployments/{ids[j]}/changes", "o", {"day": day, "criticality": 1 + j % 5})
            out[i] = s.raw("POST", r[0], r[1], f"{kind}-{i}", r[2], timeout=30)
        ts = [Thread(target=mix, args=(i,)) for i in range(50)]
        for t in ts: t.start(); time.sleep(0.0005)
        for t in ts: t.join()
        print(f"25 plans and 25 {kind} in flight: slowest {max(a[2] for a in out) * 1e3:.0f} ms, statuses {sorted({(a[0], code(a)) for a in out}, key=str)}", flush=True)
    base = s.raw("GET", "/summary", "o")[1]["day"]; time.sleep(1.2)
    one = [s.raw("POST", "/plans", "o", f"q{i}", {"day": base + 60 + i, "slots": 36}, timeout=30)[2] * 1e3 for i in range(15)]
    print(f"one plan at a time: median {sorted(one)[7]:.0f} max {max(one):.0f} ms")
    if not s.host:
        import subprocess; print("memory", subprocess.run(["docker", "stats", "--no-stream", "--format", "{{.MemUsage}}", s.name], capture_output=True, text=True).stdout.strip())
    print("log lines", len(s.logs()), s.logs()[:1])
finally: s.rm()
