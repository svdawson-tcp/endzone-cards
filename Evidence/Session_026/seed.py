# made-up cards; prints SQL. usage: seed.py <base-url-of-photo-folder>
import sys,json,uuid
base=sys.argv[1]; U='440df399-17c0-46c7-b5ff-d9f3a2d87858'
q=lambda v:'null' if v is None else "'"+str(v).replace("'","''")+"'"
C=[]
def card(n,name,year,brand,set_,num,price,sport='football',team='Washington Commanders',cond='Mint',par=None,ser=None,rc=False,auto=False,bin_=False,state='available',web=True,back=True,feat=False):
    C.append(dict(n=n,name=name,year=year,d=dict(brand=brand,set=set_,card_number=num,condition=cond,parallel=par,serial_number=ser,rookie=rc,autograph=auto,cert_number='TESTCERT99'),price=price,sport=sport,team=team,bin=bin_,state=state,web=web,back=back,feat=feat))
card(1,'Test Quarterback','2024','Panini','Prizm','347',85,cond='PSA 10',par='Silver',rc=True,feat=True)
card(2,'Held Halfback','2024','Panini','Donruss Optic','212',60,par='Holo',rc=True,state='held')
card(3,'Sold Safety','2023','Topps','Topps Chrome','88',120,cond='BGS 9.5',ser='12/99',auto=True,state='sold')
card(4,'Old Sale Olsen','2022','Panini','Select','15',40,state='oldsold')
card(5,'Unpublished Upton','2021','Topps','Heritage','5',30,sport='baseball',team='Pittsburgh Pirates',web=False)
card(6,'Angle <b>Bracket</b> & "Quote" O\'Neil','2020','Panini','Mosaic','9',25)
card(7,'José Núñez / Ken Second / Al Third / Bo Fourth / Cy Fifth','2023','Leaf','Multi-Graphics','TD-10',44,sport='baseball',team='Philadelphia Phillies',ser='19/35',back=False)
card(8,'Vintage Vern','1968','Topps',None,None,55,sport='baseball',team='Pittsburgh Pirates',cond='Fair')
card(9,'Test Pocketmonster','2024','Pokémon','Surging Sparks','125/197',18,sport='pokemon',team='Scarlet & Violet',par='Holo')
card(10,'Bin Pocketmonster','2024','Pokémon','Surging Sparks','12/197',3,sport='pokemon',team='Scarlet & Violet',bin_=True)
for i in range(11,23): card(i,f'Bin Player {i}','2025','Topps','Series One',str(200+i),2+i%5,sport='baseball',team='Los Angeles Dodgers',bin_=True)
for i in range(23,29): card(i,f'Case Player {i}',str(2000+i),'Panini','Prizm',str(i),15+i*3,sport='basketball' if i%2 else 'football',team='Philadelphia 76ers' if i%2 else 'Washington Commanders',rc=i%3==0)
print("begin;")
print(f"insert into lots(id,user_id,purchase_date,total_cost,source) values ('11111111-1111-4111-8111-111111111111','{U}',current_date,1,'test') on conflict do nothing;")
for c in C:
    i=f"{c['n']:04d}c0de-{c['n']:02d}ab-4000-8000-{c['n']:012d}"
    sold=c['state'] in('sold','oldsold')
    print(f"insert into show_cards(id,user_id,lot_id,player_name,year,card_details,cost_basis,asking_price,status,photo_front_url,photo_back_url,sport,team,show_on_website,in_bargain_bin,held_until,website_featured_at) values ('{i}','{U}','11111111-1111-4111-8111-111111111111',{q(c['name'])},{q(c['year'])},{q(json.dumps(c['d'],ensure_ascii=False))}::jsonb,1.23,{c['price']},'{'sold' if sold else 'available'}',{q(base+str(c['n'])+'_front.jpg')},{q(base+str(c['n'])+'_back.jpg') if c['back'] else 'null'},'{c['sport']}',{q(c['team'])},{str(c['web']).lower()},{str(c['bin']).lower()},{"now()+interval '30 days'" if c['state']=='held' else 'null'},{'now()' if c['feat'] else 'null'});")
    if sold: print(f"insert into transactions(user_id,transaction_type,show_card_id,lot_id,quantity,revenue,buyer_name,transaction_date) values ('{U}','show_card_sale','{i}','11111111-1111-4111-8111-111111111111',1,33.33,'Secret Buyer',now()-interval '{'200' if c['state']=='oldsold' else '2'} days');")
print("commit;")
