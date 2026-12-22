import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "starfield-buildathon-2026/challenges/exposure/test"))
import world_3 as W
def run(svc, seed, twin, days=45):
    """A default-size quarter in which every plan is asked through `twin`."""
    h = W.Http(f"http://127.0.0.1:{svc.port}"); w = W.World(W.make_quarter(seed, days=days), h); post = h.post
    def through(path, tok, body, key):
        if path != "/plans": return post(path, tok, body, key)
        x = twin(tok, key, body); return x[0], x[1]
    h.post = through
    w.play(); W.audit(w)
