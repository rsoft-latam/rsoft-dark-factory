"""Where a burst of 50 plans loses its time: five-day dense state, export; then import + burst or burst alone, with the
container's counters around it. Usage: whyburst.py <image> <port> [rounds=12]"""
import sys, time, os, json, subprocess, statistics as st
from pathlib import Path
from threading import Thread
R = int(sys.argv[3]) if len(sys.argv) > 3 else 12; sys.argv = sys.argv[:3]
src = Path(__file__).with_name("heavy4.py").read_text()
sys.path.insert(1, str(Path(__file__).resolve().parents[1] / "stage1"))
head = src[:src.index("    for i in range(1):")].replace("DAYS = int(sys.argv[3]) if len(sys.argv) > 3 else 180", "DAYS = 4")
def counters(s):
    t = subprocess.run(["docker", "exec", s.name, "sh", "-c", "cat /sys/fs/cgroup/cpu.stat /sys/fs/cgroup/memory.stat; echo; cat /proc/1/schedstat; grep -E 'pswpin|allocstall_normal' /proc/vmstat; grep some /sys/fs/cgroup/cpu.pressure /sys/fs/cgroup/memory.pressure | sed 's/.*total=/total=/'"], capture_output=True, text=True).stdout
    d = {}; tot = []
    for l in t.splitlines():
        p = l.split()
        if l.startswith("total="): tot.append(int(l[6:]))
        elif len(p) == 2: d[p[0]] = int(p[1])
        elif len(p) == 3 and p[0].isdigit(): d["run_ns"], d["wait_ns"] = int(p[0]), int(p[1])
    d["cpu_press"], d["mem_press"] = (tot + [0, 0])[:2]; return d
def burst(s, tag):
    base = s.raw("GET", "/summary", "o")[1]["day"]; out = [None] * 50; a = counters(s); t0 = time.monotonic(); done = [0] * 50
    def ask(i): out[i] = s.raw("POST", "/plans", "o", f"{tag}-{i}", {"day": base + 1 + i, "slots": 36}, timeout=30, later=True); done[i] = time.monotonic() - t0
    ts = [Thread(target=ask, args=(i,)) for i in range(50)]
    for t in ts: t.start(); time.sleep(0.0005)
    for t in ts: t.join()
    b = counters(s); g = lambda k: b.get(k, 0) - a.get(k, 0); f = sorted(done); gaps = max((y - x, x) for x, y in zip([0] + f, f))
    assert all(x[0] in (201, 409) for x in out)
    print(int(time.time()), f"{tag:>9}: worst {max(x[2] for x in out)*1e3:5.0f} ms, first answer {f[0]*1e3:4.0f}, longest silence {gaps[0]*1e3:4.0f} at {gaps[1]*1e3:4.0f}; throttled {g('nr_throttled')}x {g('throttled_usec')/1e3:.0f} ms, cpu {g('usage_usec')/1e3:.0f} ms, waited for a cpu {g('wait_ns')/1e6:.0f} ms, major faults {g('pgmajfault')}, vm swap-ins {g('pswpin')}, memory stall {g('mem_press')/1e3:.0f} ms", flush=True)
    return max(x[2] for x in out) * 1e3
exec(head + '''
    text = json.dumps(s.raw("GET", "/_test/export")[1]).encode(); r = {"import": [], "alone": []}
    for k in range(R):
        a = s.raw("POST", "/_test/import", None, None, None, raw=text, timeout=60) if IMPORT_RAW else s.raw("POST", "/_test/import", body=json.loads(text), timeout=60); assert a[0] == 204, a[:2]
        r["import"].append(burst(s, f"import{k}")); time.sleep(1.5); r["alone"].append(burst(s, f"alone{k}"))
    for k, v in r.items(): print(k, "median", round(st.median(v)), "worst", round(max(v)), "over 1 s", sum(x > 1000 for x in v), "of", len(v))
    open('why.log','w').write(chr(10).join(s.logs())); print("load", os.getloadavg()[0], "log", len(s.logs()), [l for l in s.logs() if "no answer" in l or "starting policy" in l][:5])
finally: s.rm()
'''.replace("IMPORT_RAW", "False"))
