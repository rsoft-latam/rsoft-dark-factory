"""Full quarters with the simulator and its audit, starting policy against the planner, plus latency at
full volume with 50 in flight, each request on a new connection.
Usage: quarters.py <image> <port> loss <seeds...> | volume <seed> | dense"""
import json, sys, time, statistics
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "starfield-buildathon-2026/challenges/exposure/test"))
import world_2 as W, world_1 as W1
sys.path.insert(1, str(Path(__file__).resolve().parents[1] / "stage1"))
from svc import Svc, code
image, port, mode, rest = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4:]

def play(q, env=(), keep=False):
    s = Svc(image, f"reviewer-q2-{port}", port, env=env)
    h = W.Http(f"http://127.0.0.1:{port}"); w = W.World(q, h); slow_plan = []
    post = h.post
    def timed(path, tok, body, key):
        t = time.monotonic(); a = post(path, tok, body, key)
        if path == "/plans": slow_plan.append(time.monotonic() - t)
        return a
    h.post = timed
    try:
        for d in range(len(q["days"])):
            w.step()
            if d % 30 == 17: s.restart(); h.reconnect(); w.replay_last()
        W.audit(w); w.printed = s.logs()
    finally:
        if not keep: s.rm()
    return w, h, s, slow_plan

def latency(s, token, calls, label, rounds=6):
    times, bad = [], []
    for r in range(rounds):
        for a in s.burst(calls(r)):
            times.append(a[2])
            if a[0] >= 400 or a[0] == 0: bad.append(a[:2])
    times.sort()
    print(f"  {label:34} n={len(times)} p50={times[len(times)//2]*1e3:.0f} p95={times[int(len(times)*.95)]*1e3:.0f} max={times[-1]*1e3:.0f} ms  failed={len(bad)}{' OVER 1 s' if times[-1] > 1 else ''} {str(bad[:1])[:200] if bad else ''}", flush=True)

def load(s, w):
    ops = w.ops; day = w.accepted; ids = list(w.deployments); adv = list(w.advisories)
    G = lambda p: (("GET", p), {"token": ops, "timeout": 30}); n = [0]
    def P(p, tok, b): n[0] += 1; return (("POST", p), {"token": tok, "key": f"load{n[0]}", "body": b, "timeout": 30})
    for label, calls in {
        "summary": lambda r: [G("/summary")] * 50,
        "exposures limit 500": lambda r: [G("/exposures?limit=500")] * 50,
        "exposures last pages": lambda r: [G(f"/exposures?limit=500&after={ids[-i%len(ids)]}/zz") for i in range(2, 52)],
        "exposures one deployment": lambda r: [G(f"/exposures?deployment_id={ids[i]}&limit=500") for i in range(50)],
        "deployment": lambda r: [G(f"/deployments/{ids[i]}") for i in range(50)],
        "scans": lambda r: [P(f"/deployments/{ids[i + r * 50 % 250]}/scans", w.scanner, {"day": day, "packages": [{**w.named(p), "version": v} for p, v in sorted((w.reported[ids[i + r * 50 % 250]] or {}).items())]}) for i in range(50)],
        "advisories": lambda r: [P("/advisories", w.feed, {"advisory_id": f"L{r}-{i}", **w.named(next(iter(w.releases))), "ranges": [{"introduced": None, "fixed": None}], "severity": 1, "likelihood": 1, "day": day}) for i in range(8)] + [G("/summary")] * 42,
        "freezes": lambda r: [P("/freezes", ops, {"deployment_id": ids[i], "from": day + 400, "until": day + 401, "day": day}) for i in range(50)],
        "exposures of one ecosystem": lambda r: [G("/exposures?limit=500&ecosystem=" + ("plain", "wren", "heron", "crane")[i % 4]) for i in range(50)],
        "dashboard page": lambda r: [(("GET", "/dashboard"), {})] * 50,
        "changes": lambda r: [P(f"/deployments/{ids[i]}/changes", ops, {"day": day, "criticality": 3}) for i in range(50)],
        "50 plans at once (one a day)": lambda r: [P("/plans", ops, {"day": day + 1 + r, "slots": 1000})] + [P("/plans", ops, {"day": day + 1 + r, "slots": 36}) for _ in range(9)] + [G("/exposures?limit=500")] * 20 + [G("/summary")] * 20,
        "export": lambda r: [G("/_test/export")], "export x10 with 40 reads": lambda r: [G("/_test/export")] * 10 + [G("/summary")] * 40}.items():
        if label.startswith("50 plans"):     # only one wins; the 409s are the rule
            ts = [a for r in range(6) for a in s.burst(calls(r))]; ok = all(a[0] in (200, 201, 409) for a in ts)
            print(f"  {label:34} n={len(ts)} max={max(a[2] for a in ts)*1e3:.0f} ms statuses ok={ok}", flush=True)
        else: latency(s, ops, calls, label)
    from threading import Thread
    base = s.raw("GET", "/summary", ops)[1]["day"]; out = [None] * 50
    def ask(i): out[i] = s.raw("POST", "/plans", ops, f"fifty{i}", {"day": base + 1 + i, "slots": 36}, timeout=60)
    ts = [Thread(target=ask, args=(i,)) for i in range(50)]
    for t in ts: t.start(); time.sleep(0.0005)
    for t in ts: t.join()
    print(f"  50 plans for 50 days in flight      slowest {max(a[2] for a in out)*1e3:.0f} ms, answered 201: {sum(a[0] == 201 for a in out)}", flush=True)
    if hasattr(w, "allowed"):       # rules 3 and 4 on every plan of the burst
        wrong = []
        for a in out:
            p, done = a[1]["plan"], set(); w.day = p["day"]
            try:
                for u in p["upgrades"]: w.allowed(u, done)
                c = w.cost(p["upgrades"])
                if c > 36: wrong.append("too many")
                if c < 36:
                    wrong += [(p["day"], d, x) for d, x, e in w.pairs() if (d, e["package"]) not in done and w.windowed(d) and w.closers(x, e)][:1]
            except W.WorldError as e: wrong.append(str(e))
        print(f"  rules 3 and 4 in the burst: {len(wrong)} broken {wrong[:2]}; log lines now {len(s.logs())}")
    t = time.monotonic(); doc = s.raw("GET", "/_test/export", timeout=30); print(f"  export {len(json.dumps(doc[1]))/1e6:.1f} MB {doc[2]*1e3:.0f} ms")
    a = s.raw("POST", "/_test/import", body=doc[1], timeout=60); print(f"  import {a[0]} {a[2]:.2f} s"); s.kill(); print(f"  boot after kill {s.start():.2f} s")
    print("  same summary after restart:", s.raw("GET", "/summary", ops)[1])

if mode == "loss":
    shares = []
    for seed in map(int, rest):
        q = W.make_quarter(seed); a, b = play(q, ["PLANNER=starting"]), play(q)
        shares.append(1 - b[0].result.loss / a[0].result.loss)
        print(f"seed {seed}: starting {a[0].result.loss} service {b[0].result.loss} removed {shares[-1]:.1%}; slowest request {b[1].slowest*1e3:.0f} ms; plan median {statistics.median(b[3])*1e3:.0f} max {max(b[3])*1e3:.0f} ms; log lines {len(b[0].printed)} {b[0].printed[:1]}", flush=True)
    print(f"mean share removed {statistics.mean(shares):.1%}, lowest {min(shares):.1%}")
elif mode == "volume":
    w, h, s, plans = play(W.make_quarter(int(rest[0]), **W.largest()), keep=True)
    try:
        print(f"largest quarter: {h.calls} requests answered, slowest {h.slowest*1e3:.0f} ms, plan median {statistics.median(plans)*1e3:.0f} max {max(plans)*1e3:.0f} ms, audit passed; open {len(w.pairs())}; log lines {len(w.printed)} {w.printed[:1]}")
        load(s, w)
    finally: s.rm()
elif mode == "upgrade":      # a stage-1 quarter that moves into stage 2 half way: rest = seed, image1
    one = Svc(rest[1], f"reviewer-q2-{port}-one", port + 100); two = Svc(image, f"reviewer-q2-{port}", port)
    try:
        q = W1.make_quarter(int(rest[0]), **(W1.largest() if "largest" in rest else {})); h = W1.Http(f"http://127.0.0.1:{port + 100}"); w = W1.World(q, h); sent = []; post = h.post
        def keep(path, tok, body, key):
            a = post(path, tok, body, key); sent.append((path, tok, body, key, a)); return a
        h.post = keep
        for _ in range(len(q["days"]) // 2): w.step()
        half = w.result.loss; e = one.raw("GET", "/_test/export"); assert e[0] == 200
        a = two.raw("POST", "/_test/import", body=e[1], timeout=60); print(f"import of the stage-1 document: {a[0]} in {a[2]:.2f} s, {len(json.dumps(e[1])) / 1e6:.1f} MB")
        assert a[0] == 204, a
        h2 = W1.Http(f"http://127.0.0.1:{port}"); w.service = h2; now = {}
        for old, new in w.renamed.items(): now[old] = new
        wrong = []
        for path, tok, body, key, first in sent[:: max(1, len(sent) // 3000)]:
            while tok in now: tok = now[tok]
            again = h2.post(path, tok, body, key)
            if again != first: wrong.append((path, body, first, again))
        print(f"{len(sent[:: max(1, len(sent) // 3000)])} stage-1 requests repeated, {len(wrong)} answered differently {str(wrong[:1])[:400]}")
        w.compare(); two.restart(); h2.reconnect()
        for d in range(len(q["days"]) // 2, len(q["days"])): w.step()
        W1.audit(w); print(f"rest of the quarter: audit passed, loss {w.result.loss}, log {two.logs()[:2]}, slowest {h2.slowest * 1e3:.0f} ms")
        h3 = W1.Http(f"http://127.0.0.1:{port + 100}"); one.raw("POST", "/_test/reset", body=q["reset"]); w = W1.World(q, h3); w.play(); print(f"the same quarter on stage 1 alone: {w.result.loss}")
        assert not wrong
    finally: one.rm(); two.rm()
