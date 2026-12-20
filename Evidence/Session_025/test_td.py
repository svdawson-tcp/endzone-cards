import json, re, subprocess, sys, time
from playwright.sync_api import sync_playwright
exec(open("test_games.py").read().split("results = []")[0].replace('srv = subprocess','srv = subprocess'))
js = open(SITE + "/js/games.js").read()
js = re.sub(r'd: \[\[1[34],.*?\]\] \}', 'd: [] }', js)  # no defenders: every run scores
assert js.count("d: [] }") == 2
out = {}
with sync_playwright() as p:
    br = p.chromium.launch(); ctx = br.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.route("**/functions/v1/game-day**", handler)
    pg.route("**/js/games.js*", lambda r, q: r.fulfill(status=200, content_type="application/javascript", body=js))
    pg.goto("http://localhost:8123/games.html#breakaway"); pg.wait_for_selector(".br-pl")
    pg.click(".br-pl >> nth=0"); pg.click("#br-go")
    t0 = time.time(); pg.wait_for_selector("#br-cash:not([hidden])", timeout=40000); out["rookie_secs"] = round(time.time() - t0, 1)
    pg.screenshot(path="/home/claude/gdtest/390_8_br_cash.png")
    def fin2(route, request):
        b = json.loads(request.post_data or "{}")
        if b.get("action") == "finish" and b.get("result") == "td":
            return route.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"}, body=json.dumps({"ok": True, "status": "over", "banked": 10}))
        return handler(route, request)
    pg.unroute("**/functions/v1/game-day**"); pg.route("**/functions/v1/game-day**", fin2)
    pg.click("#br-risk"); pg.wait_for_selector("#br-end-email", timeout=40000)
    out["end"] = pg.text_content("#br-end")[:120]; out["choice_sent"] = any(c.get("action") == "choice" for c in calls)
    pg.screenshot(path="/home/claude/gdtest/390_9_br_win.png", full_page=False)
    out["errors"] = errs; br.close()
srv.terminate(); print(out)
