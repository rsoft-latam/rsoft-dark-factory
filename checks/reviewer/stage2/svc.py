"""Container control and raw HTTP for the reviewer's checks (stdlib + httpx)."""
import http.client, json, subprocess, time, urllib.parse
from threading import Barrier, Thread

def sh(*a, check=True):
    p = subprocess.run(a, capture_output=True, text=True)
    if check and p.returncode:
        raise RuntimeError(f"{a}: {p.stderr}")
    return p.stdout.strip()

class Svc:
    def __init__(self, image, name, port, env=(), limits=True):
        self.image, self.name, self.port = image, name, port
        self.host = image[5:] if image.startswith("host:") else None   # early signal only: no container
        if self.host:
            import os, tempfile
            self.env = {**os.environ, "PORT": str(port), "DATA_DIR": tempfile.mkdtemp(prefix="rev-"), **dict(e.split("=") for e in env)}
            self.start()
            return
        sh("docker", "rm", "-f", name, check=False)
        args = ["docker", "run", "-d", "--name", name, "-e", "PORT=8080", "-p", f"127.0.0.1:{port}:8080"]
        import os
        if limits: args += ["--cpus", os.environ.get("REV_CPUS", "2"), "--memory", "3g"]
        for e in env: args += ["-e", e]
        sh(*args, image)
        self.boot = self.healthy()

    def healthy(self, limit=60):
        t = time.monotonic()
        while time.monotonic() - t < limit:
            try:
                if self.raw("GET", "/health", timeout=2)[0] == 200:
                    return time.monotonic() - t
            except OSError: pass
            except http.client.HTTPException: pass
            time.sleep(0.05)
        raise RuntimeError("not healthy: " + sh("docker", "logs", "--tail", "40", self.name, check=False))

    def logs(self):
        """What the service printed, without its greeting at each start."""
        if self.host: text = open(f"/tmp/rev-{self.port}.log").read()
        else:
            p = subprocess.run(["docker", "logs", self.name], capture_output=True, text=True); text = p.stdout + p.stderr
        return [l for l in text.splitlines() if l and not l.startswith("listening")]

    def kill(self):
        if getattr(self, "kept", None): self.kept.close(); self.kept = None
        if self.host:
            self.proc.kill(); self.proc.wait(); return
        sh("docker", "kill", "-s", "KILL", self.name)

    def start(self):
        if self.host:
            self.proc = subprocess.Popen(["node", self.host + "/src/main.ts"], env=self.env, stdout=open(f"/tmp/rev-{self.port}.log", "a"), stderr=subprocess.STDOUT)
            return self.healthy()
        sh("docker", "start", self.name)
        return self.healthy()

    def restart(self):
        self.kill()
        return self.start()

    def rm(self):
        if self.host:
            self.kill(); return
        sh("docker", "rm", "-f", self.name, check=False)

    def raw(self, method, path, token=None, key=None, body=None, data=None, timeout=10, headers=None, keep=False, later=False):
        """Every request on its own new connection. -> (status, parsed json or None, seconds)"""
        h = dict(headers or {})
        if token is not None: h["Authorization"] = "Bearer " + token
        if key is not None: h["Idempotency-Key"] = key
        if body is not None: data = json.dumps(body).encode()
        if data is not None: h.setdefault("Content-Type", "application/json")
        if keep:   # many sequential requests on one connection, or this machine runs out of ports
            c = self.kept = getattr(self, "kept", None) or http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        else: c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        t = time.monotonic()
        try:
            c.request(method, path, body=data, headers=h)
            r = c.getresponse(); text = r.read()
        except BaseException:
            c.close(); self.kept = None; raise
        finally:
            if not keep: c.close()
        took = time.monotonic() - t
        if later: return r.status, text, took      # the caller parses, so that parsing delays no other thread
        try: parsed = json.loads(text) if text else None
        except ValueError: parsed = {"not json": text[:200].decode("latin1")}
        return r.status, parsed, took

    def burst(self, calls):
        """calls: list of kwargs tuples for raw(), released together, each on a new connection."""
        out, gate = [None] * len(calls), Barrier(len(calls))
        def one(i):
            gate.wait()
            try: out[i] = self.raw(*calls[i][0], **calls[i][1])
            except Exception as e: out[i] = (0, repr(e), 99.0)
        ts = [Thread(target=one, args=(i,)) for i in range(len(calls))]
        for t in ts: t.start()
        for t in ts: t.join()
        return out

def code(ans):
    b = ans[1]
    return b["error"]["code"] if isinstance(b, dict) and isinstance(b.get("error"), dict) and \
        isinstance(b["error"].get("message"), str) and set(b) == {"error"} else None

def q(**kw):
    return "?" + urllib.parse.urlencode(kw)
