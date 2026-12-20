import json, subprocess, time, sys
from playwright.sync_api import sync_playwright
SITE = "/home/claude/cs-sportscards"
srv = subprocess.Popen([sys.executable, "-m", "http.server", "8123", "--directory", SITE], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
IMG = open(SITE + "/img/apple-touch-icon.png", "rb").read()
calls = []
state = {"stage": 1}
def handler(route, request):
    if request.method == "GET":
        return route.fulfill(status=200, content_type="image/png", body=IMG)
    if request.method == "OPTIONS":
        return route.fulfill(status=200, headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type"})
    b = json.loads(request.post_data or "{}"); calls.append(b); a = b.get("action")
    H = {"Access-Control-Allow-Origin": "*"}
    def out(d): return route.fulfill(status=200, content_type="application/json", headers=H, body=json.dumps(d))
    if a == "status": return out({"higher_lower": {"on": True, "left": 3}, "breakaway": {"on": True, "left": 3}})
    if a == "roster": return out({"runners": [{"id": "00000000-0000-4000-8000-00000000000%d" % i, "n": n, "team": "Team", "ini": "AB", "line": "2024 Prizm RC", "price": 40 + i, "img": "/img/apple-touch-icon.png"} for i, n in enumerate(["Bo Nix", "Drake Maye", "Jayden Daniels", "Bijan Robinson", "Puka Nacua", "Brock Bowers"])]})
    if a == "start":
        state["stage"] = 1
        return out({"ok": True, "run": "11111111-1111-4111-8111-111111111111", "left": 2, "seed": 12345, **({"runner": {}} if b.get("game") == "breakaway" else {})})
    if a == "deal":
        r = state.setdefault("round", 0)
        return out({"round": r, "streak": r, "risking": r >= 5, "secs": 8, "img": ["https://x.supabase.co/functions/v1/game-day?img=a.%d.0" % r, "https://x.supabase.co/functions/v1/game-day?img=a.%d.1" % r]})
    if a == "pick":
        r = b["round"]; hi = r % 2; ok = b["side"] == hi
        st = "playing"; banked = 0
        if ok:
            state["round"] = r + 1
            if r + 1 == 5: st, banked = "choice", 5
            if r + 1 == 10: st, banked = "over", 10
        else: st = "over"; state["round"] = 0
        cards = [{"id": "a", "n": "Player A", "line": "2024 Prizm", "tags": "RC", "price": 12 if hi == 0 else 9, "bin": True}, {"id": "b", "n": "Player B", "line": "2023 Select", "tags": "", "price": 9 if hi == 0 else 12, "bin": True}]
        return out({"correct": ok, "late": b["side"] == -1, "hi": hi, "streak": r + 1 if ok else r, "status": st, "banked": banked, "cards": cards})
    if a == "choice": return out({"ok": True, "risking": True, "banked": 5})
    if a == "claim": return out({"issued": True, "sent": True, "percent": 10, "email": b["email"]})
    if a == "finish":
        if b["result"] == "tackled": return out({"ok": True, "status": "over", "banked": 0})
        return out({"ok": True, "status": "choice", "banked": 5})
    return out({})

results = []
with sync_playwright() as p:
    br = p.chromium.launch()
    for w, h in [(390, 844), (1280, 900)]:
        state.clear(); state["stage"] = 1
        ctx = br.new_context(viewport={"width": w, "height": h}, has_touch=(w < 500), is_mobile=(w < 500))
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: m.type == "error" and errs.append(m.text))
        pg.route("**/functions/v1/game-day**", handler)
        pg.goto("http://localhost:8123/games.html"); pg.wait_for_timeout(800)
        pg.screenshot(path=f"/home/claude/gdtest/{w}_1_start.png", full_page=True)
        left = pg.text_content("#hl-left")
        pg.click("#hl-go")
        for r in range(5):
            pg.wait_for_selector(".hl-card:not([disabled])"); pg.wait_for_timeout(150)
            if r == 0: pg.screenshot(path=f"/home/claude/gdtest/{w}_2_pair.png")
            pg.click(f'.hl-card[data-side="{r % 2}"]'); pg.wait_for_timeout(1700)
        cash = pg.is_visible("#hl-cash")
        pg.screenshot(path=f"/home/claude/gdtest/{w}_3_cash.png")
        pg.click("#hl-risk")
        for r in range(5, 10):
            pg.wait_for_selector(".hl-card:not([disabled])"); pg.wait_for_timeout(150)
            pg.click(f'.hl-card[data-side="{r % 2}"]'); pg.wait_for_timeout(1700)
        pg.wait_for_selector("#hl-end-email")
        pg.fill("#hl-end-email", "fan@example.com"); pg.check("#hl-end-opt")
        pg.screenshot(path=f"/home/claude/gdtest/{w}_4_claim.png")
        pg.click("#hl-end-send"); pg.wait_for_timeout(500)
        sent = pg.text_content("#hl-end")
        claim = [c for c in calls if c.get("action") == "claim"][-1]
        # timeout path
        state["round"] = 0
        pg.goto("http://localhost:8123/games.html"); pg.wait_for_timeout(600); pg.click("#hl-go")
        pg.wait_for_selector(".hl-card:not([disabled])"); pg.wait_for_timeout(8600)
        timeout_pick = [c for c in calls if c.get("action") == "pick"][-1]
        pg.wait_for_timeout(2200)
        over = pg.text_content("#hl-end")
        # breakaway: pick, kickoff, let defenders tackle
        pg.click('[data-tab="br"]'); pg.wait_for_selector(".br-pl"); pg.screenshot(path=f"/home/claude/gdtest/{w}_5_br_pick.png", full_page=True)
        pg.click(".br-pl >> nth=2"); pg.click("#br-go"); pg.wait_for_timeout(3500)
        pg.screenshot(path=f"/home/claude/gdtest/{w}_6_br_play.png")
        pg.wait_for_selector("#br-end:not([hidden])", timeout=30000); pg.wait_for_timeout(300)
        br_end = pg.text_content("#br-end"); fin = [c for c in calls if c.get("action") == "finish"][-1]
        pg.screenshot(path=f"/home/claude/gdtest/{w}_7_br_end.png")
        sw = pg.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth")
        results.append(dict(w=w, left=left, cash=cash, sent=sent.strip()[:80], claim_opt=claim.get("opt_in"), claim_email=claim.get("email"),
                            timeout_side=timeout_pick.get("side"), over=over.strip()[:40], br_end=br_end.strip()[:50], finish=fin.get("result"),
                            hscroll=sw, errors=errs))
        ctx.close()
    # home page tile + nav
    ctx = br.new_context(viewport={"width": 390, "height": 844}); pg = ctx.new_page()
    pg.goto("http://localhost:8123/index.html"); pg.wait_for_timeout(500)
    results.append({"home_tile": pg.is_visible('a[href="/games"].btn'), "nav": pg.locator('.nav a[href="/games"]').count(),
                    "hscroll": pg.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth")})
    pg.locator(".callout >> nth=0").screenshot(path="/home/claude/gdtest/home_tile.png")
    br.close()
srv.terminate()
for r in results: print(r)
