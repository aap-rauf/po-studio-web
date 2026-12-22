// Both GitHub Pages apps share this read-only feed cache. Never store local overrides here.
const sharedSheet = (() => {
  const base = 'https://shared-inventory.cybersec-rhhs.workers.dev/';
  const db = new Promise((resolve,reject)=>{
    const req=indexedDB.open('shared-store-directory-v1',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('feeds');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=req.onblocked=()=>reject(req.error);
  }).catch(()=>null);
  async function cache(key,value){
    const conn=await db;
    if(!conn)return;
    return new Promise((resolve,reject)=>{
      const tx=conn.transaction('feeds',value?'readwrite':'readonly');
      const store=tx.objectStore('feeds');
      const req=value?store.put(value,key):store.get(key);
      tx.oncomplete=()=>resolve(req.result);
      tx.onabort=tx.onerror=()=>reject(tx.error);
    }).catch(()=>null);
  }
  async function read(key,force=false){
    const previous=await cache(key);
    if(!force && previous && Date.now()-previous.at<870000)return previous;
    try{
      const version=previous?.version;
      const url=base+key+(version?'?v='+encodeURIComponent(version):'');
      const response=await fetch(url,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(30000)});
      if(!response.ok)throw Error('Directory unavailable');
      const rows=response.status===204 ? previous?.rows : await response.json();
      if(!Array.isArray(rows)||!rows.length||!rows.every(r=>Array.isArray(r)&&r[0]&&r[1]))throw Error('Invalid directory');
      const tag=response.status===204 ? version : response.headers.get('ETag')?.match(/[a-f0-9]{64}/i)?.[0];
      const fresh={at:Date.now(),version:tag||String(Date.now()),rows};
      await cache(key,fresh);
      return fresh;
    }catch(e){
      if(!previous)throw e;
      return {...previous,offline:true};
    }
  }
  return {cache,read:(key,force)=>navigator.locks?.request?
    navigator.locks.request('shared-sheet-'+key,()=>read(key,force)):read(key,force)};
})();

const el = id => document.getElementById(id);
const message = text => el('status').textContent=text;
const pairingMessage=text=>el('pairDetail').textContent=text.replace('Relay unavailable','Phone pairing unavailable');
const params = new URLSearchParams(location.hash.slice(1));
const deviceKey='po-direct-device';
const savedDevice=()=>JSON.parse(localStorage.getItem(deviceKey)||'null');
const prior=savedDevice();
const device=params.has('room') ? Object.fromEntries(params) : prior;
function adoptPairing(){
  const saved=savedDevice();
  if(saved?.room===device?.room && saved?.lease===device?.lease && saved?.order===device?.order)return false;
  location.reload();
  return true;
}
window.addEventListener('storage',event=>{
  if(event.key===deviceKey && !document.hidden)adoptPairing();
});
const pairingHint='Open Phone scans on your desktop, then tap Scan desktop QR here.';
function validPairing(value){
  return /^po-[a-f0-9-]{36}$/.test(value?.room) && Boolean(value.key && value.store);
}
window.addEventListener('hashchange',()=>{
  if(validPairing(Object.fromEntries(new URLSearchParams(location.hash.slice(1)))))location.reload();
});
const stateKey='po-direct-order-'+(device?.order || device?.room);
let state=JSON.parse(localStorage.getItem(stateKey)||'{"rows":[],"pending":[]}');
let startingPeer=false, paired=false, peer, link, ready=false, inflight='', lastSend=0;
let retryAt=0, retryDelay=2000;
function deferRetry(minimum=0){
  retryAt=Date.now()+Math.max(minimum,retryDelay);
  retryDelay=Math.min(60000,retryDelay*2);
}
const inventoryRetryAt=new Map();
function persist(next) {
  localStorage.setItem(stateKey,JSON.stringify(next));
  state=next;
}
function sendToDesktop(packet){
  try{link.send(packet);}
  catch{disconnect();}
}
function fieldNote(id,text='',tone=''){
  const input=el(id),note=el(id+'Notice');
  input.closest('.field').dataset.tone=tone;
  input.setAttribute('aria-invalid',String(tone==='error'));
  note.dataset.tone=tone;
  note.textContent=text;
}
function validQuantity(showError=false){
  const value=el('qty').value;
  const valid=/^[0-9]{1,6}$/.test(value) && Number(value)>0;
  if(valid)fieldNote('qty');
  else if(showError)fieldNote('qty','Invalid quantity.','error');
  return valid;
}
function previewProduct(name){
  const barcode=el('barcode').value.trim();
  const product=name || names.get(barcodeKey(barcode));
  if(!product)return false;
  fieldNote('barcode',product,'product');
  return true;
}
function inventoryFeedback(reason,name){
  if(reason==='Barcode not in inventory')fieldNote('barcode','Unrecognized barcode.','warning');
  else if(reason)fieldNote('barcode',reason,'warning');
  else if(!previewProduct(name))fieldNote('barcode');
}
let barcodeCheckTimer;
function checkScannedBarcode(){
  clearTimeout(barcodeCheckTimer);
  if(el('formPage').hidden || editing)return;
  fieldNote('barcode');
  const barcode=el('barcode').value.trim();
  if(!/^[a-zA-Z0-9][a-zA-Z0-9 ._:/+-]{0,127}$/.test(barcode))return;
  if(!ready || !link?.open){
    if(!previewProduct())fieldNote('barcode','Inventory check pending.');
    return;
  }
  sendToDesktop({type:'check-barcode',order:device.order,barcode});
}
el('barcode').addEventListener('input',()=>{
  fieldNote('barcode');
  clearTimeout(barcodeCheckTimer);
  barcodeCheckTimer=setTimeout(checkScannedBarcode,350);
});
el('barcode').addEventListener('change',checkScannedBarcode);
let paused=false, attempt=0;
el('pairToggle').onclick=()=>{
  const stats=el('pairStats');
  stats.hidden=!stats.hidden;
  el('pairToggle').setAttribute('aria-expanded',String(!stats.hidden));
};
function updateSyncState() {
  const count=state.pending.length;
  const label=!paired?'Unpaired':count?count+' pending':ready?'Synced':'Connecting to desktop…';
  el('pairTitle').textContent=ready?'Connected':paused?'Paused':paired?'Connecting…':'Connect desktop';
  const indicator=el('syncState');
  const waiting=paired && !ready;
  const panel=el('pairTitle').closest('.pair-panel');
  panel.dataset.link=ready?'connected':paused?'paused':waiting?'connecting':'unpaired';
  panel.classList.toggle('interrupted',waiting&&!paused&&(!navigator.onLine||retryAt>Date.now()));
  indicator.dataset.syncing=String(ready && state.pending.some(op=>!op.awaitingInventory));
  indicator.dataset.state=label;indicator.dataset.waiting=String(waiting && !count);
  el('syncLabel').hidden=waiting && !count;el('syncLabel').textContent=label;
  el('pairScannerLabel').textContent=paused?'Resume':waiting?'Cancel':'Scan QR';
  el('pairScanner').setAttribute('aria-label',paused?'Resume connection':waiting?'Cancel connection attempt':'Scan desktop QR');
  el('pairScanner').hidden=ready;

}
function flush(){
  if(!ready || !link?.open || inflight || !state.pending.length)return;
  const now=Date.now();
  const index=state.pending.findIndex(op=>(inventoryRetryAt.get(barcodeKey(op.barcode)) || 0)<=now);
  if(index<0)return;
  const change=state.pending[index];
  if(change.sent===false){
    const pending=state.pending.slice();
    pending[index]={...change,sent:true};
    try{persist({...state,pending});}
    catch{message('Phone storage is full.');return;}
  }
  inflight=change.id;lastSend=Date.now();
  sendToDesktop({type:'change',order:device.order,id:change.id,barcode:change.barcode,qty:change.qty,action:change.action,expectedQty:change.expectedQty});
}
async function connect(){
  if(paused || !paired || !navigator.onLine || document.hidden || Date.now()<retryAt)return;
  if(peer || startingPeer)return;
  const token=++attempt;
  startingPeer=true;
  try{
    const current=await poSocket(device,'phone',c=>token===attempt?dial(c):c.close(),code=>{
      if(peer!==current)return;
      peer=null;
      disconnect();
      if([4001,4003,4004].includes(code)){
        forgetPhone(code===4004?'store-changed':'replaced');
        return;
      }
      deferRetry(code===4008?60000:0);
      updateSyncState();
      pairingMessage('Connection interrupted. Retrying automatically.');
    });
    if(token!==attempt){current.destroy();return}
    peer=current;
  }catch(error){
    if(token!==attempt)return;
    if(error.status===401){forgetPhone('expired');return;}
    deferRetry(error.status===429?60000:0);
    pairingMessage(error.message);
  }finally{if(token===attempt)startingPeer=false;updateSyncState();}
}
function forgetPhone(type){
  paired=false;el('capture').close();disconnect();
  const saved=savedDevice();
  if(saved?.room===device.room && saved.lease===device.lease)localStorage.removeItem(deviceKey);
  page(false);el('pairScanner').hidden=false;el('newItem').hidden=true;
  pairingMessage(type==='store-changed'?'Store changed. Scan the new desktop QR.':'Phone disconnected. Scan the current desktop QR to pair again.');
}
function disconnect(){
  const old=link;link=null;ready=false;inflight='';try{old?.close();}catch{}updateSyncState();
}
async function phoneLabel(){
  const ua=navigator.userAgent;
  if(/iPhone/i.test(ua))return 'iPhone';
  if(/iPad/i.test(ua) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1))return 'iPad';
  let model='';
  try{
    model=(await navigator.userAgentData?.getHighEntropyValues(['model']))?.model?.trim();
  }catch{}
  if(!model && /Android/i.test(ua))model=ua.match(/;\s*([^;()]+?)\s+Build\//i)?.[1]?.trim();
  if(model && model!=='K'){
    if(/^SM-S938/i.test(model))return 'Samsung Galaxy S25 Ultra';
    return /^SM-/i.test(model)?'Samsung '+model:model;
  }
  return /Android/i.test(ua)?'Android phone':'Phone scanner';
}
function dial(c){
  if(!paired || c.metadata.lease!==device.lease){c.close();return;}
  link=c;
  const timeout=setTimeout(()=>{if(link===c && !ready)c.close();},18000);
  phoneLabel().then(phoneName=>{
    if(c===link && c.open)c.send({type:'hello',phoneName,order:device.order,revision:state.revision,pending:state.pending.filter(op=>op.sent!==false).map(op=>op.id)});
  });
  function lost(){
    clearTimeout(timeout);
    if(link!==c)return;
    deferRetry();
    disconnect();
  }
  c.on('close',lost);
  c.on('error',lost);
  c.on('data',msg=>{
    if(link!==c)return;
    if(msg.type==='store-changed' || msg.type==='replaced'){
      forgetPhone(msg.type);return;
    }
    if(msg.type==='order' && device.order && /^po-[a-f0-9-]{36}$/.test(msg.order)){
      delete device.invite;device.order=msg.order;
      localStorage.setItem(deviceKey,JSON.stringify(device));
      disconnect();location.reload();return;
    }
    if(msg.type==='barcode-check'){
      const key=barcodeKey(msg.barcode);
      document.dispatchEvent(new CustomEvent('inventoryLookup',{detail:msg}));
      if(!msg.reason && Array.isArray(msg.aliases))checkedCodes.set(key,msg.aliases);
      else checkedCodes.delete(key);
      if(!el('formPage').hidden && msg.barcode===el('barcode').value.trim()){
        if(!msg.reason && msg.name)names.set(key,msg.name);
        inventoryFeedback(msg.reason,msg.name);
      }
      return;
    }
    if(msg.type==='scan-rejected' && msg.id===inflight){
      const scan=state.pending.find(op=>op.id===msg.id);
      if(!scan)return;
      if(msg.reason==='Barcode not in inventory'){
        const key=barcodeKey(scan.barcode);
        const deleteIndex=state.pending.findIndex(op=>op.action==='delete' && barcodeKey(op.barcode)===key);
        const cancelled=deleteIndex>=0 && !state.rows.some(row=>barcodeKey(row.code)===key);
        const pending=cancelled
          ? state.pending.filter((op,index)=>index>deleteIndex || barcodeKey(op.barcode)!==key)
          : state.pending.map(op=>op.id===scan.id ? {...op,sent:false,awaitingInventory:true}:op);
        try{
          persist({...state,pending});
        }catch{disconnect();message('Phone storage is full.');return;}
        if(!cancelled)inventoryRetryAt.set(key,Date.now()+(scan.awaitingInventory?120000:15000));
        inflight='';renderItems();flush();return;
      }
      try{
        persist({...state,pending:state.pending.filter(op=>op.id!==msg.id),
          rejected:[...(state.rejected || []),{barcode:scan.barcode,qty:scan.qty,reason:msg.reason}]});
      }catch{disconnect();message('Phone storage is full.');return;}
      inflight='';el('scanRejection').textContent=scan.barcode+' · '+msg.reason;renderItems();flush();return;
    }
    if(msg.type==='issue'){inflight='';message(msg.text);return;}
    let rows, acknowledged;
    if(msg.type==='snapshot'){
      if(device.invite){delete device.invite;localStorage.setItem(deviceKey,JSON.stringify(device));}
      rows=msg.rows;acknowledged=new Set(msg.ack);
    }else if(msg.type==='resume' || (msg.type==='update' && ready)){
      const byCode=new Map(state.rows.map(row=>[row.code,row]));
      for(const row of msg.changes){
        if(row.removed)byCode.delete(row.code);else byCode.set(row.code,row);
      }
      rows=[...byCode.values()];acknowledged=new Set(msg.type==='resume'?msg.ack:[msg.ack]);
    }else return;
    try{persist({...state,rows,revision:msg.revision,pending:state.pending.filter(op=>!acknowledged.has(op.id))});}
    catch{disconnect();message('Phone storage is full.');return;}
    const reconnected=!ready;
    if(reconnected){
      retryDelay=2000;retryAt=0;
    }
    ready=true;
    el('lastSync').textContent=new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    if(reconnected && !el('formPage').hidden && !editing && el('barcode').value.trim())checkScannedBarcode();
    el('pairScanner').hidden=true;clearTimeout(timeout);
    if(acknowledged.has(inflight))inflight='';
    for(const row of rows)if(row.name)names.set(barcodeKey(row.code),row.name);
    pairingMessage('');message('');renderItems();flush();
  });
}
async function init(){
  if(!validPairing(device) || !device.order || (!device.invite && !device.secret)){
    el('pairScanner').hidden=false;el('newItem').hidden=true;el('empty').hidden=true;
    return;
  }
  if(device.invite){
    try {
      const {secret,lease}=await poPairRequest('redeem',{room:device.room,invite:device.invite});
      Object.assign(device,{secret,lease});
      delete device.invite;
    } catch(error) {
      el('newItem').hidden=true;
      el('pairScanner').hidden=false;
      pairingMessage(error.message);
      return;
    }
  }
  history.replaceState(null,'',location.pathname);
  localStorage.setItem(deviceKey,JSON.stringify(device));
  paired=true;el('store').textContent=device.name;el('newItem').disabled=false;
  for(const row of state.rows)if(row.name)names.set(barcodeKey(row.code),row.name);
  renderItems();restoreEntry();loadNames().then(()=>document.dispatchEvent(new Event('namesLoaded')));connect();
}
function reconnect(){
  if(paused || !paired || startingPeer)return;
  retryAt=0;
  disconnect();
  const old=peer;peer=null;old?.destroy();
  connect();
}
window.addEventListener('online',reconnect);
window.addEventListener('offline',disconnect);
function resumeScanner(){
  if(document.hidden || adoptPairing())return;
  if(ready && link?.open){
    flush();
    return;
  }
  if(!link || ready)reconnect();
}
document.addEventListener('visibilitychange',resumeScanner);
window.addEventListener('pageshow',event=>{if(event.persisted)resumeScanner();});
setInterval(()=>{if(inflight && Date.now()-lastSend>15000)disconnect();if(ready)flush();else connect();},5000);

el('scanForm').onsubmit=event=>{
  event.preventDefault();
  if(el('add').disabled || el('formPage').hidden)return;
  if(!paired){pairingMessage(pairingHint);return;}
  const barcode=el('barcode').value.trim();
  const quantityOK=validQuantity(true);
  if(!/^[a-zA-Z0-9][a-zA-Z0-9 ._:/+-]{0,127}$/.test(barcode)){
    fieldNote('barcode',barcode?'Invalid barcode.':'Enter a barcode.','error');
    el('barcode').focus();return;
  }
  if(!quantityOK){quantity.focus();quantity.select();return;}
  const qty=Number(quantity.value);
  submitProduct(barcode,qty,saveScan);
};
function submitProduct(barcode,qty,commit,onLimit=()=>fieldNote('qty','Total quantity cannot exceed 999,999.','error')){
  const totals=balances();
  const existing=editing || duplicateCode(barcode,totals);
  const current=totals.get(existing)||0;
  if(!editing && current+qty>999999)return onLimit();
  if(!editing && current){
    const dialog=el('duplicateScan');
    if(dialog.open)return;
    const product=names.get(barcodeKey(existing)) || names.get(barcodeKey(barcode)) || existing;
    el('duplicateDescription').textContent=product;
    el('existingQty').textContent=current;
    el('extraQty').textContent='+'+qty;
    el('resultQty').textContent=current+qty;
    dialog.querySelector('[value="cancel"]').textContent='Keep '+current;
    dialog.querySelector('[value="add"]').textContent='Add '+qty+(qty===1?' unit':' units');
    dialog.querySelector('form').onsubmit=choice=>{
      choice.preventDefault();
      dialog.close();
      if(choice.submitter?.value!=='add')return;
      if(balances().get(existing)!==current)return submitProduct(barcode,qty,commit,onLimit);
      commit(existing,qty);
    };
    dialog.showModal();
    return;
  }
  commit(barcode,qty);
}
function saveScan(barcode,qty){
  el('scanRejection').textContent='';
  if(!queueChange(barcode,qty,editing?"set":"add"))return;
  el('add').disabled=true;
  setTimeout(()=>{el('add').disabled=false;},320);
  discardEntry();
  recentCode=barcodeKey(barcode);
  if(editing)backFromItem();
  else {
    clearTimeout(barcodeCheckTimer);
    el('scanForm').reset();fieldNote('qty');
    fieldNote('barcode');
    updateQuantityButtons();
    message('');
    if(document.activeElement instanceof HTMLInputElement)document.activeElement.blur();
    showSaved();
  }
  setTimeout(flush,0);
}
let savedTimer;
function clearSaved(){
  clearTimeout(savedTimer);
  el('savedCheck').hidden=true;
}
el('scanForm').addEventListener('input',clearSaved);
function showSaved(){
  const check=el('savedCheck');
  clearTimeout(savedTimer);check.hidden=false;
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
    const tick=check.querySelector('path');
    tick.getAnimations().forEach(animation=>animation.cancel());
    tick.animate([{strokeDashoffset:'1'},{strokeDashoffset:'0'}],{duration:380,easing:'ease-out'});
  }
  savedTimer=setTimeout(clearSaved,1800);
}
let editing=null,selecting=false;
const selected=new Set();
function queueChange(barcode,qty,action,expectedQty){
  try{
    const change={id:crypto.randomUUID(),barcode,qty,action,expectedQty,sent:false};
    const aliases=checkedCodes.get(barcodeKey(barcode));
    if(aliases?.length>1)change.aliases=aliases;
    persist({...state,pending:[...state.pending,change]});updateSyncState();return true;
  }catch{message('Phone storage is full.');return false;}
}
const names=new Map(),checkedCodes=new Map();
function duplicateCode(barcode,totals){
  const key=barcodeKey(barcode);
  const byKey=new Map([...totals.keys()].map(code=>[barcodeKey(code),code]));
  if(byKey.has(key))return byKey.get(key);
  // Match inventory identifiers only. Names and pack descriptions can repeat.
  for(const row of state.rows){
    if(totals.has(row.code) && row.aliases?.includes(key))return row.code;
  }
  for(const op of state.pending){
    const first=barcodeKey(op.barcode);
    if(!byKey.has(first) || op.action==='delete' || op.awaitingInventory)continue;
    const aliases=checkedCodes.get(first) || op.aliases;
    if(aliases?.includes(key) || checkedCodes.get(key)?.includes(first))return byKey.get(first);
  }
}
function barcodeKey(code){return code.trim().toLowerCase().replace(/^0+(?=.)/,'');}
async function loadNames(){
  try {
    const local=new Map();
    function collect(rows){
      const layer=new Map();
      for(const [codes,,name,,,store] of rows){
        if(store && store!==device.store)continue;
        for(const code of String(codes).split(/[,;|\n]+/)){
          const k=barcodeKey(code);
          if(k)layer.set(k,layer.has(k)&&layer.get(k)!==name?'':name);
        }
      }
      for(const [key,name] of layer)if(!local.has(key))local.set(key,name);
    }
    const feed= await sharedSheet.read('products').catch(()=>null);
    if(feed){
      collect(feed.rows.filter(([sku])=>sku!=='VVVVVV'&&sku!=='DISLO').map(([sku,name,codes])=>[codes,sku,name]));
    }else{
      const response=await fetch('product-names.json');
      if(!response.ok)throw Error('Inventory unavailable');
      collect((await response.json()).map(([codes,name])=>[codes,null,name]));
    }
    for(const [key,name] of local)if(!names.has(key))names.set(key,name);
  } catch {}
  if(!ready && !editing && !el('formPage').hidden && el('barcode').value.trim() && !el('barcodeNotice').dataset.tone)previewProduct();
  renderItems();
}
function balances(){
  const groups=new Map(state.rows.map(row=>[row.code,row.qty]));
  const codes=new Map([...groups.keys()].map(code=>[barcodeKey(code),code]));
  for(const op of state.pending){
    const key=barcodeKey(op.barcode),code=codes.get(key)||op.barcode;
    codes.set(key,code);
    if(op.action==='delete')groups.delete(code);
    else groups.set(code,op.qty+(op.action==='add'?(groups.get(code)||0):0));
  }
  return groups;
}
function renderReview(){
  const name=scanName(editing), unmatched=name==='Barcode not in inventory';
  el('reviewName').textContent=unmatched?(localTitle(editing)||editing):name;
  el('reviewNameLabel').textContent=unmatched&&!localTitle(editing)?'Barcode':'Product';
  el('reviewBarcode').parentElement.hidden=unmatched&&!localTitle(editing);
  el('resolveBarcode').hidden=!unmatched;
  if(!unmatched)el('resolveHelp').textContent='';
  el('reviewBarcode').textContent=editing;
  el('reviewQty').textContent=balances().get(editing)||0;
}
el('resolveBarcode').onclick=()=>{
  resolveItem(editing,el('resolveHelp'));
};
function resolveItem(barcode,help){
  if(!barcode)return;
  if(!ready || !link?.open){
    help.textContent='Connect to the desktop to check inventory.';
    return;
  }
  const key=barcodeKey(barcode);
  help.textContent='Update the inventory sheet and refresh desktop Inventory, then tap Resolve again. Your scanned quantity is kept.';
  if(!state.pending.some(op=>barcodeKey(op.barcode)===key)){
    if(!queueChange(barcode,balances().get(barcode)||0,'set'))return;
  }
  inventoryRetryAt.delete(key);
  flush();
};
function localTitle(code){
  return state.pending.find(op=>op.localName && barcodeKey(op.barcode)===barcodeKey(code))?.localName;
}
function scanName(barcode){
  const key=barcodeKey(barcode);
  if(state.pending.some(op=>op.awaitingInventory && barcodeKey(op.barcode)===key))
    return 'Barcode not in inventory';
  return names.get(key)||localTitle(barcode)||'Unrecognized product';
}
const search=el('findItem');
let recentCode='',listOffset=0,returnCode=null;
history.scrollRestoration='manual';
const toggleSearch=el('toggleSearch');
let searchOpen=false;
function updateSearch(size){
  if(size<10 && !selecting){
    searchOpen=false;
    search.value='';
  }
  toggleSearch.hidden=size<10 || selecting || el('listPage').hidden;
  search.hidden=toggleSearch.hidden || !searchOpen;
  el('store').parentElement.hidden=!search.hidden;
  toggleSearch.setAttribute('aria-expanded',String(!search.hidden));
  toggleSearch.setAttribute('aria-label',search.hidden?'Search items':'Close search');
}
toggleSearch.onclick=()=>{
  searchOpen=!searchOpen;
  if(searchOpen){
    updateSearch(balances().size);
    search.focus();
  }else{
    search.value='';
    renderItems();
    toggleSearch.focus({preventScroll:true});
  }
};
search.onkeydown=e=>{
  if(e.key==='Escape'){e.preventDefault();toggleSearch.click();}
};
search.oninput=()=>{renderItems();window.scrollTo(0,0);};
function renderItems(){
  if(!el('formPage').hidden){updateSyncState();return;}
  if(editing && !el('reviewPage').hidden)renderReview();
  const groups=balances();
  updateSearch(groups.size);
  const query=search.value.trim().toLowerCase();
  const visible=new Set();
  const list=el('items'), focusedBarcode=document.activeElement?.dataset.scanBarcode;
  const pendingCodes=new Set(state.pending.map(op=>barcodeKey(op.barcode)));
  let focusRow;
  const rows=document.createDocumentFragment();
  list.replaceChildren();
  for(const [barcode,qty] of groups){
    const li=document.createElement('li'), detail=document.createElement('div'),title=document.createElement('strong'),count=document.createElement('b');
    const name=scanName(barcode);
    const unmatched=name==='Barcode not in inventory';
    if(query && !barcode.toLowerCase().includes(query) && !name.toLowerCase().includes(query))continue;
    visible.add(barcode);
    title.textContent=unmatched?(localTitle(barcode)||barcode):name;
    detail.append(title);
    const label=document.createElement(unmatched?'span':'small');
    label.textContent=unmatched?'Unrecognized Barcode':barcode;
    if(unmatched)label.className='unrecognized-badge';
    detail.append(label);
    const pending=pendingCodes.has(barcodeKey(barcode));
    if(pending && !unmatched){
      const status=document.createElement('span');
      status.className='item-status';
      status.textContent='Pending';
      detail.append(status);
    }
    const button=document.createElement('button');
    button.className='itemRow';
    button.dataset.scanBarcode=barcode;
    if(barcode===focusedBarcode)focusRow=button;
    if(selecting){
      button.setAttribute('aria-pressed',String(selected.has(barcode)));
      const mark=document.createElement('span');mark.className='selectionCheck';mark.setAttribute('aria-hidden','true');button.append(mark);
    }
    let timer, startX, startY, held=false;
    function selectRow(){
      if(!selecting)history.pushState({selection:true},'');
      selecting=true;selected.add(barcode);renderItems();
    }
    button.onpointerdown=e=>{
      if(e.button!==0 || !e.isPrimary)return;
      held=false;startX=e.clientX;startY=e.clientY;
      timer=setTimeout(()=>{if(button.isConnected){held=true;selectRow();}},500);
    };
    button.onpointermove=e=>{
      if(Math.hypot(e.clientX-startX,e.clientY-startY)>10)clearTimeout(timer);
    };
    button.onpointercancel=button.onpointerleave=button.onpointerup=()=>clearTimeout(timer);
    button.oncontextmenu=e=>e.preventDefault();
    button.onkeydown=e=>{
      if(e.key==='F10' && e.shiftKey){e.preventDefault();selectRow();el('selectAll').focus();}
    };
    button.onclick=()=>{
      if(held){held=false;return;}
      if(selecting){if(selected.has(barcode))selected.delete(barcode);else selected.add(barcode);renderItems();}
      else document.dispatchEvent(new CustomEvent('editScan',{detail:barcode}));
    };
    count.textContent='× '+qty.toLocaleString();count.setAttribute('aria-label','Quantity '+qty);
    button.append(detail,count);
    if(!selecting){
      button.setAttribute('aria-label','Edit '+title.textContent+', barcode '+barcode+', quantity '+qty);
    }
    li.append(button);rows.append(li);
  }
  list.append(rows);
  el('noMatches').hidden=!query || list.childElementCount>0;
  el('newItem').hidden=selecting || !paired;
  for(const barcode of selected)if(!visible.has(barcode))selected.delete(barcode);
  const all=visible.size>0 && selected.size===visible.size;
  const toggle=el('selectAll');
  toggle.textContent=all?'Clear all':'Select all';
  toggle.disabled=!visible.size;
  toggle.setAttribute('aria-checked',all?'true':selected.size?'mixed':'false');
  toggle.setAttribute('aria-label',toggle.textContent+(query?' matching results':' items'));
  if(!groups.size){selecting=false;selected.clear();}
  if(deletion && (deletion.trigger===el("deleteSelected") ? !selecting || selected.size!==deletion.codes.length || deletion.codes.some(code=>!selected.has(code)) : !groups.has(deletion.codes[0])))dismissDelete();
  document.dispatchEvent(new CustomEvent('scanBalances',{detail:groups}));
  focusRow?.focus({preventScroll:true});
  el('storeHeader').hidden=selecting;
  el('selectionBar').hidden=!selecting;el('selectMode').hidden=!selecting;
  el('selectAll').hidden=!selecting;el('deleteSelected').hidden=!selecting;
  const scope=query?(visible.size===1?' result':' results'):'';
  el('selectedCount').textContent=selected.size+' of '+visible.size+scope+' selected';
  el('deleteSelected').disabled=!selected.size;
  el('empty').hidden=groups.size>0 || !!query;el('itemCount').textContent=groups.size+(groups.size===1?' item':' items');updateSyncState();
}
function itemNotice(text,undo){
  const toast=el('itemToast'),button=toast.querySelector('button');
  clearTimeout(itemNotice.timer);
  function hide(){toast.hidden=true;button.onclick=null;}
  button.hidden=!undo;
  button.onclick=undo?()=>{if(undo())hide();}:null;
  toast.hidden=false;
  toast.querySelector('span').textContent=text;
  itemNotice.timer=setTimeout(hide,undo?5000:1600);
}
function removeCodes(codes){
  const before=balances();
  const removed=codes.filter(code=>before.has(code)).map(barcode=>({
    barcode,qty:before.get(barcode),action:'set',sent:false,id:crypto.randomUUID(),
    aliases:checkedCodes.get(barcodeKey(barcode)),localName:localTitle(barcode),
    awaitingInventory:scanName(barcode)==='Barcode not in inventory'
  }));
  if(!removed.length)return false;
  const targets=new Map(codes.map(code=>[barcodeKey(code),code]));
  const needsDelete=new Set(state.rows.map(row=>barcodeKey(row.code)));
  const pending=state.pending.filter(op=>{
    const key=barcodeKey(op.barcode);
    if(!targets.has(key))return true;
    // Older queues did not record whether a change had already been sent.
    if(op.sent===false)return false;
    needsDelete.add(key);
    return true;
  });
  for(const [key,barcode] of targets){
    if(needsDelete.has(key))pending.push({id:crypto.randomUUID(),barcode,qty:0,action:'delete',sent:false});
  }
  try{persist({...state,pending});}
  catch{message('Phone storage is full.');return false;}
  itemNotice(removed.length===1?'Item deleted':'Items deleted',()=>{
    if(!paired)return false;
    // A delete may already have reached the desktop. Restore via the same durable queue.
    const current=balances();
    const restore=removed.filter(op=>!duplicateCode(op.barcode,current));
    try{persist({...state,pending:state.pending.concat(restore)});}
    catch{itemNotice('Phone storage is full.');return false;}
    renderItems();flush();return true;
  });
  if(history.state?.selection){
    selected.clear();history.back();flush();return true;
  }
  selecting=false;selected.clear();renderItems();flush();return true;
}
el('selectMode').onclick=()=>{
  if(history.state?.selection){history.back();return;}
  selecting=false;selected.clear();renderItems();el('items').querySelector('button')?.focus({preventScroll:true});
};
el('selectAll').onclick=()=>{
  const rows=el('items').querySelectorAll('.itemRow');
  const clear=rows.length===selected.size;
  selected.clear();
  if(!clear)for(const row of rows)selected.add(row.dataset.scanBarcode);
  renderItems();
};
const deleteCard=el('deletePrompt');
let pressedOutsideDelete=false;
function onDeleteBackdrop(event){
  const rect=deleteCard.getBoundingClientRect();
  return event.target===deleteCard && (event.clientX<rect.left || event.clientX>=rect.right ||
    event.clientY<rect.top || event.clientY>=rect.bottom);
}
deleteCard.addEventListener('pointerdown',event=>{pressedOutsideDelete=onDeleteBackdrop(event);});
deleteCard.addEventListener('click',event=>{
  const dismiss=pressedOutsideDelete && onDeleteBackdrop(event);
  pressedOutsideDelete=false;
  if(dismiss)dismissDelete(true);
});
let deletion=null;
function dismissDelete(restoreFocus=false){
  const previous=deletion;
  deletion=null;
  el('deletePrompt').close();
  if(restoreFocus && previous)previous.trigger.focus({preventScroll:true});
}
function askDelete(codes,trigger){
  if(!codes.length)return;
  deletion={codes,trigger};
  el('deleteQuestion').textContent=codes.length===1?'Delete this item?':'Delete '+codes.length+' items?';
  const name=names.get(barcodeKey(codes[0]));
  el('deleteDetail').textContent=codes.length===1
    ? (name || codes[0])+' will be removed from this order.'
    : 'The selected items will be removed from this order.';
  el('deletePrompt').showModal();
}
el('deleteSelected').onclick=e=>askDelete([...selected],e.currentTarget);
el('deleteItem').onclick=e=>{if(editing)askDelete([editing],e.currentTarget);};
el('cancelDelete').onclick=()=>dismissDelete(true);
el('deletePrompt').oncancel=event=>{event.preventDefault();dismissDelete(true);};
el('confirmDelete').onclick=()=>{
  if(!deletion)return;
  const {codes,trigger}=deletion;
  dismissDelete();
  if(!removeCodes(codes)){
    if(trigger===el('removeEntry'))el('sheetError').textContent='Could not delete item.';
    return;
  }
  if(trigger===el('deleteItem'))leave();
};
function page(form,code=null,edit=false){
  dismissDelete();
  clearSaved();
  if(form && selecting){selecting=false;selected.clear();renderItems();}
  editing=form?code:null;
  const review=Boolean(form && code && !edit);
  el('deleteItem').hidden=!review;
  el('reviewPage').hidden=!review;
  el('resolveHelp').textContent='';
  el('formPage').hidden=!form || review;el('listPage').hidden=form;el('back').hidden=!form;
  if(form)updateSearch(balances().size);
  const screen=el(review?'reviewPage':form?'formPage':'listPage');
  el('back').setAttribute('aria-label',edit?'Back to item details':'Back to scanned items');
  if(form)window.scrollTo(0,0);
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
    screen.animate([{opacity:.65},{opacity:1}],{duration:150,easing:'ease-out'});
  }
  if(review){renderReview();message('');return;}
  if(form){
    el('scanForm').reset();fieldNote('qty');fieldNote('barcode');el('formTitle').hidden=!editing;el('formTitle').textContent=editing?(names.get(barcodeKey(code))||'Edit quantity'):'';
    el('barcode').readOnly=Boolean(editing);el('cameraBtn').hidden=Boolean(editing);

    if(editing){el('barcode').value=editing;el('qty').value=balances().get(editing);}
    updateQuantityButtons();message(paired?'':pairingHint);
  }else{
    stopCamera();
    if(recentCode && !returnCode){search.value='';searchOpen=false;}
    renderItems();
    window.scrollTo(0,listOffset);
    const target=recentCode || (returnCode && barcodeKey(returnCode));
    const row=target && [...el('items').querySelectorAll('.itemRow')].find(b=>barcodeKey(b.dataset.scanBarcode)===target);
    if(row){
      row.focus({preventScroll:true});
      if(recentCode){
        row.scrollIntoView({block:'nearest'});
        row.classList.add('recentScan');
      }
    }else if(!returnCode)el('newItem').focus({preventScroll:true});
    recentCode='';
  }
}
// A draft belongs to this desktop pairing, store and PO. It is never sent.
const entryKey='po-entry-'+JSON.stringify([device?.room,device?.store,device?.order]);
function discardEntry(){
  try{localStorage.removeItem(entryKey);}catch{}
}
function rememberEntry(){
  if(!paired || el('formPage').hidden)return;
  const barcode=el('barcode').value,qty=quantity.value;
  if(!barcode && qty==='1'){discardEntry();return;}
  try{
    localStorage.setItem(entryKey,JSON.stringify({barcode,qty,editing,lease:device?.lease}));
  }catch{message('Could not keep this entry. Check phone storage before closing.');}
}
function restoreEntry(){
  let draft;
  try{draft=JSON.parse(localStorage.getItem(entryKey));}catch{discardEntry();return;}
  if(!draft)return;
  const {barcode,qty,editing:code,lease}=draft;
  if(lease!==device.lease || typeof barcode!=='string' || typeof qty!=='string' ||
     (code!==null && (code!==barcode || !balances().has(code)))){
    discardEntry();return;
  }
  openForm(code);
  if(code){
    history.pushState({scanForm:true,code,edit:true},'');
    page(true,code,true);
  }
  el('barcode').value=barcode;
  quantity.value=qty;
  if(!code && barcode)checkScannedBarcode();
  validQuantity();updateQuantityButtons();
}
el('scanForm').addEventListener('input',rememberEntry);
function openForm(code=null){
  listOffset=window.scrollY;returnCode=code;
  history.pushState({scanForm:true,code},'');
  page(true,code);
}
function leave(){if(history.state?.scanForm)history.back();else page(false);}

function backFromItem(){
  discardEntry();
  if(editing && !el('formPage').hidden && !history.state?.edit)page(true,editing);
  else leave();
}
el('editItem').onclick=()=>{
  history.pushState({scanForm:true,code:editing,edit:true},'');
  page(true,editing,true);el('qty').focus();el('qty').select();
};
el('cancel').onclick=backFromItem;el('back').onclick=backFromItem;
window.addEventListener('popstate',()=>{
  if(!el('formPage').hidden)discardEntry();
  const route=history.state;
  if(selecting || route?.selection){
    selecting=Boolean(route?.selection && balances().size);
    selected.clear();renderItems();return;
  }
  if(route?.code && !balances().has(route.code)){history.back();return;}
  page(Boolean(route?.scanForm),route?.code,route?.edit);
});
const quantity=el('qty');
quantity.addEventListener('click',()=>quantity.select());
function updateQuantityButtons(){
  el('minus').disabled=Number(quantity.value)<=1;el('plus').disabled=Number(quantity.value)>=999999;
}
quantity.addEventListener('input',()=>{validQuantity();updateQuantityButtons();});
for(const [id,delta] of [['minus',-1],['plus',1]])el(id).onclick=()=>{
  quantity.value=/^[0-9]{1,6}$/.test(quantity.value)?Math.min(999999,Math.max(1,Number(quantity.value)+delta)):1;
  validQuantity();updateQuantityButtons();rememberEntry();
};
const viewer=el('viewfinder');
const frameKey='po-studio-barcode-frame';
let fullBarcode=localStorage.getItem(frameKey)==='full';
let cameraRun=0,closingCamera=false;
let reader=null,starting,light=false,cameraSide='environment',cameras=[],audioContext;
function enableScanSound(){
  try{
    audioContext??=new (window.AudioContext||window.webkitAudioContext)();
    audioContext.resume().catch(()=>{});
  }catch{}
}
function scanBeep(){
  if(audioContext?.state!=='running')return;
  const tone=audioContext.createOscillator(),gain=audioContext.createGain(),now=audioContext.currentTime;
  tone.frequency.setValueAtTime(880,now);tone.frequency.setValueAtTime(1175,now+0.065);
  gain.gain.setValueAtTime(0.001,now);gain.gain.exponentialRampToValueAtTime(0.12,now+0.008);
  gain.gain.exponentialRampToValueAtTime(0.001,now+0.14);
  tone.connect(gain);gain.connect(audioContext.destination);tone.start(now);tone.stop(now+0.15);
}
function isUltraWide(label){
  return /ultra|0[.,][56]\s*[x×]|\b0[.,][56]\b/i.test(label);
}
const galaxyS25Ultra=(async()=>{
  try{
    const identity=await navigator.userAgentData?.getHighEntropyValues(['model']);
    return /\bSM-S938[A-Z0-9]*\b/i.test(identity?.model || navigator.userAgent);
  }catch{return /\bSM-S938[A-Z0-9]*\b/i.test(navigator.userAgent);}
})();
function cameraRank(camera,preferCameraZero=false){
  if(/front|user|facetime/i.test(camera.label))return 4;
  if(isUltraWide(camera.label) || /macro|telephoto/i.test(camera.label))return 3;
  if(/main|standard|1[x×]|wide.angle/i.test(camera.label))return 0;
  if(preferCameraZero && /\bcamera2?\s+0\b/i.test(camera.label) && /back|rear/i.test(camera.label))return 0.5;
  return /back|rear|environment/i.test(camera.label)?1:2;
}
function scanRegion(width,height){
  const w=Math.min(width,viewer.clientWidth), h=Math.min(height,viewer.clientHeight);
  const sideTools=matchMedia('(orientation:landscape), (max-height:480px)').matches;
  const availableWidth=Math.min(w-(sideTools?152:32),640);
  const availableHeight=h-(sideTools?112:256);
  let region;
  if(pairingCamera){
    const span=Math.floor(Math.min(availableWidth,availableHeight));
    region={width:span,height:span};
  }else if(fullBarcode){
    region={width:w,height:h};
  }else{
    const heightLimit=sideTools?h-64:availableHeight;
    region={width:availableWidth,height:Math.floor(Math.min(heightLimit,availableWidth*0.56))};
  }
  viewer.style.setProperty('--frame-width',region.width+'px');
  viewer.style.setProperty('--frame-height',region.height+'px');
  return region;
}
function fitPreview(video){
  if(!video.videoWidth || !viewer.open)return;
  const scale=Math.max(viewer.clientWidth/video.videoWidth,viewer.clientHeight/video.videoHeight);
  viewer.style.setProperty('--preview-width',Math.ceil(video.videoWidth*scale)+'px');
  viewer.style.setProperty('--preview-height',Math.ceil(video.videoHeight*scale)+'px');
}
el('camera').addEventListener('loadedmetadata',event=>fitPreview(event.target),true);
let frameTimer;
function scanFeedback(phase){
  clearTimeout(frameTimer);
  viewer.dataset.phase=phase;
}
function aimCamera(){
  scanFeedback('aim');
}
async function stopCamera(){
  clearTimeout(frameTimer);
  const current=reader;reader=null;
  if(viewer.open)viewer.close();
  if(!current)return;
  closingCamera=true;
  el('cameraBtn').disabled=true;
  const surface=el('camera').firstElementChild;
  const stream=surface?.querySelector('video')?.srcObject;
  function releaseTracks(source){
    for(const track of source?.getTracks() || []){
      try{track.stop();}catch{}
    }
  }
  const cleanup=async()=>{
    try{
      await starting;
      if(current.isScanning)await current.stop();
      current.clear();
    }catch{}finally{
      releaseTracks(surface?.querySelector('video')?.srcObject);
    }
  };
  // Some mobile browsers never resolve stop(). Release the tracks independently.
  let timer;
  try{await Promise.race([cleanup(),new Promise(resolve=>{timer=setTimeout(resolve,650);})]);}
  finally{
    clearTimeout(timer);
    releaseTracks(stream);
    const lateStream=surface?.querySelector('video')?.srcObject;
    if(lateStream!==stream)releaseTracks(lateStream);
    surface?.remove();
    closingCamera=false;
    el('cameraBtn').disabled=false;
  }
}
function validRetailCode(code, format) {
  const formats=Html5QrcodeSupportedFormats;
  let length;
  if(format===formats.EAN_13)length=13;
  else if(format===formats.EAN_8)length=8;
  else if(format===formats.UPC_A)length=12;
  else if(format===formats.UPC_E && format!==undefined){
    // Expand UPC-E to UPC-A before checking the retail check digit.
    if(!/^[01]\d{7}$/.test(code))return false;
    const [prefix,a,b,c,d,e,f,check]=code;
    const body=f<='2'?a+b+f+'0000'+c+d+e:
      f==='3'?a+b+c+'00000'+d+e:
      f==='4'?a+b+c+d+'00000'+e:a+b+c+d+e+'0000'+f;
    return validRetailCode(prefix+body+check,formats.UPC_A);
  }
  else return true;
  if(code.length!==length || !/^\d+$/.test(code))return false;
  let sum=0;
  for(let i=0;i<length;i++){
    sum+=Number(code[length-1-i])*(i%2===0?1:3);
  }
  return sum%10===0;
}

function productReadFilter(){
  let candidate='', matches=0, lastTime=0, lastFrame, lastFormat;
  return (code, format, frame)=>{
    const now=performance.now();
    if(!code || !/^[a-zA-Z0-9][a-zA-Z0-9 ._:/+-]{0,127}$/.test(code) || !validRetailCode(code,format)){
      matches=0;
      return false;
    }
    if(candidate!==code || lastFormat!==format || now-lastTime>900){
      lastFormat=format;
      candidate=code;
      matches=0;
    }
    // A slow camera may deliver the same frame to multiple decoder passes.
    if(frame!==undefined && frame===lastFrame)return false;
    lastFrame=frame;
    lastTime=now;
    matches++;
    return matches>=3;
  };
}

let pairingCamera=false;
async function startCamera(canRetry=true){
  if(reader || closingCamera || document.hidden)return;
  clearSaved();
  viewer.setAttribute('aria-label',pairingCamera?'Scan desktop QR':'Scan barcode');
  updateGuideButton();
  scanFeedback('opening');
  viewer.showModal();el('torch').hidden=true;el('flip').hidden=true;light=false;
  let cameraAccepted=false,current=null,presentedFrame;
  starting=null;
  // Isolate late callbacks and cleanup from the next preview.
  const surface=document.createElement('div');
  surface.id='preview-'+(++cameraRun);
  surface.style.height='100%';
  el('camera').replaceChildren(surface);
  try{
    current=reader=new Html5Qrcode(surface.id,pairingCamera?{formatsToSupport:[Html5QrcodeSupportedFormats.QR_CODE]}:undefined);
    const s25Ultra=await galaxyS25Ultra;
    if(reader!==current)return;
    starting=(async()=>{
      const devices=await navigator.mediaDevices.enumerateDevices().catch(()=>[]);
      if(reader!==current)return;
      const available=devices.filter(d=>d.kind==='videoinput' && d.deviceId && d.label)
        .map(d=>({id:d.deviceId,label:d.label}));
      // Some browsers briefly hide device labels after releasing a camera.
      if(available.length)cameras=available;
      if(!cameras.length)cameras=await Html5Qrcode.getCameras().catch(error=>{
        if(/denied|notallowed|permission/i.test(String(error)))throw error;
        return [];
      });
      cameras.sort((a,b)=>cameraRank(a,s25Ultra)-cameraRank(b,s25Ultra));
      if(reader!==current)return;
      const preferred=cameras.length===1 ? cameras[0] : cameras.find(camera=>
        cameraSide==='user' ? cameraRank(camera)===4 : cameraRank(camera)<2);
      const confirmed=productReadFilter();
      const onCode=async (code,decoded)=>{
        if(reader!==current || !cameraAccepted)return;
        if(pairingCamera){
          let url;
          try{url=new URL(code);}catch{return;}
          if(url.origin!==location.origin || url.pathname!==new URL('./',location.href).pathname ||
             !validPairing(Object.fromEntries(new URLSearchParams(url.hash.slice(1)))))return;
          await stopCamera();location.assign(url.href);return;
        }
        const frame=presentedFrame ?? surface.querySelector('video')?.currentTime;
        if(!confirmed(code,decoded?.result?.format?.format,frame)){
          scanFeedback('reading');
          frameTimer=setTimeout(aimCamera,900);
          return;
        }
        cameraAccepted=false;
        el('barcode').value=code;
        rememberEntry();
        scanFeedback('done');
        try{scanBeep();}catch{}
        await new Promise(resolve=>setTimeout(resolve,120));
        if(reader!==current)return;
        void stopCamera();
        checkScannedBarcode();
        quantity.focus();
        quantity.select();
      };
      const config={fps:pairingCamera?10:15,qrbox:scanRegion};
      const quality={width:{ideal:1920},height:{ideal:1080}};
      function startWithQuality(camera, selection){
        return current.start(camera,{...config,videoConstraints:{...selection,...quality}},onCode);
      }
      // Try the requested lens first, then other cameras in ranked order.
      for(const camera of preferred?[preferred,...cameras.filter(c=>c!==preferred)]:cameras){
        if(reader!==current)return;
        if(!camera.id)continue;
        try{await startWithQuality(camera.id,{deviceId:{exact:camera.id}});return;}
        catch(error){if(/denied|notallowed|permission/i.test(String(error)))throw error;}
      }
      if(reader!==current)return;
      const fallback={facingMode:cameraSide};
      try{await startWithQuality(fallback,fallback);}
      catch(error){
        if(reader!==current || !/overconstrained|constraint|notreadable/i.test(String(error)))throw error;
        await current.start(fallback,config,onCode);
      }
    })();
    await starting;
    if(reader!==current)return;
    const preview=surface.querySelector('video');
    if(preview?.requestVideoFrameCallback && !pairingCamera){
      const onFrame=(_,info)=>{
        if(reader!==current)return;
        presentedFrame=info.presentedFrames;
        preview.requestVideoFrameCallback(onFrame);
      };
      preview.requestVideoFrameCallback(onFrame);
    }
    const track=preview?.srcObject?.getVideoTracks()[0];
    const capabilities=track?.getCapabilities?.();
    const zoom=capabilities?.zoom;
    const rear1x=s25Ultra && cameraSide==='environment' && zoom?.min<=1 && zoom.max>=1;
    if(rear1x){
      await track.applyConstraints({...track.getConstraints(),advanced:[{zoom:1}]}).catch(()=>{});
    }
    if(reader!==current)return;
    resizeScanRegion();
    aimCamera();
    cameraAccepted=true;
    el('torch').hidden=pairingCamera || !capabilities?.torch;
    if(capabilities?.focusMode?.includes('continuous')){
      track.applyConstraints({...track.getConstraints(),focusMode:{ideal:'continuous'}}).catch(()=>{});
    }
    el('torch').setAttribute('aria-pressed','false');
    const side=track?.getSettings?.().facingMode;
    if(side==='user' || side==='environment')cameraSide=side;
    const flip=el('flip');
    const label=cameraSide==='user'?'Switch to rear camera':'Switch to front camera';
    flip.title=label;flip.setAttribute('aria-label',label);
    flip.hidden=cameras.length<2 || cameras.every(camera=>cameraRank(camera)!==2 && (cameraRank(camera)===4)===(cameraSide==='user'));
  }catch(error){
    if(reader!==current)return;
    const denied=/denied|notallowed|permission/i.test(String(error));
    if(canRetry && !denied && /notfound|notreadable|device not found/i.test(String(error))){
      const failed=reader;
      await new Promise(resolve=>setTimeout(resolve,600));
      if(reader!==failed)return;
      await stopCamera();
      if(pairingCamera || !el('formPage').hidden)return startCamera(false);
      return;
    }
    await stopCamera();
    (pairingCamera?pairingMessage:message)(denied?'Allow camera access to scan.':'Camera unavailable. Close other camera apps and retry.');
  }
}
el('newPairQr').onclick=()=>{pairingCamera=true;startCamera();};
el('pairScanner').onclick=()=>{
  if(!paired){pairingCamera=true;startCamera();return}
  if(ready)return;
  paused=!paused;
  pairingMessage('');
  if(!paused){reconnect();return}
  attempt++;startingPeer=false;
  const old=peer;peer=null;
  disconnect();old?.destroy();
};
el('cameraBtn').onclick=()=>{enableScanSound();pairingCamera=false;startCamera();};
el('closeCamera').onclick=stopCamera;
viewer.addEventListener('cancel',e=>{e.preventDefault();stopCamera();});
async function restartPreview(change){
  if(!reader?.isScanning)return;
  change();await stopCamera();
  if(pairingCamera || !el('formPage').hidden)await startCamera();
}
el('flip').onclick=()=>restartPreview(()=>{cameraSide=cameraSide==='user'?'environment':'user';});
// The bundled html5-qrcode decoder reads qrRegion and its canvas on each frame.
function resizeScanRegion(){
  const video=el('camera').querySelector('video');
  if(!reader?.isScanning || !video || !reader.canvasElement)return;
  fitPreview(video);
  const width=video.clientWidth,height=video.clientHeight,region=scanRegion(width,height);
  const x=(width-region.width)/2,y=(height-region.height)/2;
  reader.qrRegion={x,y,...region};
  reader.canvasElement.width=region.width;reader.canvasElement.height=region.height;
}
new ResizeObserver(resizeScanRegion).observe(viewer);
function updateGuideButton(){
  viewer.classList.toggle('fullBarcode',!pairingCamera && fullBarcode);
  const button=el('resizeGuide');
  button.hidden=pairingCamera;
  if(pairingCamera)return;
  const label=fullBarcode?'Use smaller scan area':'Scan full screen';
  button.setAttribute('aria-pressed',String(fullBarcode));
  button.title=label;
  button.setAttribute('aria-label',label);
}
el('resizeGuide').onclick=()=>{
  if(pairingCamera)return;
  fullBarcode=!fullBarcode;
  try{localStorage.setItem(frameKey,fullBarcode?'full':'compact');}
  catch{ /* Keep the session choice when storage is full. */ }
  updateGuideButton();
  resizeScanRegion();
};
el('torch').onclick=async()=>{
  try{await reader.applyVideoConstraints({advanced:[{torch:!light}]});light=!light;el('torch').setAttribute('aria-pressed',String(light));}
  catch{el('torch').hidden=true;}
};
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)void stopCamera();
});
window.addEventListener('pagehide',stopCamera);
try{init();}catch(error){message(error.message);}
