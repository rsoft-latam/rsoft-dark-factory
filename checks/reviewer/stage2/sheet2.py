import sys, base64, pathlib
from playwright.sync_api import sync_playwright
d=pathlib.Path(sys.argv[1])
with sync_playwright() as pw:
    b=pw.chromium.launch(); p=b.new_page(viewport={"width":1800,"height":620})
    names=["wide-12-urgent-loading.png","wide-11-urgent-failed.png","wide-05-filtered.png","narrow-12-urgent-loading.png"]
    p.set_content("<body style='margin:0;display:flex;gap:8px;background:#f0f'>"+"".join(f"<div style='height:620px;overflow:hidden;width:{270 if n[0]=='n' else 500}px'><img style='width:100%' src='data:image/png;base64,{base64.b64encode((d/n).read_bytes()).decode()}'></div>" for n in names)); p.wait_for_timeout(300); p.screenshot(path=str(d/"s4.png")); b.close()
