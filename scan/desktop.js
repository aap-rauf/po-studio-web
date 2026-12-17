async function setupPhoneInbox({currentStore, storeLabel, session, rows, apply, checkBarcode, notify, savePairing}) {
  const el = id => document.getElementById(id);
  const phoneNames=new WeakMap();
  function status(text){
    const label=el('sheetStatus');
    if(label.textContent===text)return;
    label.textContent=text;
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
      label.animate([{opacity:.35},{opacity:1}],{duration:200});
  }
  function pairingError(error) {
    return error.message.replace('Relay unavailable', 'Phone pairing unavailable');
  }
  let starting=false, active, peer, previous = new Map();
  let revision, retryAt=0, retryDelay=2000;
  const history=[];
  let pairingStatus='Connecting to the pairing service…';
  const syncTime=new WeakMap();
  const clock=new Intl.DateTimeFormat(undefined,{timeStyle:'medium'});
  function showStatus(text) {
    if(text)pairingStatus=text;
    const phone=[...connections].at(-1);
    const details=el('phoneDetails');
    el('sheetOpen').classList.toggle('connected',!!phone);
    el('sheetOpen').title=phone?'Phone connected':'Phone scans';
    el('sheetStatus').classList.toggle('connected',!!phone);
    details.hidden=!phone;
    if(phone){
      const time=syncTime.get(phone);
      details.textContent=[phoneNames.get(phone)||'Phone scanner',
        'Encrypted sync',
        time?'Last sync '+clock.format(time):''].filter(Boolean).join(' · ');
    }
    status(phone?'Phone connected':pairingStatus);
  }
  // Keep parallel PO tabs independent; the primary browser workspace survives tab closure.
  const storage = await new Promise(resolve=>{
    if(!navigator.locks){resolve(sessionStorage);return;}
    navigator.locks.request('po-primary-scanner',{ifAvailable:true},lock=>{
      resolve(lock ? localStorage : sessionStorage);
      if(lock)return new Promise(()=>{});
    }).catch(()=>resolve(sessionStorage));
  });
  const bindingKey='po-active-store-pair';
  let binding=JSON.parse(storage.getItem(bindingKey)||'null'),orderRoom;
  function getPair(create=false){
    if(binding && currentStore() && binding.store!==currentStore()){
      for(const c of connections)send(c,{type:'store-changed'});
      if(binding.secret)poPairRequest('revoke',{room:binding.room,secret:binding.secret}).catch(()=>{});
      binding=null;storage.removeItem(bindingKey);
    }
    if(!currentStore())return null;
    if(!binding?.secret && create){
      binding={store:currentStore(),room:'po-'+crypto.randomUUID(),key:crypto.randomUUID(),secret:crypto.randomUUID()+crypto.randomUUID(),pending:true};
    }
    return binding;
  }
  const connections = new Set();
  const ownerKey='po-linked-phone';
  const owner=()=>JSON.parse(localStorage.getItem(ownerKey)||'null');
  const owns= (c,linked=owner())=>linked?.room===active && linked.lease===c.metadata?.lease;
  function releaseReplacedPhones(){
    for(const c of connections){
      if(owns(c))continue;
      connections.delete(c);
      showStatus();
      send(c,{type:'replaced'});
      setTimeout(()=>c.close(),300);
    }
  }
  window.addEventListener('storage',e=>{if(e.key===ownerKey)releaseReplacedPhones();});
  async function acceptPhone(c) {
    const pairing=binding;
    const {allowed}=await poPairRequest('verify',{
      room:pairing.room,secret:pairing.secret,lease:c.metadata?.lease
    });
    if(!allowed || !c.open || binding!==pairing)return false;
    localStorage.setItem(ownerKey,JSON.stringify({room:active,lease:c.metadata.lease}));
    releaseReplacedPhones();
    return true;
  }
  function currentRows() {
    return new Map(rows().map(row => [row.code, row]));
  }
  function send(connection, data) {
    try {
      connection.send(data);
      if(['snapshot','resume','update'].includes(data.type)){
        syncTime.set(connection,new Date());
        showStatus();
      }
    }
    catch { connection.close(); connections.delete(connection);showStatus(); }
  }
  function publish(ack, sender) {
    releaseReplacedPhones();
    const next = currentRows(), changes = [];
    for (const [code, row] of next) {
      const old = previous.get(code);
      if (!old || old.qty !== row.qty || old.name !== row.name || JSON.stringify(old.aliases)!==JSON.stringify(row.aliases)) changes.push(row);
    }
    for (const code of previous.keys()) if (!next.has(code)) changes.push({code, removed:true});
    previous = next;
    if(changes.length){
      history.push({from:revision,changes});
      revision=crypto.randomUUID();
      if(history.length>64)history.shift();
    }
    for (const c of connections) {
      if (changes.length || c === sender) send(c,{type:'update',changes,revision,ack:c === sender ? ack : null});
    }
  }
  async function refresh() {
    const pairing = getPair();
    if (active !== pairing?.room) {
      retryAt=0;retryDelay=2000;
      peer?.destroy(); peer = null; connections.clear(); active = pairing?.room;showStatus('Waiting for a phone.');
    }
    if (!active || !pairing.secret || pairing.pending) return;
    const order=session(true);
    if(order.room!==orderRoom){
      orderRoom=order.room;
      previous=currentRows();
      revision=crypto.randomUUID();
      history.length=0;
      for(const c of connections)send(c,{type:'order',order:orderRoom});
      connections.clear();showStatus();
      savePairing();
    }
    if(!navigator.onLine || Date.now()<retryAt)return;
    if(peer || starting)return;
    const room=active;
    starting=true;
    let host;
    try{
      host=await poSocket(pairing,'desktop',connected,code=>{
        if(peer!==host)return;
        peer=null;
        connections.clear();
        retryAt=Date.now()+(code===4008?60000:2000);
        showStatus('Waiting for a phone.');
      });
      if(room!==getPair()?.room){host.destroy();return;}
      peer=host;
      retryDelay=2000;
      showStatus('Waiting for a phone.');
    }catch(error){
      if(room!==getPair()?.room)return;
      retryAt=Date.now()+(error.status===429?60000:retryDelay);
      retryDelay=Math.min(60000,retryDelay*2);
      showStatus(error.status===401?'Waiting for a phone to scan the QR.':pairingError(error));
    }finally{starting=false;}
    function connected(c){
      const valid = () => host === peer && active === binding?.room &&
        c.open && currentStore()===binding.store;
      if (!valid()) { c.close(); return; }
      c.on('close',()=>{connections.delete(c); if(peer===host)showStatus();});
      c.on('error',()=>{connections.delete(c);showStatus();c.close();});
      c.on('data', async msg => {
        if (!valid()) { c.close(); return; }
        if (msg?.type === 'hello') {
          try {
            if(!await acceptPhone(c) || !valid()){send(c,{type:'replaced'});setTimeout(()=>c.close(),300);return;}
          } catch { c.close(); return; }
          if(msg.order!==orderRoom){send(c,{type:'order',order:orderRoom});return;}
          publish();
          if(typeof msg.phoneName==='string'){
            const name=msg.phoneName.slice(0,64).replace(/[\p{Cc}\p{Cf}]/gu,'').trim();
            if(name)phoneNames.set(c,name);
          }
          connections.add(c);
          const receipts = session(false).receipts || {};
          const ack = Array.isArray(msg.pending) ? msg.pending.filter(id=>Object.hasOwn(receipts,id)) : [];
          const start=msg.revision===revision ? history.length :
            history.findIndex(entry=>entry.from===msg.revision);
          if(msg.revision && start>=0){
            const missed=new Map();
            for(const entry of history.slice(start)){
              for(const row of entry.changes)missed.set(row.code,row);
            }
            send(c,{type:'resume',changes:[...missed.values()],revision,ack});
          }else{
            send(c,{type:'snapshot',rows:[...previous.values()],revision,ack});
          }
          showStatus();
        } else if (connections.has(c) && msg?.type === 'check-barcode') {
          if(!owns(c) || msg.order!==orderRoom || typeof msg.barcode!=='string' ||
             !/^[a-zA-Z0-9][a-zA-Z0-9 ._:/+-]{0,127}$/.test(msg.barcode))return;
          send(c,{type:'barcode-check',barcode:msg.barcode,...checkBarcode(msg.barcode)});
        } else if (connections.has(c) && msg?.type === 'change') {
          if(!owns(c) || msg.order!==orderRoom)return;
          try {
            const rejected=apply(msg);
            if(rejected)send(c,{type:'scan-rejected',id:msg.id,reason:rejected});
            else publish(msg.id,c);
          }
          catch (error) { send(c,{type:'issue',text:error.message}); }
        }
      });
    }
  }
  window.addEventListener('po-updated',()=>{refresh(); if(connections.size) publish();});
  refresh();
  setInterval(refresh,5000);
  let qrGeneration=0;
  let qrTimer;
  let challengeScript;
  let cancelCheck;
  function checkBrowser(room) {
    return new Promise((resolve,reject)=>{
      let widget;
      const timeout=setTimeout(fail,90000);
      function finish(value) {
        if(cancelCheck!==fail)return;
        cancelCheck=null;
        clearTimeout(timeout);
        if(widget!==undefined)window.turnstile.remove(widget);
        if(value)resolve(value);
        else reject(Error('Browser check failed. Close Phone scans and try again.'));
      }
      function fail(){finish(null);return true;}
      cancelCheck=fail;
      function render(){
        if(cancelCheck!==fail)return;
        try {
          widget=window.turnstile.render('#pairCheck',{
            sitekey:'0x4AAAAAAGtDAc4smRi-hJAv',action:'pair',cData:room,
            size:'flexible',callback:finish,'error-callback':fail
          });
        } catch {fail();}
      }
      if(window.turnstile)return render();
      challengeScript?.remove();
      challengeScript=document.createElement('script');
      challengeScript.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      challengeScript.onload=render;
      challengeScript.onerror=fail;
      document.head.append(challengeScript);
    });
  }
  async function updateQr() {
    const pairing=getPair(true);
    const generation=++qrGeneration;
    clearTimeout(qrTimer);
    el('sheetTitle').textContent=storeLabel();
    if(pairing.pending)showStatus('Verifying browser…');
    try {
      const proof=await checkBrowser(pairing.room);
      if(generation!==qrGeneration || pairing!==getPair())return;
      const {invite}=await poPairRequest('invite',{room:pairing.room,secret:pairing.secret,proof});
      if(pairing===getPair() && pairing.pending){
        delete pairing.pending;
        storage.setItem(bindingKey,JSON.stringify(pairing));
      }
      if(generation!==qrGeneration || pairing!==getPair() || !el('sheetInbox').open)return;
      const url=new URL('scan/',location.href);
      url.hash=new URLSearchParams({room:pairing.room,key:pairing.key,invite,
        order:session(true).room,store:currentStore(),name:storeLabel()});
      const qr=qrcode(0,'M'); qr.addData(url.href); qr.make();
      el('sheetQr').innerHTML=qr.createSvgTag({cellSize:4,margin:16,scalable:true});
      qrTimer=setTimeout(()=>{
        if(el('sheetInbox').open && pairing===getPair())updateQr();
      },115000);
      retryAt=0;retryDelay=2000;
      refresh();
    } catch(error) {
      if(generation===qrGeneration && el('sheetInbox').open){
        if(!connections.size)showStatus('QR unavailable');
        el('sheetQr').textContent=pairingError(error);
      }
    }
  }
  el('sheetOpen').onclick=()=>{
    if(!currentStore()){notify('Select a store before connecting a phone.');return;}
    el('sheetQr').replaceChildren();
    el('sheetInbox').showModal();
    showStatus('Waiting for a phone.');
    updateQr();
  };
  const inbox=el('sheetInbox');
  function onBackdrop(event){
    const box=inbox.getBoundingClientRect();
    return event.target===inbox && (event.clientX<box.left || event.clientX>=box.right ||
      event.clientY<box.top || event.clientY>=box.bottom);
  }
  let startedOutside=false;
  inbox.addEventListener('pointerdown',event=>{startedOutside=onBackdrop(event)});
  inbox.addEventListener('click',event=>{
    if(startedOutside && onBackdrop(event))inbox.close();
    startedOutside=false;
  });
  inbox.addEventListener('close',()=>{
    ++qrGeneration;
    cancelCheck?.();
    clearTimeout(qrTimer);
  });
}
