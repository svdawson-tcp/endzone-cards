import http from 'node:http';import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const SITE='/home/claude/cs-sportscards',LIVE='https://dtfizpxtpsmqqzpactdh.supabase.co',ME='http://localhost:8888/sb';
const b=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt=r=>{const h=b({alg:'HS256',typ:'JWT'})+'.'+b({role:r,exp:4e9});return h+'.'+crypto.createHmac('sha256','x'.repeat(40)).update(h).digest('base64url')};
const tmp='/tmp/rigfn';fs.rmSync(tmp,{recursive:true,force:true});
for(const d of['netlify/functions','netlify/lib','js']){fs.mkdirSync(tmp+'/'+d,{recursive:true});for(const f of fs.readdirSync(SITE+'/'+d))if(/\.m?js$/.test(f)&&!/submission/.test(f))fs.writeFileSync(`${tmp}/${d}/${f}`,fs.readFileSync(`${SITE}/${d}/${f}`,'utf8').replaceAll(LIVE,ME))}
const fn={};for(const f of['card-page','card-list','card-sitemap'])fn[f]=(await import(`${tmp}/netlify/functions/${f}.mjs`)).default;
const ports={'shop-checkout':9001,'shop-offer':9002,'shop-offer-pay':9003,'vault':9004};
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.jpg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2','.xml':'application/xml','.txt':'text/plain'};
globalThis.down=false;
http.createServer(async(q,s)=>{try{const u=new URL(q.url,'http://localhost:8888');let p=u.pathname;const chunks=[];for await(const c of q)chunks.push(c);const body=Buffer.concat(chunks);
 if(p==='/rig/down'){down=u.search==='?1';return s.end('ok')}
 if(p.startsWith('/sb/')){const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
  if(p.startsWith('/sb/storage/')){const f='/home/claude/lab/photos/'+path.basename(p);if(!fs.existsSync(f)){s.writeHead(404);return s.end()}s.writeHead(200,{'content-type':'image/jpeg'});return s.end(fs.readFileSync(f))}
  if(p.startsWith('/sb/rest/v1/')){if(q.method==='OPTIONS'){s.writeHead(204,cors);return s.end()}if(down){s.writeHead(500,cors);return s.end('{}')}
   const role=q.headers.apikey==='service'?'service_role':'anon';const h={...q.headers,authorization:'Bearer '+jwt(role)};delete h.host;delete h['content-length'];delete h.connection;delete h['accept-encoding'];
   const r=await fetch('http://localhost:3111'+p.slice(11)+u.search,{method:q.method,headers:h,body:['GET','HEAD'].includes(q.method)?undefined:body});const t=Buffer.from(await r.arrayBuffer());const oh={...cors};for(const k of['content-type','content-range'])if(r.headers.get(k))oh[k]=r.headers.get(k);s.writeHead(r.status,oh);return s.end(t)}
  const f=p.split('/').pop();if(ports[f]){const h={...q.headers};delete h.host;delete h.connection;delete h['content-length'];const r=await fetch('http://127.0.0.1:'+ports[f],{method:q.method,headers:h,body:q.method==='POST'?body:undefined});s.writeHead(r.status,Object.fromEntries(r.headers));return s.end(Buffer.from(await r.arrayBuffer()))}
  s.writeHead(404,cors);return s.end('{}')}
 if(p==='/fake-stripe'){s.writeHead(200,{'content-type':'text/html'});return s.end('<h1>SIMULATED STRIPE</h1>')}
 const run=p==='/sitemap-cards.xml'?'card-sitemap':/^\/cards\/?$/.test(p)?'card-list':p.startsWith('/cards/')?'card-page':null;
 if(run){const r=await fn[run](new Request(u,{method:q.method}),{deploy:{context:u.searchParams.get('ctx')||'production'}});s.writeHead(r.status,Object.fromEntries(r.headers));return s.end(Buffer.from(await r.arrayBuffer()))}
 if(p==='/')p='/index.html';let f=SITE+p;if(!fs.existsSync(f)||fs.statSync(f).isDirectory())f=fs.existsSync(f+'.html')?f+'.html':f+'/index.html';
 if(!fs.existsSync(f)){s.writeHead(404,{'content-type':'text/html'});return s.end(fs.readFileSync(SITE+'/404.html'))}
 let d=fs.readFileSync(f);if(/\.(js|html)$/.test(f))d=d.toString().replaceAll(LIVE,ME);s.writeHead(200,{'content-type':mime[path.extname(f)]||'application/octet-stream'});s.end(d)}catch(e){console.error(e);s.writeHead(500);s.end(String(e))}}).listen(8888);
