/* Service worker moja: PWA (kuweka kama app) + push ya FCM */
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js','https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');
importScripts('/firebase-config.js');
if (self.CTM_FIREBASE_CONFIG) firebase.initializeApp(self.CTM_FIREBASE_CONFIG);
/* Arifa za nyuma (app imefungwa): kila arifa ina profile ya kategoria (Oda, Ujumbe, Malipo, Usajili...), inatoa sauti/mtetemo,
   na ikibonyezwa inafungua ukurasa husika ndani ya app (si ujumbe wa kawaida wa browser). */
const CATS={oda:['📦','Oda','oda'],ujumbe:['💬','Ujumbe','ujumbe'],malipo:['💰','Malipo','akaunti'],usajili:['🏪','Usajili & Ada','akaunti'],huduma:['⭐','Huduma','akaunti'],usalama:['🛡','Usalama','akaunti'],mengine:['🔔','Taarifa','akaunti']};
/* V71: kazi ya boda (Umepewa Oda / Kazi Mpya ya Boda) = arifa ya sauti na mtetemo mrefu, haipotei hadi ibonyezwe */
const RJ=d=>/Umepewa Oda|Kazi Mpya ya Boda/i.test(String((d&&d.title)||''));
function ctmShow(d){const k=CATS[d.kind]||CATS.mengine;
  return self.registration.showNotification(k[0]+' '+k[1]+' • '+(d.title||'Closer Market'),{body:d.body||'',icon:'icons/icon-192.png',badge:'icons/icon-192.png',tag:RJ(d)?('ctm-job-'+Date.now()):(d.tag||('ctm-'+(d.kind||'x'))),renotify:true,silent:false,requireInteraction:(d.kind==='malipo'||d.kind==='usalama'||RJ(d)),vibrate:(d.kind==='malipo'||d.kind==='usalama'||RJ(d))?[500,150,500,150,500,150,500,150,500]:[200,100,200,100,200],timestamp:Date.now(),data:{tab:k[2],kind:d.kind||'mengine',chatId:d.chatId||null}});}
if (self.CTM_FIREBASE_CONFIG) firebase.messaging().onBackgroundMessage(p=>{const d=p.data||{},n=p.notification||{};if(!d.title&&!n.title)return;return ctmShow({title:d.title||n.title,body:d.body||n.body,kind:d.kind,tag:d.tag,chatId:d.chatId});});
self.addEventListener('notificationclick',e=>{e.notification.close();const d=e.notification.data||{};
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{const c=cs.find(x=>'focus' in x);
    if(c){c.postMessage({type:'ctm-open',tab:d.tab,kind:d.kind,chatId:d.chatId});return c.focus();}
    return self.clients.openWindow('./?open='+encodeURIComponent(d.tab||'akaunti')+(d.chatId?'&chat='+encodeURIComponent(d.chatId):''));}));});
const CACHE='ctm-v72',SHELL=['./','index.html','manifest.webmanifest','icons/icon-192.png','icons/icon-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()).catch(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);if(r.method!=='GET'||u.origin!==location.origin||u.pathname==='/firebase-config.js'||u.pathname==='/.netlify/functions/firebase-config')return;
  if(r.mode==='navigate'){
    /* V72: viungo vya kushare (?product= ?shop= ?reel= ?offer= ?live=) - mtumiaji mwenye app hupewa index.html ya tuli papo hapo (haiiti function, haiwezi kushindwa kwa network error). Crawlers wa WhatsApp hawatumii SW, kwa hiyo bado wanapata OG tags kutoka function. */
    const idx=()=>fetch('/index.html').then(res=>{if(res&&res.ok){const cp=res.clone();caches.open(CACHE).then(c=>c.put('index.html',cp));}return res;});
    if(['reel','product','shop','offer','live'].some(k=>u.searchParams.has(k))){e.respondWith(caches.match('index.html').then(m=>{if(m){idx().catch(()=>{});return m;}return idx();}));return;}
    e.respondWith(fetch(r).then(res=>{if(res&&res.ok){const cp=res.clone();caches.open(CACHE).then(c=>c.put('index.html',cp));}return res;}).catch(()=>caches.match('index.html').then(m=>m||idx())));return;}
  if(/\.(js|html|css)$/.test(u.pathname)){e.respondWith(fetch(r).then(res=>{const cp=res.clone();caches.open(CACHE).then(c=>c.put(r,cp));return res;}).catch(()=>caches.match(r)));return;}
  e.respondWith(caches.match(r).then(m=>m||fetch(r).then(res=>{const cp=res.clone();caches.open(CACHE).then(c=>c.put(r,cp));return res;})));});
