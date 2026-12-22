"""orders from the text against world_2's and, when given, the service's src/versions (by node)."""
import json, random, subprocess, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "starfield-buildathon-2026/challenges/exposure/test"))
import world_2 as W, order as O
r = random.Random(int(sys.argv[2]) if len(sys.argv) > 2 else 1); cases, texts = [], []
for eco in O.ECOS:
    pool = [v for v in (O.make(eco, r) for _ in range(3000))]
    for v in pool + [O.spoil(O.make(eco, r), r) for _ in range(5000)]:
        ok = O.valid(eco, v)
        try: W.order(eco, v); w = True
        except ValueError: w = False
        assert ok == w, (eco, v, ok, w)
        texts.append((eco, v, ok))
    good = [v for v in pool if O.valid(eco, v)]
    eq = 0
    for _ in range(40000):
        a = r.choice(good); b = O.respell(eco, a, r) if r.random() < .15 else r.choice(good)
        c = O.cmp(eco, a, b); x, y = W.order(eco, a), W.order(eco, b)
        assert c == (x > y) - (x < y), (eco, a, b, c)
        assert c == -O.cmp(eco, b, a)
        eq += c == 0 and a != b; cases.append((eco, a, b, c))
    print(eco, "valid", sum(1 for e, _, k in texts if e == eco and k), "invalid", sum(1 for e, _, k in texts if e == eco and not k), "equal but written differently", eq)
if len(sys.argv) > 1:
    js = """import {readFileSync} from 'node:fs'; const v = await import(process.argv[2]); const {cases, texts} = JSON.parse(readFileSync(0,'utf8')); let bad=0;
for (const [e,a,b,c] of cases) { const g = Math.sign(v.compareVersions(e,a,b)); if (g !== c && bad++ < 5) console.log('ORDER', e, a, b, 'want', c, 'got', g); }
for (const [e,t,ok] of texts) { if ((v.parseVersion(e,t) !== null) !== ok && bad++ < 10) console.log('TEXT', e, JSON.stringify(t), 'want', ok); }
console.log(cases.length, 'pairs and', texts.length, 'texts,', bad, 'wrong');"""
    Path("/tmp/rev-order.mjs").write_text(js)
    p = subprocess.run(["node", "/tmp/rev-order.mjs", str(Path(sys.argv[1]).resolve())], input=json.dumps({"cases": cases, "texts": texts}), capture_output=True, text=True); print(p.stdout, p.stderr[:800])
