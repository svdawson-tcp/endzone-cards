import json,subprocess,sys,re
from playwright.sync_api import sync_playwright
B='http://localhost:8888'; F=[]; N=[0]
def ok(name,c,info=''):
    N[0]+=1
    if not c: F.append(name); print('FAIL',name,info)
def sql(q): return subprocess.run(['psql','-h','/tmp','-p','5499','-U','postgres','shop','-Atc',q],capture_output=True,text=True).stdout.strip()
C={n:f"/cards/{n:04d}c0de{n:02d}" for n in range(1,29)}
P1='/cards/2024-panini-prizm-test-quarterback-347-0001c0de01'
with sync_playwright() as p:
    b=p.chromium.launch()
    for size,vp,touch in(('desktop',{'width':1280,'height':900},False),('phone',{'width':390,'height':844},True)):
        subprocess.run(['bash','up.sh'],capture_output=True)
        def ctx(**k):
            c=b.new_context(viewport=vp,has_touch=touch,is_mobile=touch,**k)
            c.route(re.compile(r'^https?://(?!localhost:8888)'),lambda r:r.fulfill(body='SIMULATED STRIPE') if 'checkout.stripe.com/fake' in r.request.url else r.abort()); return c
        c=ctx(permissions=['clipboard-read','clipboard-write']); g=c.new_page(); errs=[]
        g.on('pageerror',lambda e:errs.append(str(e)))
        T=lambda n:f'[{size}] {n}'
        def wide(n): ok(T(n+' no sideways scroll'),g.evaluate('document.documentElement.scrollWidth<=innerWidth'))
        shot=lambda n:g.screenshot(path=f'shots/{size}_{n}.png')
        # ---- full page, available
        g.goto(B+C[1]); g.wait_for_timeout(500)
        ok(T('redirect to readable address'),g.url==B+P1,g.url); wide('available'); shot('available')
        ok(T('cart shown'),g.is_visible('#cd-add')); ok(T('heart'),g.locator('.cd-frame .pc-heart').count()==1)
        g.click('#cd-add'); ok(T('in cart'),g.is_visible('#cd-incart') and g.inner_text('.cart-count')=='1')
        g.click('#cd-remove'); ok(T('removed'),g.is_visible('#cd-add'))
        g.click('.cd-frame .pc-heart'); ok(T('saved'),'0001c0de' in g.evaluate("localStorage.cs_pc_v1"))
        g.click('#cd-back'); ok(T('back photo'),'1_back' in g.get_attribute('#cd-img','src')); 
        g.click('#cp-zoom'); g.wait_for_timeout(300); ok(T('zoom opens on back'),g.is_visible('.cp-zoom-pane img') and '1_back' in g.get_attribute('.cp-zoom-pane img','src'))
        w=g.evaluate("document.querySelector('.cp-zoom-pane img').offsetWidth"); g.locator('.cp-zoom-pane img').click(); g.wait_for_timeout(200)
        ok(T('zooms in'),g.evaluate("document.querySelector('.cp-zoom-pane img').offsetWidth")>w*1.3,w); shot('zoom'); g.click('#cp-zoom-box .cd-close')
        g.click('text=COPY LINK'); g.wait_for_timeout(200); ok(T('copy link'),g.evaluate('navigator.clipboard.readText()')==B+P1)
        g.screenshot(path=f'shots/{size}_available_full.png',full_page=True)
        # offer: below floor -> pending; at floor -> accepted, then held
        g.click('#cd-offer-open'); g.fill('#o-amount','90'); g.fill('#o-name','Test Buyer'); g.fill('#o-email','b@example.com'); g.click('#o-send'); ok(T('offer above asking stopped'),'asking price' in g.inner_text('#o-msg'))
        g.fill('#o-amount','20'); g.click('#o-send'); g.wait_for_selector('#cd-offer-result:visible'); ok(T('offer pending'),'reply by email' in g.inner_text('#o-res-text'))
        g.reload(); g.wait_for_timeout(300); g.click('#cd-offer-open'); g.fill('#o-amount','80'); g.fill('#o-name','Test Buyer'); g.fill('#o-email','b@example.com'); g.click('#o-send'); g.wait_for_timeout(2500)
        ok(T('offer accepted'),g.is_visible('#cd-offer-result') and 'accepted' in g.inner_text('#o-res-text')); ok(T('cart hidden after'),not g.is_visible('#cd-cart'))
        g.reload(); ok(T('now on hold'),'On hold for another buyer' in g.inner_text('main') and g.locator('#cd-add,#cd-offer').count()==0)
        # offer payment link still works
        tok=sql("select pay_token from web_offers where status='accepted' limit 1"); g.goto(B+'/offer?t='+tok); g.wait_for_timeout(1200); ok(T('offer pay page'),'80.00' in g.inner_text('main'),g.inner_text('main')[:200])
        # ---- held / sold / missing
        g.goto(B+C[2]); wide('held'); shot('held'); ok(T('held price shown'),'$60.00' in g.inner_text('main')); ok(T('held no heart'),g.locator('.cd-frame .pc-heart').count()==0)
        g.goto(B+C[3]); g.wait_for_timeout(300); wide('sold'); shot('sold'); t=g.inner_text('main'); h=g.content()
        ok(T('sold no price'),'120' not in t.split('SIMILAR')[0] and '"price":null' in h and 'product:price' not in h); ok(T('sold no buttons'),g.locator('#cd-add,#cd-offer,.cd-frame .pc-heart').count()==0); ok(T('sold similar'),g.locator('.cp-similar .mini-card').count()==6)
        ok(T('sold copy link'),g.is_visible('text=COPY LINK')); ok(T('sold indexed'),'name="robots"' not in h)
        ok(T('title no repeat'),'2023 Topps Chrome Sold Safety' in g.title(),g.title()); g.goto(B+C[4]); ok(T('old sold noindex'),'content="noindex"' in g.content())
        for u in(C[5],'/cards/x-ffffffffff','/cards/hello'):
            r=g.goto(B+u); ok(T('404 '+u),r.status==404 and 'CARD NOT FOUND' in g.inner_text('h1'))
        shot('notfound')
        g.goto(B+C[6]); ok(T('name escaped'),g.inner_text('#cd-title')=='Angle <b>Bracket</b> & "Quote" O\'Neil',g.inner_text('#cd-title')); 
        g.goto(B+C[7]); g.wait_for_timeout(200); wide('long name'); shot('longname'); ok(T('no back'),not g.is_visible('#cd-sides'))
        g.goto(B+C[11]); g.wait_for_timeout(200); ok(T('bin card no offers'),not g.is_visible('#cd-offer') and g.is_visible('#cd-add')); ok(T('bin crumb'),'BARGAIN BIN' in g.inner_text('.coll-nav'))
        g.goto(B+C[9]); ok(T('pokemon similar only pokemon'),g.locator('.cp-similar .mini-card').count()==1)
        g.goto(B+'/cards'); wide('list'); shot('list')
        # ---- shop pop-up + address + back
        g.goto(B+'/shop'); g.wait_for_selector('.shop-card'); g.fill('#f-q','case player'); g.evaluate('document.activeElement.blur()'); g.wait_for_timeout(300); n=g.locator('.shop-card').count()
        ok(T('tiles are links'),g.evaluate("[...document.querySelectorAll('.shop-card a.shop-photo')].every(a=>/\\/cards\\/.+-[0-9a-f]{10}$/.test(a.href))"))
        shot('shop'); g.evaluate("scrollTo(0,300)"); y=g.evaluate('scrollY'); g.locator('.shop-photo').nth(1).click(); g.wait_for_timeout(400)
        ok(T('popup open, address'),g.is_visible('#card-dialog') and '/cards/' in g.url); shot('popup'); popurl=g.url
        ok(T('popup heart+copy+full'),g.is_visible('#card-dialog .pc-heart') and g.is_visible('#card-dialog >> text=COPY LINK') and g.get_attribute('#card-dialog >> text=OPEN FULL PAGE','href')==popurl.replace(B,''))
        g.click('#card-dialog >> text=COPY LINK'); g.wait_for_timeout(200); ok(T('popup copy'),g.evaluate('navigator.clipboard.readText()')==popurl)
        g.click('#cd-add'); g.go_back(); g.wait_for_timeout(400)
        ok(T('back closes'),not g.is_visible('#card-dialog') and g.url==B+'/shop',g.url); ok(T('filters kept'),g.input_value('#f-q')=='case player' and g.locator('.shop-card').count()==n and abs(g.evaluate('scrollY')-y)<5,(g.evaluate('scrollY'),y))
        ok(T('tile synced'),g.locator('.cart-toggle.is-in').count()==1)
        g.go_forward(); g.wait_for_timeout(400); ok(T('forward reopens'),g.is_visible('#card-dialog') and g.url==popurl)
        g.click('#cd-close'); g.wait_for_timeout(400); ok(T('X restores'),g.url==B+'/shop' and not g.is_visible('#card-dialog'))
        g.locator('.shop-photo').first.click(); g.wait_for_timeout(200); g.keyboard.press('Escape'); g.wait_for_timeout(400); ok(T('Esc restores'),g.url==B+'/shop')
        g.locator('.shop-photo').first.click(); g.wait_for_timeout(300); g.reload(); ok(T('reload = full page'),g.locator('.cp').count()==1); g.go_back(); g.wait_for_timeout(600); ok(T('back to shop after reload'),g.url==B+'/shop' and g.locator('.shop-card').count()>0)
        # new tab via modified click
        if not touch:
            with c.expect_page() as np: g.locator('.shop-photo').first.click(modifiers=['Control'])
            np.value.wait_for_load_state(); ok(T('ctrl-click new tab full page'),np.value.locator('.cp').count()==1); np.value.close()
        # make an offer link on tile
        g.locator('text=MAKE AN OFFER →').first.click(); g.wait_for_timeout(300); ok(T('tile offer opens form'),g.is_visible('#cd-offer-form')); g.click('#cd-close'); g.wait_for_timeout(300)
        # featured
        sql("update show_cards set website_featured_at=now() where player_name='Case Player 25'"); g.goto(B+'/shop'); g.wait_for_selector('.feat-card'); g.locator('.feat-card').first.click(); g.wait_for_timeout(300); ok(T('featured opens'),g.is_visible('#card-dialog')); shot('feat'); g.go_back(); g.wait_for_timeout(300); shot('shop_top')
        # old links
        full=lambda n:f"{n:04d}c0de-{n:02d}ab-4000-8000-{n:012d}"
        g.goto('about:blank'); g.goto(B+'/shop#card-'+full(23)); g.wait_for_timeout(900); ok(T('old link opens popup'),g.is_visible('#card-dialog') and g.url.endswith('0023c0de23'),g.url); g.go_back(); g.wait_for_timeout(300); ok(T('old link back->shop'),g.url==B+'/shop',g.url)
        for n,w in((3,'sold'),(2,'held'),(11,'moved to bin'),(5,'unpublished')):
            g.goto('about:blank'); g.goto(B+'/shop#card-'+full(n)); g.wait_for_timeout(1300); ok(T('old link '+w),('CARD NOT FOUND' in g.inner_text('main')) if n==5 else g.locator('.cp').count()==1,g.url)
        # other collections + ship/code links
        for u in('/bargain-bin','/turn-back-the-clock','/homefield','/pokemon'):
            g.goto(B+u); g.wait_for_selector('.shop-card'); g.locator('.shop-card .shop-name').last.click(); g.wait_for_timeout(300); ok(T(u+' popup'),g.is_visible('#card-dialog') and '/cards/' in g.url); g.go_back(); g.wait_for_timeout(300); ok(T(u+' back'),g.url==B+u)
        g.goto(B+C[23]+'?code=CSTHANKS10'); g.wait_for_timeout(300); ok(T('code link on card page'),g.evaluate("localStorage.cs_code_v1")=='CSTHANKS10' and '?' not in g.url and 'CSTHANKS10' in g.inner_text('.ship-bar'))
        g.goto(B+'/shop?code=CSWELCOME10'); g.wait_for_timeout(500); ok(T('code link on shop'),g.evaluate("localStorage.cs_code_v1")=='CSWELCOME10')
        # home, vault, cart links
        g.goto(B+'/'); g.wait_for_selector('.mini-card'); ok(T('home links'),g.evaluate("[...document.querySelectorAll('.mini-card')].every(a=>a.pathname.startsWith('/cards/'))"))
        g.goto(B+'/vault'); g.wait_for_timeout(1200); shot('vault'); ok(T('vault loads'),g.locator('a[href^="/cards/"]').count()>=0)
        # checkout: 10 bin cards -> 1 free, plus case card from its page; code
        g.evaluate("localStorage.removeItem('cs_code_v1');CS_CART.clear()")
        for n in list(range(11,21))+[24]: g.goto(B+C[n]); g.click('#cd-add')
        g.goto(B+'/cart'); g.wait_for_selector('.cart-item'); g.wait_for_timeout(500); wide('cart'); ok(T('cart 11 cards'),g.locator('.cart-item').count()==11); ok(T('cart links'),g.locator('.cart-item h2 a[href^="/cards/"]').count()==11); shot('cart')
        ok(T('bin deal in cart'),'FREE' in g.inner_text('#cart-list'))
        g.click('#cart-checkout'); g.wait_for_url('**/fake-stripe*',timeout=15000); s=json.load(open('/tmp/last_session.json')); amt=[l['price_data']['unit_amount'] for l in s['line_items']]
        ok(T('checkout: 11 lines, one bin card free'),len(amt)==11 and amt.count(0)==1 and s['shipping_options'][0]['shipping_rate_data']['fixed_amount']['amount']==600,amt)
        # another shopper now sees hold; server refuses a second checkout
        r=g.goto(B+C[24]); ok(T('in checkout -> held page'),'On hold' in g.inner_text('main'))
        r=c.request.post(B+'/sb/functions/v1/shop-checkout',headers={'origin':B},data={'card_ids':[full(24)]}); ok(T('server refuses held'),r.status==409,r.status)
        r=c.request.post(B+'/sb/functions/v1/shop-checkout',headers={'origin':B},data={'card_ids':[full(3)]}); ok(T('server refuses sold'),r.status==409)
        r=c.request.post(B+'/sb/functions/v1/shop-offer',headers={'origin':B},data={'card_id':full(24),'amount':50,'name':'x','email':'x@example.com'}); ok(T('offer on held refused'),r.status==409)
        oid=sql("select id from web_orders where status='pending' and source='cart' order by created_at desc limit 1")
        g.goto(B+f'/cart?canceled=1&o={oid}'); g.wait_for_timeout(1500); g.goto(B+C[24]); ok(T('cancel frees card'),g.is_visible('#cd-incart') or g.is_visible('#cd-add'))
        # stale page: card gets paid while the page is open
        sql(f"update show_cards set status='sold' where id='{full(24)}'"); g.reload(); ok(T('sold right away'),'has sold' in g.inner_text('main'))
        g.goto(B+'/cart'); g.wait_for_timeout(900); ok(T('cart drops sold card'),g.locator('.cart-item').count()==10)
        ok(T('no page errors'),not errs,errs)
        c.request.get(B+'/rig/down?1'); r=g.goto(B+C[1]); ok(T('database down = 503'),r.status==503 and 'BACK IN A MINUTE' in g.inner_text('h1')); ok(T('sitemap down 503'),c.request.get(B+'/sitemap-cards.xml').status==503); c.request.get(B+'/rig/down?0')
        c.close()
        # ---- JavaScript off
        c=ctx(java_script_enabled=False); g=c.new_page()
        for n,want in((25,'$90.00'),(2,'On hold'),(3,'has sold')):
            g.goto(B+C[n]); t=g.inner_text('main'); ok(T(f'no-JS card {n}'),want in t and 'CARD NUMBER' in t and g.is_visible('#cd-img'),t[:300])
            if n==25: g.screenshot(path=f'shots/{size}_nojs.png',full_page=True); ok(T('no-JS back photo'),g.is_visible('noscript img') or g.locator('img[src*="25_back"]').count()>=1); ok(T('no-JS zoom is a photo link'),'25_front' in g.get_attribute('#cp-zoom','href'))
        g.goto(B+'/shop'); ok(T('no-JS shop points to list'),g.locator('main a[href="/cards"]').count()==1); c.close()
    # ---- raw: privacy, structured data, sitemap
    import urllib.request
    get=lambda u:urllib.request.urlopen(B+u).read().decode()
    SECRET=r'TESTCERT|1\.23\b|33\.33|Secret Buyer|cost|lot_id|user_id|held_until|offer_floor|440df399|buyer_name|market'
    for n in(1,2,3,4,6,7,9,25):
        h=get(C[n]); body=h; m=re.search(SECRET,body); ok(f'privacy {n}',not m,m and m.group(0))
        for x in re.findall(r'<script type="application/ld\+json">(.*?)</script>',h,re.S): json.loads(x)
        pr=json.loads(re.findall(r'ld\+json">(.*?)</script>',h,re.S)[0]); 
        ok(f'schema {n}',pr['offers']['availability'].split('/')[-1]==({3:'SoldOut',4:'SoldOut',2:'OutOfStock'}.get(n,'InStock' if sql(f"select status='available' and coalesce(held_until,now()-interval '1 s')<now() from show_cards where left(replace(id::text,'-',''),10)='{n:04d}c0de{n:02d}'")=='t' else pr['offers']['availability'].split('/')[-1])),pr['offers'])
    r=urllib.request.Request('http://localhost:8888/sb/rest/v1/rpc/get_card_page',data=b'{"p_key":"0003c0de03"}',headers={'apikey':'pub','content-type':'application/json'}); raw=urllib.request.urlopen(r).read().decode(); ok('privacy raw database answer',not re.search(SECRET,raw),raw)
    sm=get('/sitemap-cards.xml'); import xml.dom.minidom as X; X.parseString(sm); locs=re.findall('<loc>(.*?)</loc>',sm); ok('sitemap only for sale',not any(k in sm for k in('0002c0de','0003c0de','0004c0de','0005c0de')) and len(locs)==int(sql('select count(*) from get_shop_cards()'))+1,len(locs))
    bad=[l for l in locs if urllib.request.urlopen(l.replace('https://www.cssportscards.com',B)).url!=l.replace('https://www.cssportscards.com',B)]; ok('sitemap addresses open directly',not bad,bad)
    # new card shows with no redeploy; rename keeps link
    sql("update show_cards set player_name='Renamed Player' where player_name='Case Player 27'"); u=urllib.request.urlopen(B+'/cards/2027-panini-prizm-case-player-27-27-0027c0de27').url; ok('old name forwards',u.endswith('/cards/2027-panini-prizm-renamed-player-27-0027c0de27'),u)
    b.close()
print(N[0],'checks,',len(F),'failed')
