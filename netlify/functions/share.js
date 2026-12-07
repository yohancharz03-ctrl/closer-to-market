/* Kiungo cha kushare (?product= ?shop= ?reel= ?offer= ?live=) kionyeshe picha + jina kwenye WhatsApp/SMS/Status.
   Netlify inaelekeza hapa kupitia netlify.toml; tunarudisha index.html ileile ya app ikiwa na meta tags za OG. */
const init=require('../lib/init');
const fs=require('fs'),path=require('path');
/* V72: index.html inasomwa kutoka ndani ya function yenyewe (included_files) - haitegemei kuita mtandao tena. Ikishindikana, tunatumia fetch, kisha kiungo cha dharura. */
let INDEX=null;
const loadIndex=()=>{if(INDEX)return INDEX;const cands=[path.join(process.env.LAMBDA_TASK_ROOT||'/var/task','public/index.html'),path.join(process.cwd(),'public/index.html'),path.join(__dirname,'../../public/index.html'),path.join(__dirname,'public/index.html')];for(const f of cands){try{const t=fs.readFileSync(f,'utf8');if(/<head[^>]*>/i.test(t)){INDEX=t;return t;}}catch(e){}}return '';};
const E=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const M=n=>'TZS '+Math.round(+n||0).toLocaleString('en-US');
exports.handler=async ev=>{
  const q=ev.queryStringParameters||{},k=String(q.k||''),id=String(q.id||'');
  const h=ev.headers||{},origin=(h['x-forwarded-proto']||'https')+'://'+(h['x-forwarded-host']||h.host||'');
  let why='';const bad=()=>({statusCode:503,headers:{'content-type':'text/html; charset=utf-8','retry-after':'3'},body:'<meta name="viewport" content="width=device-width"><body style="font-family:sans-serif;background:#020617;color:#fff;text-align:center;padding:40px">Closer Market inapakia... <a style="color:#34d399" href="">Jaribu tena</a><p style="font-size:10px;color:#64748b">'+E(why)+'</p></body>'});
  const soft=()=>{const to='/index.html#ctm='+k+':'+id;return{statusCode:200,headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store'},body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="0;url='+E(to)+'"><body style="font-family:sans-serif;background:#020617;color:#fff;text-align:center;padding-top:40vh">Closer Market... <a style="color:#34d399" href="'+E(to)+'">Fungua</a><script>location.replace('+JSON.stringify(to)+')</script></body>'};};
  if(!/^(product|shop|reel|offer|live)$/.test(k)||!/^[\w-]{1,40}$/.test(id))return bad();
  let d=null,t='Closer Market',desc='Soko lako la karibu - nunua na uza kwa usalama.',img='';
  try{const admin=init(),db=admin.firestore();
    if(k==='shop'){const s=await db.collection('accounts').where('id','==',+id).limit(1).get();if(!s.empty){d=s.docs[0].data();t=d.shopName||d.name||t;desc='Duka kwenye Closer Market'+(d.location?' - '+d.location:'');img=d.imgUrl||d.coverUrl||'';}}
    else{const col={product:'products',reel:'reels',offer:'offers',live:'lives'}[k],s=await db.doc(col+'/'+id).get();if(s.exists){d=s.data();
      if(k==='product'){t=(d.name||'Bidhaa')+' - '+M(d.price);desc=(d.shopName||'')+' - Closer Market';img=d.image||'';}
      if(k==='reel'){t=d.title||'Reel ya duka';desc=(d.shopName||'')+' - Closer Market';img=d.thumbnail||'';}
      if(k==='offer'){t=(d.name||'Offer')+' - '+M(d.price);desc=(d.shopName||d.vendor||'')+' - Offer ya Closer Market';img=d.image||'';}
      if(k==='live'){t='🔴 '+(d.title||d.hostName||'Live')+' - Closer Market';desc='Ingia uangalie live sasa.';img=d.hostImg||'';}}}
    }catch(e){}
  try{
    if(q.img==='1'){const m=/^data:(image\/[\w.+-]+);base64,(.+)$/.exec(img||'');if(!m)return bad();return{statusCode:200,isBase64Encoded:true,headers:{'content-type':m[1],'cache-control':'public, max-age=3600'},body:m[2]};}
    let pic='';
    let sized=false;
    if(/^https?:/.test(img)){if(/res\.cloudinary\.com.*\/(image|video)\/upload\//.test(img)&&!/\/upload\/[^/]*(w_\d+)/.test(img)){pic=img.replace(/\/(image|video)\/upload\//,'/$1/upload/w_600,h_600,c_fill,q_auto:eco,f_jpg/').replace(/\.(png|webp|gif|mp4|mov|webm)(\?.*)?$/i,'.jpg');sized=true;}else pic=img;}
    else if(/^data:image\//.test(img))pic=origin+'/.netlify/functions/share?img=1&k='+k+'&id='+encodeURIComponent(id);
    else{pic=origin+'/icons/icon-512.png';sized=true;}
    const url=origin+'/?'+k+'='+encodeURIComponent(id);
    const tags=`<meta property="og:type" content="website"><meta property="og:site_name" content="Closer Market"><meta property="og:title" content="${E(t)}"><meta property="og:description" content="${E(desc)}"><meta property="og:image" content="${E(pic)}"><meta property="og:image:secure_url" content="${E(pic)}">${sized?`<meta property="og:image:width" content="${/icon-512/.test(pic)?512:600}"><meta property="og:image:height" content="${/icon-512/.test(pic)?512:600}">`:''}<meta property="og:image:alt" content="${E(t)}"><meta property="og:locale" content="sw_TZ"><meta property="og:url" content="${E(url)}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${E(t)}"><meta name="twitter:image" content="${E(pic)}"><meta name="description" content="${E(desc)}">`;
    /* V71: data ya reel inaingizwa kwenye ukurasa ili video ianze papo hapo (bila kusubiri database). */
    let emb='';
    try{if(k==='reel'&&d&&/^https?:/.test(d.videoUrl||'')){const e={k:'reel',id,d:{videoUrl:String(d.videoUrl),thumbnail:/^https?:/.test(d.thumbnail||'')?String(d.thumbnail):'',title:String(d.title||'').slice(0,150),shopName:String(d.shopName||'').slice(0,80),trimStart:+d.trimStart||0,trimEnd:+d.trimEnd||0}};
      emb='<script>window.__CTM_SHARE='+JSON.stringify(e).replace(/</g,'\\u003c').replace(/\u2028|\u2029/g,'')+';</script>'+(e.d.thumbnail?'<link rel="preload" as="image" href="'+E(e.d.thumbnail)+'">':'');}}catch(x){emb='';}
    let html=loadIndex();
    if(!html){let r;for(let i=0;i<2;i++){try{r=await fetch(origin+'/index.html');html=await r.text();if(r.ok&&/<head[^>]*>/i.test(html))break;html='';why='index '+r.status;}catch(x){html='';why='fetch '+(x&&x.message);}await new Promise(z=>setTimeout(z,300));}}
    if(!html)return soft();
    return{statusCode:200,headers:{'content-type':'text/html; charset=utf-8','cache-control':'public, max-age=0, must-revalidate','netlify-cdn-cache-control':'public, s-maxage=300, stale-while-revalidate=3600'},body:html.replace(/<meta\s+(?:property|name)="(?:og|twitter):[^>]*>/gi,'').replace(/<meta\s+name="description"[^>]*>/i,'').replace(/<head[^>]*>/i,m=>m+tags+emb)};
  }catch(e){why='err '+(e&&e.message);return soft();}
};
