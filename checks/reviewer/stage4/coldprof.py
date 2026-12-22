"""Which of the two makes the full plan slow: the distance from the last scan, or the plans made before it?"""
import sys, time, os, json
from pathlib import Path
from threading import Thread
prof = "prof" in sys.argv; sys.argv = sys.argv[:3]; src = Path(__file__).with_name("heavy4.py").read_text()
head = src[:src.index("    for i in range(1):")].replace("DAYS = int(sys.argv[3]) if len(sys.argv) > 3 else 180", "DAYS = 4")
exec(head + '''
    text = s.raw("GET", "/_test/export")[1]; n = [0]
    def load(): assert s.raw("POST", "/_test/import", body=text, timeout=60)[0] == 204; time.sleep(1)
    def plan(day, slots=36): n[0] += 1; a = s.raw("POST", "/plans", "o", f"c{n[0]}", {"day": day, "slots": slots}, timeout=30, later=True); return round(a[2] * 1e3)
    def burst(first):
        ts = [Thread(target=plan, args=(first + i,)) for i in range(50)]
        for t in ts: t.start(); time.sleep(0.0005)
        for t in ts: t.join()
        time.sleep(1.2)
    r = {"day 4, nothing before": [], "day 54, nothing before": [], "day 54, 50 one by one before": [], "day 54, a burst of 50 before": [], "and day 55": []}; k = list(r)
    for _ in range(2 if prof else 5):
        if not prof:
            load(); r[k[0]].append(plan(4)); load(); r[k[1]].append(plan(54)); load(); [plan(4 + i) for i in range(50)]; r[k[2]].append(plan(54))
        load(); burst(4); r[k[3]].append(plan(54)); r[k[4]].append(plan(55))
    for a, b in r.items(): print(f"{a:32} {b} ms")
    print("load", round(os.getloadavg()[0], 1), [l[:130] for l in s.logs() if "no answer" in l][-3:])
    s.proc.terminate(); s.proc.wait(); s.start()
finally: s.rm()
''')
