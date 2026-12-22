"""Bursts of reads of the past, 50 in flight, each on its own new connection, first thing after a start and warm."""
import json, time
from threading import Thread
def past_bursts(s, ops, lo, hi, ids, label, restart=True, plans=True):
    n = [0]
    days = [lo + round(i * (hi - lo) / 49) for i in range(50)]
    def burst(calls):
        out = [None] * len(calls)
        def go(i): m, p, kw = calls[i]; out[i] = s.raw(m, p, token=ops, timeout=60, later=True, **kw)
        ts = [Thread(target=go, args=(i,)) for i in range(len(calls))]; [t.start() for t in ts]; [t.join() for t in ts]
        return max(a[2] for a in out) * 1e3, sorted({a[0] for a in out})
    g = lambda p: ("GET", p, {})
    kinds = {
        "exposures, 50 days": lambda: [g(f"/exposures?limit=500&as_of={d}") for d in days],
        "exposures last page, 50 days": lambda: [g(f"/exposures?limit=500&as_of={d}&after={ids[-2]}/zz") for d in days],
        "exposures of an ecosystem, 50 days": lambda: [g(f"/exposures?limit=500&as_of={d}&ecosystem=heron") for d in days],
        "summary, 50 days": lambda: [g(f"/summary?as_of={d}") for d in days],
        "deployments, 50 days": lambda: [g(f"/deployments/{ids[i]}?as_of={d}") for i, d in enumerate(days)],
        "all three, 50 days": lambda: [g([f"/exposures?limit=500&as_of={d}", f"/summary?as_of={d}", f"/deployments/{ids[i]}?as_of={d}"][i % 3]) for i, d in enumerate(days)]}
    if plans:
        def mixed():
            n[0] += 1; base = json.loads(s.raw("GET", "/summary", ops, later=True)[1])["day"]
            return [("POST", "/plans", {"key": f"pb{n[0]}-{i}", "body": {"day": base + 1 + i // 2, "slots": 36}}) if i % 2 else g(f"/{'summary' if i % 4 else 'exposures'}?as_of={days[i]}") for i in range(50)]
        kinds["25 past reads with 25 plans"] = mixed
    for k, make in kinds.items():
        line = []
        for r in range(2):
            if restart: s.restart()
            line.append(burst(make())); line.append(burst(make()))
        print(f"  {label}: {k:36} first {[round(x[0]) for x in line[::2]]} ms, again {[round(x[0]) for x in line[1::2]]} ms, statuses {sorted({c for x in line for c in x[1]})}{'  OVER 1 s' if max(x[0] for x in line) > 1000 else ''}", flush=True)
