"""Full quarters with the simulator and its audit, starting policy against the planner, plus latency at
full volume with 50 in flight, each request on a new connection.
Usage: quarters.py <image> <port> loss <seeds...> | volume <seed> | dense"""
import json, sys, time, statistics
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "starfield-buildathon-2026/challenges/exposure/test"))
import world_1 as W
from svc import Svc, code
image, port, mode, rest = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4:]

def play(q, env=(), keep=False):
    s = Svc(image, f"reviewer-q-{port}", port, env=env)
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
        "scans": lambda r: [P(f"/deployments/{ids[i + r * 50 % 250]}/scans", w.scanner, {"day": day, "packages": [{"package": p, "version": v} for p, v in sorted((w.reported[ids[i + r * 50 % 250]] or {}).items())]}) for i in range(50)],
        "advisories": lambda r: [P("/advisories", w.feed, {"advisory_id": f"L{r}-{i}", "package": next(iter(w.releases)), "ranges": [{"introduced": None, "fixed": None}], "severity": 1, "likelihood": 1, "day": day}) for i in range(8)] + [G("/summary")] * 42,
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
                if len(p["upgrades"]) > 36: wrong.append("too many")
                if len(p["upgrades"]) < 36:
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
else:   # dense: every deployment runs the same 30 packages, 600 advisories none of them fixed
    s = Svc(image, f"reviewer-q-{port}", port)
    try:
        q = W.make_quarter(1, **W.largest()); reset = q["reset"]; assert s.raw("POST", "/_test/reset", body=reset)[0] == 204
        class D: pass
        w = D(); w.ops, w.feed, w.scanner = reset["ops_token"], reset["feed_token"], reset["scanner_token"]; w.accepted = 0
        w.deployments = {d["deployment_id"]: d for d in reset["deployments"]}; names = [f"p{i:02}" for i in range(100)]; w.releases = {n: 1 for n in names}; w.advisories = {}
        k = 0
        for n in names:
            for i in range(30): k += 1; assert s.raw("POST", "/releases", w.feed, f"r{k}", {"package": n, "version": f"1.{i}.0", "day": 0}, keep=True)[0] == 201
        w.reported = {d: {n: "1.0.0" for n in names[:30]} for d in w.deployments}; worst = 0
        for d in w.deployments:
            a = s.raw("POST", f"/deployments/{d}/scans", w.scanner, f"s{d}", {"day": 0, "packages": [{"package": p, "version": v} for p, v in w.reported[d].items()]}, keep=True); assert a[0] == 200; worst = max(worst, a[2])
        for i in range(600):
            a = s.raw("POST", "/advisories", w.feed, f"a{i}", {"advisory_id": f"A{i}", "package": names[i % 30], "ranges": [{"introduced": None, "fixed": f"1.{1 + i % 29}.0"}], "severity": i % 101, "likelihood": 500, "day": 0}, keep=True); assert a[0] == 201, a; worst = max(worst, a[2]); w.advisories[f"A{i}"] = 1
        print(f"dense: {s.raw('GET', '/summary', w.ops)[1]['open_exposures']} open exposures; slowest scan or advisory while filling {worst*1e3:.0f} ms"); load(s, w)
    finally: s.rm()
