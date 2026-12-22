"""50 plans for 50 days in flight, first thing after a kill and start, and again warm; five times each.
Usage: burst.py <image> <port> dense|quarter [seed]"""
import os, sys, time
from pathlib import Path
from threading import Thread
sys.argv, args = [sys.argv[0], sys.argv[1], sys.argv[2]], sys.argv[3:]
src = Path(__file__).with_name("heavy4.py").read_text()
sys.path.insert(1, str(Path(__file__).resolve().parents[1] / "stage1"))
def rounds(s, ops, n=5):
    k = [0]; late = [0]; size = [0]
    def burst():
        k[0] += 1; base = s.raw("GET", "/summary", ops)[1]["day"]; out = [None] * 50
        def ask(i): out[i] = s.raw("POST", "/plans", ops, f"b{k[0]}-{i}", {"day": base + 1 + i, "slots": 36}, timeout=30, later=True)
        ts = [Thread(target=ask, args=(i,)) for i in range(50)]
        for t in ts: t.start(); time.sleep(0.0005)
        for t in ts: t.join()
        size[0] = max(size[0], *(len(a[1]) for a in out)); out = [(a[0], __import__("json").loads(a[1]), a[2]) for a in out]
        stale = [a for a in out if a[0] == 409 and a[1]["error"]["code"] == "stale_time"]   # two of my threads overtook each other
        assert sum(a[0] == 201 for a in out) + len(stale) == 50 and len(stale) < 20, [a[:2] for a in out if a[0] != 201][:3]; late[0] += len(stale)
        return max(a[2] for a in out) * 1e3, min(a[2] for a in out) * 1e3
    cold, warm = [], []
    for _ in range(n):
        s.restart(); cold.append(burst()[0]); time.sleep(.5); warm.append(burst()[0]); time.sleep(.5); warm.append(burst()[0])
    print(f"{args[0]}: first after a start {[round(x) for x in cold]} ms; warm {[round(x) for x in warm]} ms; largest answer {size[0]/1e6:.2f} MB; refused as stale {late[0]} of {50 * len(cold + warm)}; load {os.getloadavg()[0]:.1f}; quick plans {sum('quick planner' in l for l in s.logs())}", flush=True)
if args[0] == "dense":
    head = src[:src.index("    for i in range(3):")].replace("DAYS = int(sys.argv[3]) if len(sys.argv) > 3 else 180", "DAYS = 4")
    exec(head + "    rounds(s, 'o')\nfinally: s.rm()\n")
else:
    sys.argv = ["quarters4.py", sys.argv[1], sys.argv[2], "none"]
    q = Path(__file__).with_name("quarters4.py").read_text(); exec(q[:q.index('if mode == "loss"')])
    w, h, s, plans = play(W.make_quarter(int(args[1]), **W.largest()), keep=True)
    try: print(f"largest quarter: slowest {h.slowest*1e3:.0f} ms, plans median {sorted(plans)[90]*1e3:.0f} max {max(plans)*1e3:.0f} ms, open {len(w.pairs())}, log {len(w.printed)}", flush=True); rounds(s, w.ops)
    finally: s.rm()
