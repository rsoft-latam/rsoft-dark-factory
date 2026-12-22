"""Version texts and orders of stage 2, written from the specification as comparators."""
import functools, re
ECOS = ("plain", "wren", "heron", "crane")
NUM = r"(?:0|[1-9][0-9]{0,8})"
CORE = re.compile(rf"{NUM}\.{NUM}\.{NUM}", re.A)
HER = re.compile(rf"(?:(?P<e>{NUM})!)?(?P<r>{NUM}(?:\.{NUM}){{0,4}})(?:(?P<k>a|b|rc|\.post|\.dev)(?P<n>{NUM}))?", re.A)
IDENT = re.compile(r"[0-9A-Za-z-]+", re.A)
PART = re.compile(r"[0-9A-Za-z.+~]+", re.A)
KINDS = [".dev", "a", "b", "rc", None, ".post"]
def sign(a, b): return (a > b) - (a < b)

def wren_split(t):
    rest, plus, build = t.partition("+")
    core, dash, pre = rest.partition("-")
    if not CORE.fullmatch(core): return None
    if plus and not all(IDENT.fullmatch(x) for x in build.split(".")): return None
    if dash:
        ids = pre.split(".")
        if not all(IDENT.fullmatch(x) for x in ids): return None
        if any(re.fullmatch(r"[0-9]+", x) and not re.fullmatch(NUM, x) for x in ids): return None
        return core, ids
    return core, None

def crane_split(t):
    e, r = "0", "0"
    if ":" in t:
        e, _, t = t.partition(":")
        if not re.fullmatch(NUM, e): return None
    if "-" in t:
        t, _, r = t.partition("-")
    if not PART.fullmatch(t) or not PART.fullmatch(r) or t[0] not in "0123456789": return None
    if re.search(r"[0-9]{10}", t) or re.search(r"[0-9]{10}", r): return None
    return int(e), t, r

def valid(eco, t):
    if not isinstance(t, str) or not 1 <= len(t) <= 64: return False
    if eco == "plain": return bool(CORE.fullmatch(t))
    if eco == "wren": return wren_split(t) is not None
    if eco == "heron": return bool(HER.fullmatch(t))
    return crane_split(t) is not None

def core_cmp(a, b): return sign([int(x) for x in a.split(".")], [int(x) for x in b.split(".")])

def wren(a, b):
    (ca, pa), (cb, pb) = wren_split(a), wren_split(b)
    c = core_cmp(ca, cb)
    if c: return c
    if pa is None or pb is None: return (pa is None) - (pb is None)
    for x, y in zip(pa, pb):
        dx, dy = x.isdigit(), y.isdigit()
        if dx and dy: c = sign(int(x), int(y))
        elif dx or dy: c = 1 if dx else -1          # numeric is NEWER than alphanumeric here
        else: c = sign(x, y)
        if c: return c
    return sign(len(pa), len(pb))

def heron(a, b):
    x, y = HER.fullmatch(a), HER.fullmatch(b)
    c = sign(int(x["e"] or 0), int(y["e"] or 0))
    if c: return c
    ra, rb = ([int(n) for n in m["r"].split(".")] for m in (x, y))
    for i in range(5):
        c = sign(ra[i] if i < len(ra) else 0, rb[i] if i < len(rb) else 0)
        if c: return c
    return sign(KINDS.index(x["k"]), KINDS.index(y["k"])) or sign(int(x["n"] or 0), int(y["n"] or 0))

def char_class(s, i):
    if i >= len(s): return (1, "")
    c = s[i]
    return {"~": (0, ""), ".": (3, ""), "+": (4, "")}.get(c) or (2, c)

def part(a, b):
    i = j = 0
    while i < len(a) or j < len(b):
        si = i
        while i < len(a) and not a[i].isdigit(): i += 1
        sj = j
        while j < len(b) and not b[j].isdigit(): j += 1
        x, y = a[si:i], b[sj:j]
        for k in range(max(len(x), len(y))):
            c = sign(char_class(x, k), char_class(y, k))
            if c: return c
        si = i
        while i < len(a) and a[i].isdigit(): i += 1
        sj = j
        while j < len(b) and b[j].isdigit(): j += 1
        c = sign(int(a[si:i] or 0), int(b[sj:j] or 0))
        if c: return c
    return 0

def crane(a, b):
    (ea, ua, ra), (eb, ub, rb) = crane_split(a), crane_split(b)
    return sign(ea, eb) or part(ua, ub) or part(ra, rb)

@functools.lru_cache(maxsize=None)
def cmp(eco, a, b): return {"plain": core_cmp, "wren": wren, "heron": heron, "crane": crane}[eco](a, b)
def inside(eco, v, ranges):
    return any((r["introduced"] is None or cmp(eco, v, r["introduced"]) >= 0) and (r["fixed"] is None or cmp(eco, v, r["fixed"]) < 0) for r in ranges)

# ---- generators: small alphabets, so that equal and nearly equal versions are common
def num(r): return str(r.choice([0, 0, 1, 1, 2, 9, 10, 999999999]))
def make(eco, r):
    if eco == "plain": return ".".join(num(r) for _ in range(3))
    if eco == "wren":
        t = ".".join(r.choice("011") for _ in range(3))
        ident = lambda: r.choice(["0", "1", "2", "10", "a", "A", "-", "a1", "1a", "0a", "rc", "00a", "--", "Z", "z"])
        if r.random() < .7: t += "-" + ".".join(ident() for _ in range(r.randint(1, 3)))
        if r.random() < .25: t += "+" + ".".join(r.choice(["00", "01", "a", "-", "9" * 12]) for _ in range(r.randint(1, 2)))
        return t
    if eco == "heron":
        t = ".".join(r.choice(["0", "0", "1", "1", "10"]) for _ in range(r.randint(1, 5)))
        if r.random() < .3: t = r.choice(["0", "1"]) + "!" + t
        if r.random() < .6: t += r.choice(["a", "b", "rc", ".post", ".dev"]) + r.choice(["0", "1", "2", "10"])
        return t
    bit = lambda n: "".join(r.choice("0011a~.+Zz9") for _ in range(n))
    t = r.choice("01") + bit(r.randint(0, 5))
    if r.random() < .3: t = r.choice(["0", "1"]) + ":" + t
    if r.random() < .4: t += "-" + bit(r.randint(1, 3))
    return t
def respell(eco, t, r):
    """Another text of the same version, when there is an easy one."""
    if eco == "wren": u = t.split("+")[0] + r.choice(["", "+x", "+1.y"])
    elif eco == "heron":
        m = HER.fullmatch(t); rel = m["r"]
        if rel.count(".") < 4 and r.random() < .6: rel += ".0"
        u = (f"{m['e']}!" if m["e"] else r.choice(["", "0!"])) + rel + (m["k"] or "") + (m["n"] or "")
    elif eco == "crane":
        e, up, rev = crane_split(t); u = (f"{e}:" if e or r.random() < .5 else "") + up + (f"-{rev}" if ("-" in t) or r.random() < .5 else "")
    else: u = t
    return u if valid(eco, u) else t
def spoil(t, r):
    i = r.randint(0, len(t))
    return r.choice([t[:i] + r.choice("0.-+~!: avé\n٣_") + t[i:], t[:i] + t[i + 1:], t + "\n", " " + t, t + "." + "1" * 10, t + "0" * 60, "", "v" + t])
