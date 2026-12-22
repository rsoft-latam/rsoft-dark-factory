"""Stage 4 bursts, 50 in flight on new connections: late scans 14 days back, pairs of as_of and known, an amendment
and a withdrawal that touch the whole fleet, and all of them mixed with plans. Five runs each, median and worst."""
import json, statistics, time
from threading import Thread
tag = [0]
def known_bursts(s, ops, scanner, feed, hi, ids, running, label, runs=5):
    g = lambda p: ("GET", p, ops, None, None); n = [0]; tag[0] += 1
    def key(): n[0] += 1; return f"kb{tag[0]}-{n[0]}"
    def burst(calls):
        out = [None] * len(calls)
        def go(i): m, p, t, k, b = calls[i]; out[i] = s.raw(m, p, token=t, key=k, body=b, timeout=60, later=True)
        ts = [Thread(target=go, args=(i,)) for i in range(len(calls))]
        for t in ts: t.start(); time.sleep(0.0004)
        for t in ts: t.join()
        return max(a[2] for a in out) * 1e3, {(a[0], json.loads(a[1])["error"]["code"] if a[0] >= 400 else "") for a in out}
    today = lambda: json.loads(s.raw("GET", "/summary", ops, later=True)[1])["day"]
    def late(i, day): d = ids[(i * 7 + n[0]) % len(ids)]; return ("POST", f"/deployments/{d}/scans", scanner, key(), {"day": max(0, day - 14 + i % 3), "packages": running[d][: len(running[d]) - i % 3]})
    pairs = [(round(i * hi / 49), min(hi, round(i * hi / 49) + (i * 37) % 60)) for i in range(50)]
    advisory = json.loads(s.raw("GET", "/exposures?limit=1", ops, later=True)[1])["exposures"]
    target = advisory[0] if advisory else None
    def plan(day, i): return ("POST", "/plans", ops, key(), {"day": day + 1 + i, "slots": 36})
    made = [0]
    def revise(i, day):
        """New advisories over a package many deployments run, amended and withdrawn at once."""
        made[0] += 1; a = f"KB{tag[0]}-{made[0]}"; v = {"introduced": None, "fixed": None}
        assert s.raw("POST", "/advisories", feed, key(), {"advisory_id": a, "ecosystem": target["ecosystem"], "package": target["package"], "ranges": [v], "severity": 60, "likelihood": 10, "day": day}, later=True)[0] == 201
        return a
    def revisions(day, plans):
        names = [revise(i, day) for i in range(10)]; calls = []
        for a in names: calls += [("POST", f"/advisories/{a}/amendments", feed, key(), {"day": day, "severity": 95}), ("POST", f"/advisories/{a}/withdrawal", feed, key(), {"day": day})]
        return calls + ([plan(day, i) for i in range(15)] if plans else []) + [g("/summary")] * (30 - 15 * plans)
    kinds = {
        "late scans, 14 days back": lambda d: [late(i, d) for i in range(50)],
        "exposures, 50 pairs as_of/known": lambda d: [g(f"/exposures?limit=500&as_of={a}&known={k}") for a, k in pairs],
        "summary, 50 pairs as_of/known": lambda d: [g(f"/summary?as_of={a}&known={k}") for a, k in pairs],
        "late scans and pairs mixed": lambda d: [late(i, d) if i % 2 else g(f"/{'summary' if i % 4 else 'exposures'}?as_of={pairs[i][0]}&known={pairs[i][1]}") for i in range(50)],
        "late scans, then past days": lambda d: [late(i, d) if i < 10 else g(f"/summary?as_of={max(0, d - i)}") for i in range(50)],
        "late scans and plans": lambda d: [plan(d, i // 2) if i % 2 else late(i, d) for i in range(50)],
        "amend and withdraw, fleet-wide": lambda d: revisions(d, 0), "the same with plans": lambda d: revisions(d, 1)}
    first = ["late scans and plans", "the same with plans", "late scans, 14 days back", "late scans and pairs mixed"]
    for k, make in sorted(kinds.items(), key=lambda kv: first.index(kv[0]) if kv[0] in first else 9):
        if not target and "withdraw" in k: continue
        t, codes = [], set()
        for r in range(runs):
            if r == 0: s.restart()
            x, c = burst(make(today())); t.append(x); codes |= c; time.sleep(.2)
        print(f"  {label}: {k:34} median {statistics.median(t):.0f} worst {max(t):.0f} first after a start {t[0]:.0f} ms, {sorted(codes)}{'  OVER 1 s' if max(t) > 1000 else ''}", flush=True)
