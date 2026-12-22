"""A plan may depend only on the state: before a plan, the state is exported into a second instance with nothing
kept in memory, and both must give the same upgrades. Usage: stale.py <image> <port> fuzz <seed> | quarter <seed>"""
import json, random, sys
from pathlib import Path
[sys.path.append(str(Path(__file__).resolve().parents[1] / d)) for d in ("stage3", "stage2", "stage1")]
from svc import Svc
image, port, mode, seed = sys.argv[1], int(sys.argv[2]), sys.argv[3], int(sys.argv[4])
a = Svc(image, f"reviewer-stale4-{port}", port); b = Svc(image, f"reviewer-stale4-{port+1}", port + 1)
done = differ = nonempty = 0
def twin(tok, key, body):
    """Ask the fresh copy first, then the service; returns the service's answer."""
    global done, differ, nonempty
    doc = a.raw("GET", "/_test/export", keep=True)[1]
    assert b.raw("POST", "/_test/import", body=doc, keep=True)[0] == 204
    y = b.raw("POST", "/plans", tok, key + "", body, keep=True); x = a.raw("POST", "/plans", tok, key, body, keep=True)
    done += 1; nonempty += x[0] == 201 and bool(x[1]["plan"]["upgrades"])
    if x[:2] != y[:2]:
        differ += 1
        if differ <= 2: print("DIFFERS", body, "\n kept ", str(x[:2])[:500], "\n fresh", str(y[:2])[:500], flush=True)
    return x
try:
    if mode == "fuzz":
        import fuzz4 as fuzz
        for sd in range(seed, seed + 5):
            f = fuzz.Fuzz4(a, sd, False, fuzz.Model4); send = f.send
            f.send = lambda r: twin(r[3], r[4], r[5]) if r[1] == "/plans" and r[4] and r[4].startswith("k") and isinstance(r[5], dict) else send(r)
            for i in range(1000): f.step()
            # the same ids again after a reset: nothing of the old fleet may remain
    else:
        import quarters_lib4 as Q
        Q.run(a, seed, twin)
    print(f"{done} plans asked twice, {nonempty} with upgrades, {differ} differ")
finally: a.rm(); b.rm()
sys.exit(bool(differ))
