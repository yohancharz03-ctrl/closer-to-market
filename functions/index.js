const {onCall,onRequest,HttpsError}=require('firebase-functions/v2/https');
const {onDocumentCreated}=require('firebase-functions/v2/firestore');
const {onSchedule}=require('firebase-functions/v2/scheduler');
const admin=require('firebase-admin');(process.env.FIREBASE_SERVICE_ACCOUNT?require('../netlify/lib/init')():(admin.apps.length||admin.initializeApp()));
const db=admin.firestore(),F=admin.firestore.FieldValue,inc=F.increment,union=F.arrayUnion,DAY=864e5;
const FEE=.05,CASHBACK=.01,SHOP_FEE=10000,GIFT_SLOTS=15,GIFT_DAYS=30,FEE_DAYS=90,WD_MIN=50000,FREE_WD=2,selcom=a=>Math.max(500,Math.round(a*.015)); // makadirio ya Selcom
const FARE=require('./fare.js'); /* hesabu ya nauli (nakala sawa na public/fare.js) */
/* Nauli ya usafirishaji: inahesabiwa na SEVA kutoka umbali (eneo la mteja <-> duka) ili mteja asiweze kubadili bei. Muuzaji anaweza kuibadilisha baadaye kwa setDeliveryFee. */
const deliveryFor=(boss,f,d,loc,goods)=>{
  if(f==='Pickup')return{fee:0,mode:'pickup',km:0,est:false,region:'',stand:''};
  const q=FARE.quote({lat:boss.lat,lng:boss.lng,locMarked:boss.locMarked,region:boss.region,distanceKm:boss.distanceKm,fare:boss.fare},{lat:loc?loc.lat:null,lng:loc?loc.lng:null,region:String(d.region||'')},goods);
  let m=q.modes[String(d.mode||'')];if(!m||!m.ok)m=q.def?q.modes[q.def]:null;
  if(!m)return{fee:Math.max(0,Math.round(+boss.baseDeliveryFee||3000)),mode:'legacy',km:q.km,est:true,region:q.cReg,stand:''};
  return{fee:m.fee,mode:m.id,km:m.km,est:q.est,region:q.cReg,stand:m.stand||''};
};
const err=(c,m)=>new HttpsError(c,m),uidOf=r=>{if(!r.auth)throw err('unauthenticated','Ingia kwanza');const em=String(r.auth.token.email||'').toLowerCase();if(process.env.REQUIRE_VERIFIED_EMAIL!=='false'&&!r.auth.token.email_verified&&em!=='ctm2026@gmail.com')throw err('failed-precondition','Thibitisha email yako kwanza.');return r.auth.uid;};
const rid=()=>Date.now()*1000+Math.floor(Math.random()*1000),P=uid=>db.doc('private/'+uid),mk=()=>new Date().toISOString().slice(0,7);
const byId=(t,id)=>t.get(db.collection('accounts').where('id','==',+id).limit(1)).then(q=>{if(q.empty)throw err('not-found','Akaunti haipo');return q.docs[0];});
const note=(t,a,title,details,cat,x)=>{const id=rid();t.set(db.doc('notifs/'+id),Object.assign({id,toId:a.id,toUid:a.uid,title,category:cat||'Oda & Malipo',details,read:false,ts:Date.now()},x||{}));};
const led=(t,kind,amount,ref,n)=>{const id=rid();t.set(db.doc('ledger/'+id),{id,kind,amount,ref:String(ref||''),note:n||'',ts:Date.now()});};
const tx=(n,a)=>({t:n,a,n,ts:Date.now()});
const me=async(t,uid)=>{const s=await t.get(db.doc('accounts/'+uid));if(!s.exists)throw err('not-found','Akaunti haipo');return s;};
const wallet=async(t,uid)=>{const s=await t.get(P(uid));return s.exists?s.data():{walletBalance:0};};

exports.placeOrder=onCall(async req=>{const uid=uidOf(req),d=req.data||{},items=(d.items||[]).slice(0,50),f=d.fulfillment==='Pickup'?'Pickup':'Delivery',
  loc=d.loc&&isFinite(d.loc.lat)&&isFinite(d.loc.lng)?{lat:+d.loc.lat,lng:+d.loc.lng}:null,note0=String(d.note||'').replace(/[<>"'`]/g,'').slice(0,300);
  if(!items.length)throw err('invalid-argument','Kikapu ni tupu');
  return db.runTransaction(async t=>{const m=(await me(t,uid)).data(),qty={},offs=[];
    items.forEach(i=>{if(i.offerId){if(!/^\d+$/.test(String(i.offerId)))throw err('invalid-argument','Offer si sahihi');offs.push(String(i.offerId));}
      else{if(!/^\d+$/.test(String(i.id)))throw err('invalid-argument','Bidhaa si sahihi');qty[i.id]=(qty[i.id]||0)+Math.min(99,Math.max(1,Math.floor(i.qty||1)));}});
    const ps=await Promise.all(Object.keys(qty).map(id=>t.get(db.doc('products/'+id)))),os=await Promise.all(offs.map(id=>t.get(db.doc('offers/'+id)))),lines=[];
    for(const s of ps){if(!s.exists)throw err('not-found','Bidhaa haipo tena');const p=s.data(),q=qty[s.id];if(p.stock<q)throw err('failed-precondition',`${p.name}: stock haitoshi`);lines.push({p,q,ref:s.ref});}
    for(const s of os){if(!s.exists)throw err('not-found','Offer haipo');const o=s.data();if(o.endsAt<Date.now())throw err('failed-precondition','Offer imeisha muda');
      const pr=await t.get(db.doc('products/'+o.productId));if(!pr.exists||pr.data().stock<1)throw err('failed-precondition','Bidhaa ya offer imeisha');
      lines.push({p:{name:o.name+' (Live Offer)',price:o.price,image:o.image||'',vendorId:o.vendorId},q:1,ref:pr.ref,offer:true});}
    const groups={};for(const l of lines){if(l.p.vendorId===m.id)throw err('failed-precondition','Huwezi kununua bidhaa za duka lako');(groups[l.p.vendorId]=groups[l.p.vendorId]||[]).push(l);}
    const shops={};for(const vid of Object.keys(groups)){const v=(await byId(t,vid)).data();
      if(!(v.isApproved||(!v.suspended&&v.autoApproveAt<=Date.now()))||v.suspended||v.paidUntil<Date.now())throw err('failed-precondition',`${v.shopName} halipatikani kwa sasa`);
      shops[vid]={v,parent:v.role==='dalali'?(await byId(t,v.parentId)).data():null};}
    const ids=[];
    for(const [vid,g] of Object.entries(groups)){const {v,parent}=shops[vid],boss=parent||v,goods=g.reduce((s,x)=>s+x.p.price*x.q,0),dl=deliveryFor(boss,f,Object.assign({},d,{mode:(d.modes&&d.modes[vid])||d.mode}),loc,goods),total=goods+dl.fee,id='ORD-'+Math.floor(10000+Math.random()*90000),otp=String(Math.floor(1000+Math.random()*9000));
      const o={id,customerId:m.id,customerUid:uid,customerName:m.name,vendorId:boss.id,vendorUid:boss.uid,vendor:boss.shopName,date:new Date().toLocaleDateString('en-GB'),ts:Date.now(),items:g.map(x=>x.p.name+(x.q>1?' x'+x.q:'')).join(', '),productImg:g[0].p.image||'',total,goods,deliveryFee:dl.fee,deliveryMode:dl.mode,distanceKm:dl.km,deliveryEst:dl.est,destRegion:dl.region,stand:dl.stand,feeBy:'auto',negotiate:!!d.negotiate,status:'Inasubiri Malipo',stage:1,payStatus:'PENDING',fulfillment:f,isConfirmedByOtp:false,loc,note:note0,isOffer:g.some(x=>x.offer)};
      if(parent){o.brokerId=v.id;o.brokerUid=v.uid;o.brokerName=v.name;o.commission=Math.round(goods*v.pct/100);}
      t.set(db.doc('orders/'+id),o);t.set(db.doc('orderSecrets/'+id),{customerUid:uid,otp});
      g.forEach(x=>t.update(x.ref,{stock:inc(-x.q)}));
      note(t,m,'Oda Mpya Imethibitishwa',`Oda ${id} kutoka ${boss.shopName}. OTP yako: [ ${otp} ]. Mpe muuzaji mzigo ukifika.`);
      if(d.negotiate&&f==='Delivery')note(t,boss,'Mteja Anaomba Kujadili Nauli',`${m.name} ameagiza oda ${id} na anataka kujadili nauli (sasa TZS ${dl.fee.toLocaleString()}). Fungua Oda, badilisha nauli kisha mjulishe; atalipa baada ya hapo.`);
      if(parent)note(t,v,'Oda kupitia Duka Lako',`Oda ${id}: commission TZS ${o.commission.toLocaleString()} baada ya mzigo kufika.`);ids.push(id);}
    return {orders:ids};});});

/* Muuzaji (mwenye duka) anabadilisha nauli ya oda ambayo bado haijalipwa (mf. baada ya kujadiliana na mteja). Jumla ya oda inabadilika. */
exports.setDeliveryFee=onCall(async req=>{const uid=uidOf(req),dd=req.data||{},fee=Math.round(+dd.fee);
  if(!(fee>=0&&fee<=500000))throw err('invalid-argument','Nauli iwe kati ya TZS 0 na 500,000');
  const ref=db.doc('orders/'+String(dd.orderId||''));
  return db.runTransaction(async t=>{const o=(await t.get(ref)).data();
    if(!o||o.vendorUid!==uid)throw err('permission-denied','Si oda ya duka lako');
    if(o.payStatus!=='PENDING')throw err('failed-precondition','Oda imeshalipiwa - nauli haiwezi kubadilishwa tena');
    if(o.fulfillment!=='Delivery')throw err('failed-precondition','Oda hii ni ya kufuata dukani (Pickup)');
    const goods=typeof o.goods==='number'?o.goods:o.total-(o.deliveryFee||0),total=goods+fee,c=await byId(t,o.customerId);
    t.update(ref,{deliveryFee:fee,total,goods,feeBy:'vendor',feeAt:Date.now(),negotiate:false});
    note(t,c.data(),'Nauli Imebadilishwa',`${o.vendor} amebadilisha nauli ya oda ${o.id} kuwa TZS ${fee.toLocaleString()}. Jumla mpya: TZS ${total.toLocaleString()}. Fungua Oda Zangu ulipe.`);
    return {ok:true,total};});});

exports.shipOrder=onCall(async req=>{const uid=uidOf(req),ref=db.doc('orders/'+req.data.orderId);
  return db.runTransaction(async t=>{const o=(await t.get(ref)).data();if(!o||o.vendorUid!==uid||o.stage!==2)throw err('failed-precondition','Oda haiwezi kutumwa');
    const c=await byId(t,o.customerId);t.update(ref,{stage:3,status:o.riderUid?'Boda Yuko Njiani':'Njiani (Imetumwa)',...(o.dispatch==='open'?{dispatch:'none'}:{})});if(o.dispatch==='open')t.delete(db.doc('jobs/'+o.id));note(t,c.data(),'Mzigo Wako Uko Njiani',`${o.vendor} ametuma oda ${o.id}${o.riderUid?' kupitia boda '+(o.riderName||''):''}. Mpe OTP yako mzigo ukifika (${o.riderUid?'kwa boda':'kwa muuzaji'}).`);return {ok:true};});});

exports.confirmDelivery=onCall(async req=>{const uid=uidOf(req),{orderId,otp}=req.data||{},ref=db.doc('orders/'+orderId);
  return db.runTransaction(async t=>{const o=(await t.get(ref)).data(),sec=(await t.get(db.doc('orderSecrets/'+orderId))).data();
    if(!o||o.stage!==3||o.credited)throw err('failed-precondition','Oda haiko tayari kuthibitishwa');
    const viaRider=!!o.riderUid;if(viaRider?o.riderUid!==uid:o.vendorUid!==uid)throw err('permission-denied',viaRider?'Boda aliyepewa oda hii tu ndiye anaweza kuingiza OTP':'Si oda ya duka lako');
    if(viaRider&&(sec&&(sec.lockUntil||0)>Date.now()))throw err('resource-exhausted','Umekosea OTP mara nyingi. Subiri dakika '+Math.ceil((sec.lockUntil-Date.now())/60000)+' ujaribu tena.');
    if(!sec||String(otp).trim()!==sec.otp){if(viaRider&&sec){const f=(sec.fails||0)+1;t.update(db.doc('orderSecrets/'+orderId),f>=5?{fails:0,lockUntil:Date.now()+30*60000}:{fails:f});return {ok:false,error:'OTP si sahihi'+(f>=5?'. Umezuiwa dakika 30.':' (majaribio '+f+'/5)')};}throw err('permission-denied','OTP si sahihi');}
    const vuid=o.vendorUid,rdAcc=viaRider?await t.get(db.doc('accounts/'+o.riderUid)):null;
    const v=(await t.get(db.doc('accounts/'+vuid))).data(),b=o.brokerId?await byId(t,o.brokerId):null,c=(await byId(t,o.customerId)).data(),ad=await t.get(db.collection('accounts').where('role','==','admin').limit(1));
    /* MAKATO: 5% ya CTM kila mauzo (kawaida). Duka lenye MKOPO (registrationDebt>0) linakatwa pia 5% ya mkopo => jumla 10% hadi deni liishe. Mwenye duka anapata kiasi kamili baada ya makato yote. */
    const debt0=Math.max(0,v.registrationDebt||0),base=(typeof o.goods==='number'?o.goods:o.total),fee=Math.round(base*FEE),loanCut=Math.min(Math.round(base*FEE),debt0),debtLeft=debt0-loanCut,cleared=loanCut>0&&debtLeft<=0;
    const rdFee=viaRider?Math.max(0,o.deliveryFee||0):0,rate=viaRider?rcut(rdAcc&&rdAcc.exists?rdAcc.data().completedTrips:0):0,dCut=Math.round(rdFee*rate),owed=viaRider&&rdAcc&&rdAcc.exists?Math.max(0,rdAcc.data().riderDebt||0):0,share=Math.round((rdFee-dCut)*RIDER_DEBT_SHARE),ded=Math.min(owed,share),riderPay=rdFee-dCut-ded,tot=o.total-rdFee,com=Math.min(o.commission||0,tot-fee-loanCut),net=tot-fee-loanCut-com;
    t.update(ref,{stage:4,status:'Imekamilika (Delivered)',isConfirmedByOtp:true,credited:true,fee,loanCut,netToShop:net,...(viaRider?{riderPay,riderCut:dCut}:{})});
    if(loanCut>0)t.update(db.doc('accounts/'+vuid),{registrationDebt:debtLeft,totalPaidTowardDebt:inc(loanCut),paymentStatus:cleared?'paid':'loan'});
    t.set(P(vuid),{walletBalance:inc(net),tx:union(tx('Mauzo '+o.id,net))},{merge:true});
    if(viaRider){if(rdAcc.exists){t.set(P(o.riderUid),{walletBalance:inc(riderPay),tx:union(tx('Nauli ya oda '+o.id,riderPay))},{merge:true});t.update(rdAcc.ref,{completedTrips:inc(1),...(ded>0?{riderDebt:inc(-ded)}:{})});}t.delete(db.doc('jobs/'+orderId));t.delete(db.doc('riderLoc/'+orderId));led(t,'delivery_cut',dCut,o.id,'Makato '+Math.round(rate*100)+'% ya nauli oda '+o.id);}
    if(b){t.set(P(b.data().uid),{walletBalance:inc(com),tx:union(tx('Commission '+o.id,com))},{merge:true});note(t,b.data(),'Commission Imeingia',`TZS ${com.toLocaleString()} kutoka oda ${o.id}`);}
    if(!ad.empty&&fee+loanCut+dCut+ded>0)t.set(P(ad.docs[0].id),{walletBalance:inc(fee+loanCut+dCut+ded),tx:union(tx('Mapato '+o.id,fee+loanCut+dCut+ded))},{merge:true});
    if(viaRider&&rdAcc&&rdAcc.exists)note(t,rdAcc.data(),'Nauli Imeingia 🏍',`Oda ${o.id}: TZS ${riderPay.toLocaleString()} imeingia kwenye Wallet yako (nauli TZS ${rdFee.toLocaleString()} - makato ya CTM ${Math.round(rate*100)}% TZS ${dCut.toLocaleString()}${ded>0?' - malipo ya kujiunga TZS '+ded.toLocaleString()+' (deni lililobaki TZS '+(owed-ded).toLocaleString()+')':''}).`);
    led(t,'order_fee',fee,o.id,'Makato 5% oda '+o.id);if(loanCut>0)led(t,'loan_repay',loanCut,o.id,'Malipo ya mkopo (5%) oda '+o.id);
    const lt=loanCut?` Makato ya mkopo 5%: TZS ${loanCut.toLocaleString()}. ${cleared?'Mkopo wako umekwisha! Sasa unakatwa 5% tu.':'Deni la mkopo limesalia TZS '+debtLeft.toLocaleString()+'.'}`:'';
    note(t,v,'Oda Imekamilika',`Oda ${o.id}: TZS ${tot.toLocaleString()}. Makato 5% ya CTM: TZS ${fee.toLocaleString()}.${lt}${com?' Commission TZS '+com.toLocaleString()+'.':''} TZS ${net.toLocaleString()} imeingia kwenye Wallet yako.`);
    if(!ad.empty&&loanCut>0)note(t,ad.docs[0].data(),cleared?'Mkopo wa Duka Umelipwa Wote':'Malipo ya Mkopo wa Duka',`${v.shopName}: makato ya mkopo TZS ${loanCut.toLocaleString()} (oda ${o.id}). ${cleared?'Deni limekwisha.':'Deni limesalia TZS '+debtLeft.toLocaleString()+'.'}`,'Usajili');
    note(t,c,'Asante kwa Kununua',`Oda ${o.id} imekamilika.`);return {ok:true};});});

/* ================= BODA (RIDERS) ================= */
const RIDER_FREE_SLOTS=50,RIDER_JOIN_FEE=5000,RIDER_DEBT_SHARE=.5,RIDER_CUT=.05,RIDER_CUT2=.10,PROMO_TRIPS=50,NEW_TRIPS=5,NEW_MAX=100000,rcut=n=>(n||0)>=PROMO_TRIPS?RIDER_CUT2:RIDER_CUT; /* makato ya CTM kwenye nauli: 5% kwa safari 50 za kwanza za boda, kisha 10% */
const lc=s=>String(s||'').trim().toLowerCase();
const getRider=async(t,id,byUid)=>{const q=await t.get(db.collection('accounts').where(byUid?'uid':'id','==',byUid?id:+id).limit(1));if(q.empty)throw err('not-found','Boda hapatikani');const d=q.docs[0],a=d.data();if(a.role!=='rider')throw err('failed-precondition','Si akaunti ya boda');return d;};
const riderOk=(r,o)=>{if(!r.isVerified)throw err('failed-precondition','Boda huyu hajathibitishwa na admin');if(lc(r.region)!==lc(o.shopRegion||o.region))throw err('failed-precondition','Boda yuko mkoa tofauti na duka');if((r.completedTrips||0)<NEW_TRIPS&&(o.goods||o.total)>NEW_MAX)throw err('failed-precondition','Boda mpya (chini ya safari '+NEW_TRIPS+') anaruhusiwa oda hadi TZS '+NEW_MAX.toLocaleString()+' tu');};
const shopRegion=a=>a.region||(a.selectedRegions&&a.selectedRegions[0])||'';
const assign=async(t,ref,o,rd,mode)=>{const ra=rd.data(),rp=await t.get(P(ra.uid)),cp=await t.get(P(o.customerUid)),c=await byId(t,o.customerId);
  t.update(ref,{riderId:ra.id,riderUid:ra.uid,riderName:ra.name||'Boda',riderPhone:(rp.exists&&rp.data().phone)||'',riderPlate:ra.plate||'',customerPhone:(cp.exists&&cp.data().phone)||'',dispatch:'assigned',riderAt:Date.now(),status:'Boda Amepatikana'});
  t.delete(db.doc('jobs/'+o.id));
  note(t,ra,'Umepewa Oda 🏍',`Oda ${o.id} kutoka ${o.vendor}. Nenda dukani, chukua mzigo, kisha mfikishie mteja na uingize OTP yake ukifika. Fungua Kazi za Boda.`,'Oda & Malipo');
  note(t,c.data(),'Boda Amepatikana 🏍',`${ra.name||'Boda'} (pikipiki ${ra.plate||'-'}) atakuletea oda ${o.id}. Mpe OTP yako mzigo ukifika tu.`,'Oda & Malipo');};
const dispatchable=o=>{if(!o||o.stage!==2||o.payStatus==='PENDING')throw err('failed-precondition','Oda haijalipiwa au haiko tayari kutumwa');if(o.fulfillment!=='Delivery'||!['boda','legacy'].includes(o.deliveryMode||'legacy'))throw err('failed-precondition','Oda hii haihitaji boda (Pickup/gari/basi)');if(o.riderUid)throw err('failed-precondition','Oda ina boda tayari');};
/* Mwenye duka: kumpa boda mmoja moja kwa moja (riderId) au kuiacha wazi (open) boda yeyote wa mkoa aikubali. */
exports.dispatchOrder=onCall(async req=>{const uid=uidOf(req),{orderId,riderId,open}=req.data||{},ref=db.doc('orders/'+orderId);
  return db.runTransaction(async t=>{const o=(await t.get(ref)).data();if(!o||o.vendorUid!==uid)throw err('permission-denied','Si oda ya duka lako');dispatchable(o);
    const sh=(await t.get(db.doc('accounts/'+uid))).data(),boss=sh.role==='dalali'?(await byId(t,sh.parentId)).data():sh,region=shopRegion(boss);
    o.shopRegion=region;
    if(riderId){const rd=await getRider(t,riderId);if(!rd.data().isOnline)throw err('failed-precondition','Boda huyu hayuko Online sasa');riderOk(rd.data(),o);await assign(t,ref,o,rd);return {ok:true,assigned:rd.data().name};}
    if(open){const rq=await t.get(db.collection('accounts').where('role','==','rider').where('region','==',region).where('isVerified','==',true).where('isOnline','==',true).limit(30));
    /* V71: boda aliye na kazi inayoendelea hapigiwi (anayepigiwa ni aliye 'free' tu) */
    const busy=new Set();for(const d of rq.docs){const ob=await t.get(db.collection('orders').where('riderUid','==',d.data().uid).limit(8));if(ob.docs.some(x=>{const z=x.data();return z.stage!==undefined&&z.stage<4;}))busy.add(d.id);}
    const freeRq0=rq.docs.filter(d=>!busy.has(d.id)),freeRq=freeRq0.length?freeRq0:rq.docs; /* kama wote wana kazi, wapigie wote ili oda isipotee */
      t.set(db.doc('jobs/'+orderId),{orderId,state:'open',region,shopName:boss.shopName||'',shopLoc:boss.location||'',shopLat:+boss.lat||0,shopLng:+boss.lng||0,locMarked:!!boss.locMarked,destRegion:o.destRegion||'',km:o.distanceKm||0,fee:o.deliveryFee||0,riderPay:Math.round((o.deliveryFee||0)*(1-RIDER_CUT)),goods:o.goods||o.total,vendorUid:uid,ts:Date.now()});
      t.update(ref,{dispatch:'open',shopRegion:region});
      freeRq.forEach(d=>note(t,d.data(),'Kazi Mpya ya Boda 🏍',`Oda mpya kutoka ${boss.shopName||'duka'} (${boss.location||region}). Nauli TZS ${(o.deliveryFee||0).toLocaleString()}. Fungua Kazi za Boda uikubali kabla ya wengine.`,'Oda & Malipo'));
      return {ok:true,open:true,notified:freeRq.length};}
    throw err('invalid-argument','Chagua boda au iache wazi');});});
/* Boda: kukubali kazi wazi. Wa kwanza anapata (transaction). */
exports.acceptJob=onCall(async req=>{const uid=uidOf(req),{orderId}=req.data||{},ref=db.doc('orders/'+orderId),jr=db.doc('jobs/'+orderId);
  return db.runTransaction(async t=>{const rd=await getRider(t,uid,true),j=await t.get(jr),o=(await t.get(ref)).data();
    if(!j.exists||j.data().state!=='open'||!o||o.riderUid||o.stage!==2)throw err('aborted','Kazi hii imeshachukuliwa na boda mwingine');
    if(!rd.data().isOnline)throw err('failed-precondition','Washa Online kwanza');
    o.shopRegion=j.data().region;riderOk(rd.data(),o);
    const vend=await byId(t,o.vendorId);
    await assign(t,ref,o,rd);note(t,vend.data(),'Boda Amekubali Oda 🏍',`${rd.data().name} (pikipiki ${rd.data().plate||'-'}) anakuja kuchukua oda ${o.id}. Mkabidhi mzigo kisha bonyeza "Nimemkabidhi Mzigo".`,'Oda & Malipo');
    return {ok:true};});});
/* Boda au mwenye duka: kuachia/kuondoa boda kabla mzigo haujakabidhiwa */
exports.releaseRider=onCall(async req=>{const uid=uidOf(req),{orderId}=req.data||{},ref=db.doc('orders/'+orderId);
  return db.runTransaction(async t=>{const o=(await t.get(ref)).data();if(!o||!o.riderUid||o.stage!==2)throw err('failed-precondition','Haiwezekani kuondoa boda sasa');
    const byRider=o.riderUid===uid;if(!byRider&&o.vendorUid!==uid)throw err('permission-denied','Huna ruhusa');
    const rd=await byId(t,o.riderId),vend=await byId(t,o.vendorId);
    t.update(ref,{riderId:F.delete(),riderUid:F.delete(),riderName:F.delete(),riderPhone:F.delete(),riderPlate:F.delete(),customerPhone:F.delete(),dispatch:'none',status:'Inaandaliwa'});
    note(t,byRider?vend.data():rd.data(),byRider?'Boda Ameachia Oda':'Umeondolewa Kwenye Oda',byRider?`Boda ameachia oda ${o.id}. Tafuta boda mwingine.`:`Mwenye duka ameondoa uteuzi wako kwenye oda ${o.id}.`,'Oda & Malipo');
    return {ok:true};});});
/* Boda mpya akishajisajili: wajulishe admin (mara moja tu) */
exports.riderApplied=onCall(async req=>{const uid=uidOf(req);
  return db.runTransaction(async t=>{const a=(await me(t,uid)).data();if(a.role!=='rider'||a.isVerified||a.riderNotified)return {ok:true};
    const ad=await t.get(db.collection('accounts').where('role','==','admin').limit(5));
    ad.forEach(d=>note(t,d.data(),'Boda Mpya Anasubiri Uhakiki 🏍',`${a.name} (pikipiki ${a.plate||'-'}, ${a.region||''} - ${a.zone||''}) amejisajili. Hakiki kitambulisho chake: Admin > Boda.`,'Usajili'));
    t.update(db.doc('accounts/'+uid),{riderNotified:true});return {ok:true,n:ad.size};});});
/* Admin: kuthibitisha / kukataa boda */
exports.verifyRider=onCall(async req=>{const uid=uidOf(req),{id,ok,reason}=req.data||{};
  return db.runTransaction(async t=>{const a=(await me(t,uid)).data();if(a.role!=='admin')throw err('permission-denied','Admin tu');
    const rd=await getRider(t,id),r=rd.data(),cfg=db.doc('config/riderSlots'),cs=await t.get(cfg),used=cs.exists?(cs.data().n||0):0,upd={isVerified:!!ok,riderStatus:ok?'verified':'rejected',isOnline:false,riderNote:ok?'':String(reason||'').slice(0,200)};
    let msg;
    if(ok&&!r.slotGiven){if(used<RIDER_FREE_SLOTS){upd.slotGiven=true;upd.riderDebt=0;t.set(cfg,{n:used+1},{merge:true});msg='Hongera! Wewe ni boda wa '+(used+1)+' kati ya '+RIDER_FREE_SLOTS+' wa kwanza: unajiunga BURE.';}
      else{upd.slotGiven=true;upd.riderDebt=RIDER_JOIN_FEE;msg='Ada ya kujiunga ni TZS '+RIDER_JOIN_FEE.toLocaleString()+' mara moja, inakatwa nusu ya kila nauli unayopata hadi ikamilike.';}}
    else if(ok)msg='Umerudishiwa uthibitisho.';
    t.update(rd.ref,upd);
    note(t,r,ok?'Umethibitishwa kuwa Boda ✅':'Ombi la Boda Limekataliwa',ok?(msg+' Washa Online ukubali kazi. Safari 5 za kwanza: oda hadi TZS '+NEW_MAX.toLocaleString()+'.'):('Sababu: '+(String(reason||'taarifa hazitoshi').slice(0,200))),'Usajili');
    return {ok:true};});});
const NETS=['M-Pesa','Tigo Pesa','Airtel Money','HaloPesa','T-Pesa'];
/* Namba ya kupokea pesa (Lipa Namba/simu) + jina la mtandao. Inahifadhiwa kwenye private/{uid}.payout (si public). Kuweka/kubadili kunahitaji PIN ya wallet (fn.js). Admin na mwenye akaunti wanapata taarifa ya mabadiliko. */
exports.setPayout=onCall(async req=>{const uid=uidOf(req),d=req.data||{},net=String(d.network||''),num=String(d.number||'').replace(/[\s-]/g,''),nm=String(d.name||'').replace(/[<>"'`]/g,'').trim().slice(0,60);
  if(!NETS.includes(net))throw err('invalid-argument','Chagua mtandao: '+NETS.join(', '));if(!/^\d{5,12}$/.test(num))throw err('invalid-argument','Namba iwe tarakimu 5 hadi 12 (Lipa Namba au namba ya simu).');if(nm.length<3)throw err('invalid-argument','Weka jina la akaunti ya namba hiyo.');
  return db.runTransaction(async t=>{const m=(await me(t,uid)).data(),w=await wallet(t,uid);if(!['vendor','dalali','admin','rider'].includes(m.role))throw err('permission-denied','Akaunti hii haipokei pesa');
    const ad=await t.get(db.collection('accounts').where('role','==','admin')),old=w.payout;
    t.set(P(uid),{payout:{network:net,number:num,name:nm,ts:Date.now()}},{merge:true});
    note(t,m,old?'Namba ya Kupokea Pesa Imebadilishwa':'Namba ya Kupokea Pesa Imewekwa',`${net} ${num} (${nm}). Kama si wewe, wasiliana na CTM mara moja.`,'Malipo');
    if(old)ad.forEach(x=>{if(x.id!==uid)note(t,x.data(),'Mtumiaji Amebadili Namba ya Kupokea Pesa',`${m.shopName||m.name} (${m.name}) amebadili kutoka ${old.network} ${old.number} kwenda ${net} ${num}.`,'Malipo');});
    return {ok:true,payout:{network:net,number:num,name:nm}};});});

exports.withdraw=onCall(async req=>{const uid=uidOf(req),a=Math.floor(+req.data.amount);
  return db.runTransaction(async t=>{const m=(await me(t,uid)).data(),w=await wallet(t,uid);
    if(!['vendor','dalali','admin','rider'].includes(m.role))throw err('permission-denied','Akaunti hii haiwezi kutoa pesa');
    if(!w.payout||!w.payout.number)throw err('failed-precondition','Weka Lipa Namba ya kupokea pesa (na jina la mtandao) kwanza.');
    const ad=await t.get(db.collection('accounts').where('role','==','admin')),fee=0;
    if(!(a>=1000)||a+fee>(w.walletBalance||0))throw err('failed-precondition','Kiasi si sahihi au salio halitoshi (makato: TZS '+fee+')');
    const id=rid();
    t.set(P(uid),{walletBalance:inc(-a),tx:union(tx('Withdraw',-a))},{merge:true});
    t.set(db.doc('withdrawals/'+id),{id,uid,accountId:m.id,role:m.role,name:m.name,shopName:m.shopName||'',phone:m.phone||'',amount:a,fee,payout:{network:w.payout.network||'',number:w.payout.number||'',name:w.payout.name||''},status:m.role==='admin'?'paid':'pending',...(m.role==='admin'?{paidAt:Date.now(),paidBy:uid}:{}),ts:Date.now()});
    if(m.role==='admin')return {ok:true,fee,admin:true};
    ad.forEach(x=>note(t,x.data(),'Ombi la Kutoa Pesa',`${m.shopName||m.name} (${m.name}) anaomba TZS ${a.toLocaleString()} atumiwe ${w.payout.network} ${w.payout.number} (${w.payout.name}). Bonyeza Thibitisha (baada ya kutuma pesa) au Kataa hapa chini.`,'Malipo',{act:{k:'wd',id}}));
    note(t,m,'Ombi la Kutoa Pesa Limepokelewa',`TZS ${a.toLocaleString()} itatumwa ${w.payout.network} ${w.payout.number}. Utapata taarifa ikitumwa.`,'Malipo');
    return {ok:true,fee};});});

exports.payFee=onCall(async req=>{const uid=uidOf(req);
  return db.runTransaction(async t=>{const s=await me(t,uid),m=s.data(),w=await wallet(t,uid),bal=w.walletBalance||0;
    if(!['vendor','dalali'].includes(m.role))throw err('failed-precondition','Akaunti hii haina ada ya duka');
    const ad=await t.get(db.collection('accounts').where('role','==','admin').limit(1)),adm=ad.empty?null:ad.docs[0],debt=m.registrationDebt||0;
    if(debt>0){ // lipa deni la mkopo kutoka wallet
      const use=Math.min(bal,debt);if(use<1)throw err('failed-precondition','Wallet haina fedha. Tumia Namba ya Malipo.');const nd=debt-use;
      t.set(P(uid),{walletBalance:inc(-use),tx:union(tx('Malipo ya mkopo',-use))},{merge:true});t.update(s.ref,{registrationDebt:nd,totalPaidTowardDebt:inc(use),...(nd<=0?{paymentStatus:'paid'}:{})});
      if(adm){t.set(P(adm.id),{walletBalance:inc(use),tx:union(tx('Malipo ya mkopo '+(m.shopName||''),use))},{merge:true});note(t,adm.data(),'Malipo ya Mkopo',`${m.shopName} amelipa TZS ${use.toLocaleString()} (wallet). ${nd<=0?'Mkopo umekwisha.':'Deni limesalia TZS '+nd.toLocaleString()+'.'}`,'Usajili');}
      led(t,'loan_repay',use,m.shopName,'Malipo ya mkopo (wallet)');note(t,m,'Malipo ya Mkopo',nd<=0?'Hongera! Mkopo wako umekwisha.':`Umelipa TZS ${use.toLocaleString()}. Deni limesalia TZS ${nd.toLocaleString()}.`,'Usajili');return {ok:true,debtLeft:nd};}
    if(bal<SHOP_FEE)throw err('failed-precondition','Wallet haina TZS 10,000');
    if(adm)t.set(P(adm.id),{walletBalance:inc(SHOP_FEE),tx:union(tx('Ada ya duka '+(m.shopName||''),SHOP_FEE))},{merge:true});
    t.set(P(uid),{walletBalance:inc(-SHOP_FEE),tx:union(tx('Ada ya duka (miezi 3)',-SHOP_FEE))},{merge:true});t.update(s.ref,{paidUntil:Math.max(m.paidUntil||0,Date.now())+FEE_DAYS*DAY,...(m.role==='vendor'?{paymentStatus:'paid'}:{})});led(t,'shop_fee',SHOP_FEE,m.shopName,'Ada ya duka');
    if(adm)note(t,adm.data(),'Ada ya Duka Imelipwa',`${m.shopName} amelipa TZS 10,000 (wallet). Muda umeongezwa siku ${FEE_DAYS}.`,'Usajili');return {ok:true};});});

/* Wakati wa kujisajili: maduka 15 ya kwanza = ZAWADI ya mwezi 1 (si VIP; 5% ya mauzo inakatwa kama kawaida). Wanaofuata wanaanza 'pending' (duka halionekani sokoni) hadi walipe TZS 10,000 (miezi 3) au wachukue mkopo (/api/loan). Haihitaji email ithibitishwe. */
exports.setFeePlan=onCall(async req=>{const uid=uidOf(req); // inahitaji email iliyothibitishwa (inazuia akaunti feki kumaliza nafasi za zawadi)
  return db.runTransaction(async t=>{const s=await me(t,uid),m=s.data();if(m.role!=='vendor')throw err('failed-precondition','Mpango huu ni kwa wenye maduka tu');
    if(m.paymentStatus||!m.needsPlan)return {status:m.paymentStatus||'legacy',debt:m.registrationDebt||0,giftNo:m.giftNo||0}; // akaunti za zamani hazibadilishwi
    const cr=db.doc('config/gift'),c=await t.get(cr),n=(c.exists&&c.data().count)||0,ad=await t.get(db.collection('accounts').where('role','==','admin').limit(1)),adm=ad.empty?null:ad.docs[0].data();
    if(n<GIFT_SLOTS){t.set(cr,{count:n+1},{merge:true});t.update(s.ref,{needsPlan:false,paymentStatus:'gift',giftNo:n+1,registrationDebt:0,totalPaidTowardDebt:0,paidUntil:Date.now()+GIFT_DAYS*DAY});
      note(t,m,'Zawadi ya Mwezi 1 Bure 🎁',`Duka lako ni la ${n+1} kati ya ${GIFT_SLOTS} la zawadi: mwezi 1 bila kulipa ada. 5% ya kila mauzo inakatwa kama kawaida. Baada ya mwezi 1, ada ni TZS 10,000 kwa miezi 3 (au mkopo).`,'Usajili');
      if(adm)note(t,adm,'Duka la Zawadi Limejiunga',`${m.shopName} (${m.name}) ni duka la zawadi namba ${n+1}/${GIFT_SLOTS} (mwezi 1 bure).`,'Usajili');return {status:'gift',giftNo:n+1};}
    t.update(s.ref,{needsPlan:false,paymentStatus:'pending',registrationDebt:0,totalPaidTowardDebt:0,paidUntil:Date.now()});
    note(t,m,'Karibu! Kamilisha Ada ya Usajili',`Ada ya usajili ni TZS 10,000 kwa miezi 3. Lipa moja kwa moja, au pokea mkopo ili duka lako lionekane sokoni.`,'Usajili');
    if(adm)note(t,adm,'Muuzaji Mpya Anasubiri Ada',`${m.shopName} (${m.name}) amejisajili; anasubiri kulipa TZS 10,000 au kuchukua mkopo.`,'Usajili');return {status:'pending',debt:0};});});

exports.setVendorApproval=onCall(async req=>{const uid=uidOf(req);
  return db.runTransaction(async t=>{if((await me(t,uid)).data().role!=='admin')throw err('permission-denied','Admin tu');
    const v=await byId(t,req.data.id);t.update(v.ref,{isApproved:!!req.data.approved,suspended:!req.data.approved});return {ok:true};});});

exports.approveBroker=onCall(async req=>{const uid=uidOf(req);
  return db.runTransaction(async t=>{const m=(await me(t,uid)).data(),b=await byId(t,req.data.id);if(b.data().parentId!==m.id)throw err('permission-denied','Si dalali wako');
    t.update(b.ref,{isApproved:true});note(t,b.data(),'Akaunti ya Dalali Imefunguliwa',`${m.shopName} amekubali.`);return {ok:true};});});

exports.acceptRequest=onCall(async req=>{const uid=uidOf(req),rr=db.doc('requests/'+req.data.requestId);
  return db.runTransaction(async t=>{const m=(await me(t,uid)).data(),r=(await t.get(rr)).data();if(!r||r.vendorId!==m.id||r.status!=='pending')throw err('failed-precondition','Ombi si sahihi');
    const ps=await t.get(db.doc('products/'+r.productId)),p=ps.data(),bd=(await byId(t,r.brokerId)).data();if(bd.suspended)throw err('failed-precondition','Dalali amesimamishwa');
    const ex=await t.get(db.collection('products').where('vendorId','==',bd.id).where('parentProductId','==',r.productId).limit(1));
    if(!req.data.accept){t.update(rr,{status:'rejected'});note(t,bd,'Ombi la Bidhaa Limekataliwa',p.name);return {ok:true};}
    if(!p||p.stock<r.qty)throw err('failed-precondition','Stock haitoshi');
    t.update(ps.ref,{stock:inc(-r.qty)});
    if(ex.empty){const id=rid();t.set(db.doc('products/'+id),Object.assign({},p,{id,stock:r.qty,vendorId:bd.id,shopName:bd.shopName,parentProductId:r.productId,isWishlisted:false}));}else t.update(ex.docs[0].ref,{stock:inc(r.qty)});
    t.update(rr,{status:'accepted'});note(t,bd,'Ombi la Bidhaa Limekubaliwa',`${p.name} x${r.qty}`);return {ok:true};});});

/* Webhook ya mobile money. Secret: firebase functions:secrets:set WEBHOOK_SECRET */
exports.depositWebhook=onRequest({secrets:['WEBHOOK_SECRET']},async(q,s)=>{
  if(q.get('x-secret')!==process.env.WEBHOOK_SECRET)return s.status(403).send('no');
  const {uid,amount,ref}=q.body||{};if(!uid||!(amount>0)||!ref)return s.status(400).send('bad');
  await db.runTransaction(async t=>{const d=db.doc('deposits/'+ref);if((await t.get(d)).exists)return;t.set(d,{uid,amount,ts:Date.now()});t.set(P(uid),{walletBalance:inc(+amount),tx:union(tx('Deposit',+amount))},{merge:true});});
  s.send('ok');});

/* Cashback: kila mtu ana mzunguko wake wa mwezi unaoanza siku aliyojiunga (joined). Siku ya mzunguko wake inapofika, anapewa
   cashback ya shughuli zilizokamilika za mwezi uliopita: mwenye duka tu 2% ya jumla ya pesa alizopokea kutokana na mauzo (aliyelipa ada; ofa ya bure haipati).
   Mwezi bila shughuli = hakuna cashback. Inatoka Wallet ya admin. Inaendeshwa kila siku. */
const CB={customer:0,vendor:.02,rider:0},CBN={customer:'mteja',vendor:'mwenye duka (2% ya jumla ya pesa ulizopokea)',rider:'boda'}; /* sasa ni wenye duka tu; mteja/boda wanaweza kuwashwa baadaye kwa kubadilisha CB */
const lastDay=(y,m)=>new Date(y,m+1,0).getDate();
const joinDay=a=>{const m=String(a.joined||'').match(/^(\d{1,2})\//);return m?Math.min(31,Math.max(1,+m[1])):1;};
const cycleDay=(jd,y,m)=>Math.min(jd,lastDay(y,m));
exports.dailyCashback=onSchedule({schedule:'0 3 * * *',timeZone:'Africa/Dar_es_Salaam'},async()=>{
  const n=new Date(new Date().toLocaleString('en-US',{timeZone:'Africa/Dar_es_Salaam'})),Y=n.getFullYear(),Mo=n.getMonth(),D=n.getDate(),today=new Date(Y,Mo,D).getTime(),
    pm=Mo===0?11:Mo-1,py=Mo===0?Y-1:Y,stamp=n.toISOString().slice(0,10),orders=[];
  (await db.collection('orders').where('ts','>=',today-33*864e5).where('ts','<',today).get()).forEach(d=>{const o=d.data();if(o.credited)orders.push(o);});
  const uids=new Set();orders.forEach(o=>{[o.customerUid,o.vendorUid,o.riderUid].forEach(u=>u&&uids.add(u));});
  for(const uid of uids){const as=await db.doc('accounts/'+uid).get();if(!as.exists)continue;const acc=as.data(),jd=joinDay(acc);
    if(cycleDay(jd,Y,Mo)!==D)continue;const from=new Date(py,pm,cycleDay(jd,py,pm)).getTime(),sums={};
    const add=(k,v)=>{if(v>0)sums[k]=(sums[k]||0)+v;};
    orders.forEach(o=>{if(o.ts<from||o.ts>=today)return;const fee=Math.max(0,o.deliveryFee||0);if(o.customerUid===uid)add('customer',o.total);if(o.vendorUid===uid)add('vendor',o.netToShop>0?o.netToShop:0); /* jumla ya pesa alizopokea (baada ya makato) */if(o.riderUid===uid)add('rider',fee);});
    for(const [kind,tot] of Object.entries(sums)){const pct=CB[kind],amt=Math.round(tot*pct);if(amt<=0)continue;
      if(kind==='vendor'&&acc.paymentStatus!=='paid')continue; /* maduka ya ofa ya bure (gift) au yasiyolipa ada hayapati cashback */
      await db.runTransaction(async t=>{const d=db.doc('cashback/'+stamp+'_'+kind+'_'+uid);if((await t.get(d)).exists)return;
        const adq=await t.get(db.collection('accounts').where('role','==','admin').limit(1)),lab='Cashback '+Math.round(pct*100)+'% (mzunguko wako wa mwezi, '+kind+')';
        t.set(d,{uid,kind,amt,stamp});t.set(P(uid),{walletBalance:inc(amt),tx:union(tx(lab,amt))},{merge:true});if(!adq.empty)t.set(P(adq.docs[0].id),{walletBalance:inc(-amt),tx:union(tx('Cashback kwa '+kind,-amt))},{merge:true});
        led(t,'cashback',-amt,uid,lab);note(t,acc,'Cashback Yako',`Umepata TZS ${amt.toLocaleString()} - ${CBN[kind]} ya mzunguko wako wa mwezi uliopita.`,'Malipo');});}}});

exports.pushOnNotif=onDocumentCreated('notifs/{id}',async ev=>{const n=ev.data.data();if(!n.toUid)return;
  const a=(await P(n.toUid).get()).data(),tokens=(a&&a.fcmTokens)||[];if(!tokens.length)return;
  const x=(String(n.category||'')+' '+String(n.title||'')).toLowerCase(),k=/ujumbe|chat/.test(x)?'ujumbe':/oda|order|mzigo|escrow/.test(x)?'oda':/usalama|tahadhari/.test(x)?'usalama':/ada |ada$|usajili|deni|vip|duka/.test(x)?'usajili':/malipo|wallet|commission|cashback|pesa/.test(x)?'malipo':/huduma|maoni/.test(x)?'huduma':'mengine';
  await admin.messaging().sendEachForMulticast({tokens,data:{title:String(n.title||'Closer Market').slice(0,80),body:String(n.details||'').replace(/<[^>]*>/g,'').slice(0,160),kind:k,tag:'ctm-'+k+'-'+String(n.id||'')},android:{priority:'high'},webpush:{headers:{Urgency:'high',TTL:'86400'},fcmOptions:{link:'/'}}});});

/* Tukio la usalama -> notification kwa kila admin (na push) */
exports.securityAlert=onDocumentCreated('security/{id}',async ev=>{const s=ev.data.data(),ads=await db.collection('accounts').where('role','==','admin').get();
  const b=db.batch();ads.forEach(d=>{const a=d.data(),id=rid();b.set(db.doc('notifs/'+id),{id,toId:a.id,toUid:a.uid,title:'⚠ Tahadhari ya Usalama',category:'Usalama',details:`${s.kind} - ${s.email||'?'} (${String(s.ref||'').slice(0,60)})`,read:false,ts:Date.now()});});await b.commit();});

/* Pesa za majaribio (si halisi). Zima kwa SIMULATE_MONEY=false kwenye functions/.env ukiunganisha malipo halisi */
exports.testDeposit=onCall(async req=>{if(process.env.SIMULATE_MONEY==='false')throw err('failed-precondition','Malipo ya majaribio yamezimwa');const uid=uidOf(req),a=Math.floor(+req.data.amount);if(!(a>=1000&&a<=500000))throw err('invalid-argument','Kiasi kiwe 1,000 hadi 500,000');
  return db.runTransaction(async t=>{await me(t,uid);const w=await wallet(t,uid),key='td_'+new Date().toISOString().slice(0,10).replace(/-/g,'_'),used=w[key]||0;if(used+a>1000000)throw err('resource-exhausted','Kikomo cha siku kimefika');
    t.set(P(uid),{walletBalance:inc(a),[key]:used+a,tx:union(tx('Deposit ya majaribio',a))},{merge:true});return {ok:true};});});

/* Maoni/nyota: mnunuzi aliyekamilisha oda pekee */
exports.submitReview=onCall(async req=>{const uid=uidOf(req),{vendorId,stars,text}=req.data||{},n=Math.floor(+stars);if(!(n>=1&&n<=5))throw err('invalid-argument','Nyota 1-5');
  const m=(await db.doc('accounts/'+uid).get()).data();if(!m)throw err('not-found','Akaunti haipo');if(+vendorId===m.id)throw err('failed-precondition','Huwezi kukadiria duka lako');
  const os=await db.collection('orders').where('customerUid','==',uid).where('credited','==',true).get();
  if(!os.docs.some(d=>{const o=d.data();return o.vendorId===+vendorId||o.brokerId===+vendorId;}))throw err('failed-precondition','Nunua na mzigo uthibitishwe kwanza ili utoe maoni');
  const v=await db.collection('accounts').where('id','==',+vendorId).limit(1).get();if(v.empty)throw err('not-found','Duka halipo');const va=v.docs[0].data(),id=vendorId+'_'+m.id,nid=rid(),b=db.batch();
  b.set(db.doc('reviews/'+id),{id,vendorId:+vendorId,userId:m.id,userName:m.name,stars:n,text:String(text||'').replace(/[<>"'`]/g,'').slice(0,300),ts:Date.now()});
  b.set(db.doc('notifs/'+nid),{id:nid,toId:va.id,toUid:va.uid,title:'Maoni Mapya',category:'Huduma',details:`${m.name} ameacha nyota ${n}.`,read:false,ts:Date.now()});await b.commit();return {ok:true};});

/* Admin anaidhinisha/anakataa uthibitisho wa duka (Trusted) */
exports.reviewVerification=onCall(async req=>{const uid=uidOf(req),ad=(await db.doc('accounts/'+uid).get()).data();if(!ad||ad.role!=='admin')throw err('permission-denied','Admin tu');
  const {vendorId,approve}=req.data||{},v=await db.collection('accounts').where('id','==',+vendorId).limit(1).get();if(v.empty)throw err('not-found','Duka halipo');
  const va=v.docs[0].data(),nid=rid(),b=db.batch();b.update(v.docs[0].ref,{verified:!!approve});b.set(db.doc('verifications/'+vendorId),{status:approve?'approved':'rejected',reviewedAt:Date.now()},{merge:true});
  b.set(db.doc('notifs/'+nid),{id:nid,toId:va.id,toUid:va.uid,title:approve?'Duka Limethibitishwa ✅':'Uthibitisho Umekataliwa',category:'Usajili',details:approve?'Duka lako sasa lina alama ya Trusted.':'Rekebisha taarifa zako na utume tena.',read:false,ts:Date.now()});await b.commit();return {ok:true};});

/* Mwenye duka anasimamisha/anarudisha dalali wake */
exports.setBrokerSuspended=onCall(async req=>{const uid=uidOf(req);
  return db.runTransaction(async t=>{const m=(await me(t,uid)).data(),b=await byId(t,req.data.id);if(b.data().parentId!==m.id)throw err('permission-denied','Si dalali wako');
    const on=!!req.data.suspended;t.update(b.ref,{suspended:on});note(t,b.data(),on?'Umesimamishwa':'Umerudishwa',on?`${m.shopName} amekusimamisha. Duka lako halionekani.`:'Duka lako linaonekana tena.','Usajili');return {ok:true};});});


/* V75: ping - mteja huiita baada ya kuandika ujumbe/arifa ili push itumwe papo hapo (fn.js inaendesha kick baada ya kila simu). */
exports.ping=onCall(async req=>{uidOf(req);return {ok:true};});

/* V75: Admin anaongeza BIDHAA (na hiari REEL) kwa niaba ya duka alilochagua. Admin SDK inapita rules, kwa hiyo hakuna mabadiliko ya Firestore rules. */
exports.adminAddProduct=onCall(async req=>{const uid=uidOf(req),d=req.data||{};
  const ad=(await db.doc('accounts/'+uid).get()).data();if(!ad||ad.role!=='admin')throw err('permission-denied','Admin tu');
  const q=await db.collection('accounts').where('id','==',+d.vendorId).limit(1).get();if(q.empty)throw err('not-found','Duka halipo');
  const shop=q.docs[0].data();if(shop.role!=='vendor'&&shop.role!=='dalali')throw err('failed-precondition','Chagua akaunti ya duka');
  const cl=(x,n)=>String(x==null?'':x).replace(/[<>"`]/g,'').trim().slice(0,n),name=cl(d.name,120),price=Math.round(+d.price),stock=Math.round(+d.stock);
  if(!name||!(price>0)||price>100000000||!(stock>=0))throw err('invalid-argument','Jina, bei na idadi si sahihi');
  const okU=u=>typeof u==='string'&&(/^https:\/\//.test(u)||/^data:image\/(jpeg|png|webp);base64,/.test(u))&&u.length<900000;
  const img=okU(d.image)?d.image:'',more=(Array.isArray(d.images)?d.images:[]).filter(okU).slice(0,6);
  if(!img)throw err('invalid-argument','Picha kuu inahitajika');
  const total=img.length+more.reduce((a,x)=>a+x.length,0);if(total>950000)throw err('invalid-argument','Picha ni kubwa mno kwa pamoja. Washa Cloudinary au punguza picha.');
  const video=typeof d.videoUrl==='string'&&/^https:\/\//.test(d.videoUrl)?d.videoUrl:'',pid=Date.now(),cat=cl(d.category,30)||'Other';
  const prod={id:pid,vendorId:shop.id,shopName:shop.shopName||shop.name||'',name,price,stock,category:cat,desc:cl(d.desc,1500),image:img,isWishlisted:false,freeDelivery:false,hasReel:!!video,reelVideoUrl:video,addedByAdmin:true};
  if(more.length)prod.images=[img].concat(more.filter(x=>x!==img)).slice(0,6);
  if(video&&+d.trimEnd>0){prod.trimStart=+d.trimStart||0;prod.trimEnd=+d.trimEnd;}
  const batch=db.batch();batch.set(db.doc('products/'+pid),prod);
  if(video){const rid=pid+1;batch.set(db.doc('reels/'+rid),{id:rid,vendorId:shop.id,shopName:prod.shopName,title:cl(d.reelCaption,150)||name,videoUrl:video,thumbnail:img.startsWith('data:')?'':img,views:'1',productId:pid,productName:name,productImg:img.startsWith('data:')?'':img,likes:[],ts:Date.now(),trimStart:prod.trimStart||0,trimEnd:prod.trimEnd||0,addedByAdmin:true});}
  await batch.commit();return {ok:true,id:pid,shop:prod.shopName};});

/* V75: Admin anaweka REEL tu kwa niaba ya duka. */
exports.adminAddReel=onCall(async req=>{const uid=uidOf(req),d=req.data||{};
  const ad=(await db.doc('accounts/'+uid).get()).data();if(!ad||ad.role!=='admin')throw err('permission-denied','Admin tu');
  const q=await db.collection('accounts').where('id','==',+d.vendorId).limit(1).get();if(q.empty)throw err('not-found','Duka halipo');
  const shop=q.docs[0].data(),cl=(x,n)=>String(x==null?'':x).replace(/[<>"`]/g,'').trim().slice(0,n);
  if(!(typeof d.videoUrl==='string'&&/^https:\/\//.test(d.videoUrl)))throw err('invalid-argument','Video inahitaji Cloudinary (kiungo cha https)');
  const rid=Date.now(),th=typeof d.thumbnail==='string'&&/^https:\/\//.test(d.thumbnail)?d.thumbnail:'';
  await db.doc('reels/'+rid).set({id:rid,vendorId:shop.id,shopName:shop.shopName||shop.name||'',title:cl(d.title,150)||'Reel',videoUrl:d.videoUrl,thumbnail:th,views:'1',productId:null,likes:[],ts:Date.now(),trimStart:+d.trimStart||0,trimEnd:+d.trimEnd||0,addedByAdmin:true});
  return {ok:true,id:rid};});

/* Ukaguzi wa kiotomatiki: HAPA ndipo API rasmi (NIDA, BRELA, TRA) itaunganishwa ukishapata ufikiaji. Kwa sasa admin anakagua kwa mkono. */
exports.autoVerify=onDocumentCreated('verifications/{id}',async ev=>{const d=ev.data.data();
  // TODO: const ok = await checkNIDA(d.nida) && await checkBRELA(d.license) && await checkTRA(d.tin); if(ok) { approve otomatiki }
  return null;});
