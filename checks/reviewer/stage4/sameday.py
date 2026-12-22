"""One plan at a time in the dense state, at growing distance from the last scan: how long the full planner takes."""
import sys, time, os, re
from pathlib import Path
sys.argv = sys.argv[:3]; src = Path(__file__).with_name("heavy4.py").read_text()
head = src[:src.index("    for i in range(1):")].replace("DAYS = int(sys.argv[3]) if len(sys.argv) > 3 else 180", "DAYS = 4")
exec(head + '''
    for slots in (36, 36):
        base = s.raw("GET", "/summary", "o")[1]["day"]; out = []
        for k in range(40):
            a = s.raw("POST", "/plans", "o", f"x{base}-{k}", {"day": base + 1 + k * 2, "slots": slots}, timeout=30); assert a[0] == 201; out.append((base + 1 + k * 2, round(a[2] * 1e3)))
        print("day:ms", " ".join(f"{d}:{m}" for d, m in out), flush=True)
    l = [int(re.search(r"after (\\d+) ms", x)[1]) for x in s.logs() if "no answer" in x]; print("limit hit", len(l), "gave up after", sorted(l)[-8:], "load", round(os.getloadavg()[0], 1))
finally: s.rm()
''')
