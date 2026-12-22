import sys, base64, pathlib
from playwright.sync_api import sync_playwright
d=pathlib.Path(sys.argv[1]); 
def make(pw, names, out, h, w):
    b=pw.chromium.launch(); p=b.new_page(viewport={"width":w,"height":h}); 
    p.set_content("<body style='margin:0;display:flex;gap:8px;background:#f0f'>"+"".join(f"<div style='height:{h}px;overflow:hidden;flex:1'><img style='width:100%' src='data:image/png;base64,{base64.b64encode((d/n).read_bytes()).decode()}'></div>" for n in names)); p.wait_for_timeout(300); p.screenshot(path=str(d/out)); b.close()
with sync_playwright() as pw:
    make(pw,["wide-01-arrive.png","wide-02-wrong-token.png","wide-03-loading.png"],"s1.png",420,1800)
    make(pw,["wide-06-wrong-after-good.png","wide-09-empty.png","wide-10-none-in-ecosystem.png"],"s2.png",480,1800)
    make(pw,["narrow-01-arrive.png","narrow-02-team-token.png","narrow-03-loading.png","narrow-08-unreachable.png","narrow-09-empty.png","narrow-10-none-in-ecosystem.png"],"s3.png",760,1900)
