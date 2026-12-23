(()=>{
'use strict';
const modal=el('capture'), live=el('liveView'), video=live.querySelector('video');
const continuous=el('continuousScan');
const sheet=el('scanSheet'), manual=el('manualCode'), amount=el('scanAmount');
const details=sheet.querySelector('.entryDetails'),amountError=el('amountError');
const flash=el('flashScan'), hint=el('aimHint'), error=el('sheetError');
const formats=['ean_13','ean_8','upc_a','upc_e','code_128','code_39','qr_code'];
const valid=code=>/^[a-zA-Z0-9][a-zA-Z0-9 ._:/+-]{0,127}$/.test(code);
const draftKey=entryKey+'-capture';
let editCode=null,editQty;
const removeEntry=el('removeEntry'),retryItem=el('retryItem');
let session, previous='', clearFrames=0, lookupTimer, current='', manualMode=false;
function position(){
  const v=window.visualViewport;
  modal.style.setProperty('--visible',(v?.height||innerHeight)+'px');
  modal.style.setProperty('--offset',(v?.offsetTop||0)+'px');
  sheet.classList.toggle('compact',(v?.height||innerHeight)<320);
  if(!sheet.hidden && document.activeElement===manual)details.scrollTop=details.scrollHeight;
}
window.visualViewport?.addEventListener('resize',position);
window.visualViewport?.addEventListener('scroll',position);
window.addEventListener('resize',position);
function open(){
  position();
  if(!modal.open)modal.showModal();
}
function release(){
  const s=session;
  session=null;
  if(!s)return;
  clearTimeout(s.timer);
  s.worker?.terminate();
  s.stream?.getTracks().forEach(t=>t.stop());
  video.srcObject=null;
  live.hidden=true;
}
function close(){
  release();
  sheet.hidden=true;
  clearTimeout(lookupTimer);
  modal.close();
}
modal.addEventListener('close',()=>{if(!modal.open)release();});
modal.oncancel=e=>{e.preventDefault();if(sheet.hidden)close();else dismiss();};
el('exitScan').onclick=close;
window.addEventListener('pagehide',close);
document.addEventListener('visibilitychange',()=>{
  if(document.hidden && session){
    release();
    if(sheet.hidden)close();
  }
});
function keepDraft(){
  if(sheet.hidden || editCode)return;
  try{localStorage.setItem(draftKey,JSON.stringify({code:manual.value,qty:amount.value,lease:device.lease}));}
  catch{error.textContent='Phone storage is full.';}
}
function dismiss(){
  if(!editCode)try{localStorage.removeItem(draftKey);}catch{}
  editCode=null;
  clearTimeout(lookupTimer);
  sheet.hidden=true;
  current='';
  if(!session)close();
  else if(session.track?.readyState==='live')video.play().catch(()=>{});
}
el('dismissEntry').onclick=dismiss;
function product(name){
  el('sheetName').textContent=name || (editCode?'Unrecognized barcode':manualMode?'Enter barcode':'Scanned barcode');
  if(name)error.textContent='';
}
function lookup(){
  current=manual.value.trim();
  error.textContent='';
  product(names.get(barcodeKey(current)));
  clearTimeout(lookupTimer);
  if(valid(current)&&ready&&link?.open)lookupTimer=setTimeout(()=>{
    sendToDesktop({type:'check-barcode',order:device.order,barcode:current});
  },manualMode?220:0);
}
document.addEventListener('inventoryLookup',({detail:m})=>{
  if(sheet.hidden || m.barcode!==current)return;
  if(m.name&&!m.reason){names.set(barcodeKey(current),m.name);product(m.name);}
  else if(m.reason==='Barcode not in inventory')product('');
});
document.addEventListener('namesLoaded',()=>{if(!sheet.hidden)lookup();});
function enter(code,kind,draft){
  if(!paired || (!sheet.hidden && kind!=='hardware'))return;
  if(kind==='hardware')release();
  manualMode=kind==='manual';
  editCode=kind==='edit'?code:null;
  editQty=draft?.qty;
  modal.setAttribute('aria-label',editCode?'Edit item':'Scan Barcode');
  removeEntry.hidden=!editCode;
  retryItem.hidden=!editCode || scanName(code)!=='Barcode not in inventory';
  live.hidden=!session;
  sheet.reset();
  manual.value=code;
  el('manualLabel').hidden=!manualMode;
  el('sheetCode').textContent=manualMode?'':code;
  amount.value=draft?.qty??'1';
  sheet.hidden=false;
  sheet.scrollTop=0;
  details.scrollTop=0;
  lookup();stepState();open();keepDraft();
  if(!draft && !manualMode){navigator.vibrate?.(60);scanBeep();}
  if(manualMode)manual.focus();
  else if(kind==='hardware'){amount.focus();amount.select();}
  else el('dismissEntry').focus({preventScroll:true});
}
document.addEventListener('editScan',({detail:code})=>{
  const qty=balances().get(code);
  if(qty)enter(code,'edit',{qty});
});
document.addEventListener('scanBalances',({detail:groups})=>{
  if(!editCode || sheet.hidden)return;
  if(!groups.has(editCode)){dismiss();return;}
  retryItem.hidden=scanName(editCode)!=='Barcode not in inventory';
  const name=names.get(barcodeKey(editCode));
  if(name && retryItem.hidden)el('sheetName').textContent=name;
});
removeEntry.onclick=()=>{if(editCode)askDelete([editCode],removeEntry);};
retryItem.onclick=()=>{if(editCode)resolveItem(editCode,error);};
manual.onkeydown=e=>{
  if(e.key!=='Enter'||e.isComposing)return;
  e.preventDefault();
  if(!valid(manual.value.trim())){
    error.textContent='Invalid barcode.';
    details.scrollTop=details.scrollHeight;
    return;
  }
  amount.focus();
};
manual.oninput=()=>{lookup();details.scrollTop=details.scrollHeight;};
manual.onfocus=()=>{details.scrollTop=details.scrollHeight;};
sheet.oninput=keepDraft;
function stepState(){
  const validQty=/^[1-9]\d{0,5}$/.test(amount.value);
  const invalid=amount.value!==''&&!validQty;
  el('lessScan').disabled=!validQty||Number(amount.value)<=1;
  el('moreScan').disabled=invalid||Number(amount.value)>=999999;
  amountError.textContent=invalid?'Invalid quantity.':'';
  amount.setAttribute('aria-invalid',String(invalid));
  return validQty;
}
amount.oninput=()=>{stepState();error.textContent='';};
amount.onfocus=()=>amount.select();
amount.onmousedown=e=>{if(document.activeElement===amount && e.button===0)e.preventDefault();};
amount.onclick=()=>amount.select();
for(const [id,step] of [['lessScan',-1],['moreScan',1]]){
  const button=el(id);
  // Keep the numeric keyboard open without opening it for stepper-only taps.
  button.onpointerdown=e=>{
    if(e.button===0 && document.activeElement===amount)e.preventDefault();
  };
  button.onclick=()=>{
    amount.value=Math.max(1,Math.min(999999,(parseInt(amount.value,10)||0)+step));
    stepState();keepDraft();error.textContent='';
  };
}
sheet.onsubmit=e=>{
  e.preventDefault();
  if(!paired || sheet.hidden || el('duplicateScan').open)return;
  if(!editCode && !valid(current)){error.textContent='Invalid barcode.';manual.focus();details.scrollTop=details.scrollHeight;return;}
  if(!stepState()){
    amountError.textContent='Invalid quantity.';
    amount.setAttribute('aria-invalid','true');
    amount.focus();amount.select();return;
  }
  if(editCode){
    const latest=balances().get(editCode);
    if(latest===undefined){dismiss();return;}
    if(latest!==editQty){
      editQty=latest;
      amountError.textContent='Quantity changed to '+latest+'. Save again to replace it.';
      return;
    }
    if(!queueChange(editCode,Number(amount.value),'set',editQty)){error.textContent='Phone storage is full.';return;}
    dismiss();renderItems();itemNotice('Saved');flush();return;
  }
  submitProduct(current,Number(amount.value),(barcode,qty)=>{
    if(sheet.hidden||!paired)return;
    if(!queueChange(barcode,qty,'add')){error.textContent='Phone storage is full.';return;}
    recentCode=barcodeKey(barcode);
    search.value='';searchOpen=false;
    if(!continuous.checked || !session?.stream || session.ended)release();
    dismiss();renderItems();setTimeout(flush,0);
  },()=>{amountError.textContent='Total cannot exceed 999,999.';});
};
el('typeScan').onclick=()=>enter('','manual');
async function torch(s,on){
  if(!s.track||s.busy)return;
  s.busy=true;
  try{
    await s.track.applyConstraints({advanced:[...s.controls,{torch:on}]});
    if(session===s){s.light=on;flash.setAttribute('aria-pressed',String(on));}
  }catch{if(session===s)flash.disabled=true;}
  finally{s.busy=false;}
}
flash.onclick=()=>{if(session){session.manualLight=true;torch(session,!session.light);}};
function lowLight(s){
  if(flash.disabled||s.light||s.manualLight||performance.now()-s.lastSample<400)return;
  s.lastSample=performance.now();
  const ctx=s.sample;
  ctx.drawImage(video,0,0,16,12);
  const pixels=ctx.getImageData(0,0,16,12).data;
  let sum=0;
  for(let i=0;i<pixels.length;i+=4)sum+=(pixels[i]+2*pixels[i+1]+pixels[i+2])/4;
  s.dark=sum/192<40?s.dark+1:0;
  if(s.dark>=3)torch(s,true);
}
function unavailable(s,text='Use the device scanner button'){
  if(session!==s)return;
  s.ended=true;
  clearTimeout(s.timer);
  s.stream?.getTracks().forEach(t=>t.stop());
  s.worker?.terminate();
  flash.disabled=true;
  live.classList.add('noVideo');
  hint.textContent=text;
}
const areaSize=el('areaSize'),guide=live.querySelector('.brackets');
function showArea(){
  live.classList.toggle('expanded',fullBarcode);
  areaSize.setAttribute('aria-pressed',String(fullBarcode));
  areaSize.title=fullBarcode?'Use smaller scan area':'Use full scan area';
}
showArea();
areaSize.onclick=()=>{
  fullBarcode=!fullBarcode;
  try{localStorage.setItem(frameKey,fullBarcode?'full':'compact');}catch{}
  showArea();
  if(session)session.filter=productReadFilter();
};
// Map the visible guide back to source pixels, accounting for object-fit: cover.
function scanPixels(s){
  const box=guide.getBoundingClientRect(),view=video.getBoundingClientRect();
  const scale=Math.max(view.width/video.videoWidth,view.height/video.videoHeight);
  const width=Math.min(video.videoWidth,Math.round(box.width/scale));
  const height=Math.min(video.videoHeight,Math.round(box.height/scale));
  const x=Math.floor((video.videoWidth-width)/2),y=Math.floor((video.videoHeight-height)/2);
  const canvas=s.canvas ||= document.createElement('canvas');
  if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(video,x,y,width,height,0,0,width,height);
  return canvas;
}
function result(s,code='',format){
  if(session!==s)return;
  if(sheet.hidden && s.full===fullBarcode){
    if(!code){if(++clearFrames>=4)previous='';}
    else{
      clearFrames=0;
      const type=Html5QrcodeSupportedFormats[String(format).toUpperCase().replace(/[-_ ]/g,'').replace(/^(EAN|UPC)/,'$1_')];
      if(previous!==code && s.filter(code,type,s.frame)){
        previous=code;
        s.filter=productReadFilter();
        enter(code,'camera');
      }
    }
  }
  schedule(s);
}
function schedule(s){
  if(session===s&&!s.ended)s.timer=setTimeout(()=>tick(s),Math.max(0,80-(performance.now()-s.start)));
}
async function tick(s){
  if(session!==s||s.ended)return;
  s.start=performance.now();
  if(!sheet.hidden || video.readyState<2 || s.frame===video.currentTime)return schedule(s);
  s.frame=video.currentTime;
  lowLight(s);
  s.full=fullBarcode;
  const pixels=scanPixels(s);
  if(s.detector){
    try{
      const [hit]=await s.detector.detect(pixels);
      return result(s,hit?.rawValue,hit?.format);
    }catch{s.detector=null;}
  }
  if(session!==s)return;
  try{
    if(!s.worker){
      s.worker=new Worker('decode.js?v=103');
      s.worker.onmessage=({data})=>data.failed?unavailable(s,'Type a barcode or use the device scanner button'):result(s,data.code,data.format);
      s.worker.onerror=()=>unavailable(s,'Type a barcode or use the device scanner button');
    }
    if(window.OffscreenCanvas && window.createImageBitmap){
      const bitmap=await createImageBitmap(pixels);
      if(session!==s){bitmap.close();return;}
      s.worker.postMessage(bitmap,[bitmap]);
    }else{
      const frame=pixels.getContext('2d').getImageData(0,0,pixels.width,pixels.height);
      s.worker.postMessage(frame,[frame.data.buffer]);
    }
  }catch{unavailable(s,'Type a barcode or use the device scanner button');}
}
// Android may expose several rear lenses, with the ultra-wide listed first.
async function openProductCamera(s){
  const media=navigator.mediaDevices;
  const samsung=await galaxyS25Ultra;
  const quality={width:{ideal:1920},height:{ideal:1080},focusMode:{ideal:'continuous'}};
  const rank=cam=>{
    if(/front|user|facetime/i.test(cam.label))return 5;
    if(isUltraWide(cam.label)||/macro|telephoto|\b[235]x\b/i.test(cam.label))return 4;
    if(/main|standard|\b1(?:[.,]0)?\s*[x×]/i.test(cam.label))return 0;
    if(/\bcamera2?\s+0\b/i.test(cam.label)&&/back|rear/i.test(cam.label))return samsung?0.25:0.5;
    const score=cameraRank(cam,samsung);
    return score===0?0.75:score;
  };
  async function cameras(){
    try{
      return (await media.enumerateDevices()).filter(d=>d.kind==='videoinput'&&d.deviceId&&d.label)
        .sort((a,b)=>rank(a)-rank(b));
    }catch{return [];}
  }
  async function acquire(selection){
    if(session!==s)return null;
    const stream=await media.getUserMedia({audio:false,video:{...quality,...selection}});
    if(session!==s){stream.getTracks().forEach(t=>t.stop());return null;}
    s.stream=stream;
    return stream;
  }
  const fallback=()=>acquire({facingMode:{ideal:'environment'}});
  let list=await cameras();
  if(!list.some(d=>rank(d)<2)){
    // Permission can reveal the physical devices. Never display the probe stream.
    const probe=await fallback();
    if(!probe)return null;
    const track=probe.getVideoTracks()[0];
    list=await cameras();
    const best=list[0],active=list.find(d=>d.deviceId===track.getSettings().deviceId)||track;
    if(!best||rank(best)>=2||rank(active)<=rank(best))return probe;
    probe.getTracks().forEach(t=>t.stop());
  }
  for(const camera of list){
    if(rank(camera)>=2)break;
    try{return await acquire({deviceId:{exact:camera.deviceId}});}
    catch(e){if(e.name==='NotAllowedError'||e.name==='SecurityError')throw e;}
  }
  return fallback();
}
el('newItem').onclick=async()=>{
  if(!paired||session)return;
  enableScanSound();
  previous='';clearFrames=0;
  continuous.checked=false;
  const s=session={filter:productReadFilter(),dark:0,lastSample:0};
  live.hidden=false;live.classList.remove('noVideo');
  hint.textContent='';
  flash.disabled=true;flash.setAttribute('aria-pressed','false');
  open();
  if(!isSecureContext || (location.protocol!=='https:' && location.hostname!=='localhost'))return unavailable(s,'Open with HTTPS to use the camera.');
  try{
    const stream=await openProductCamera(s);
    if(!stream)return;
    if(session!==s){stream.getTracks().forEach(t=>t.stop());return;}
    s.stream=stream;s.track=stream.getVideoTracks()[0];
    s.track.onended=()=>unavailable(s);
    const caps=s.track.getCapabilities?.()||{};
    s.controls=[];
    if(caps.focusMode?.includes('continuous'))s.controls.push({focusMode:'continuous'});
    if(await galaxyS25Ultra && caps.zoom?.min<=1 && caps.zoom.max>=1 && s.track.getSettings().facingMode!=='user')s.controls.push({zoom:1});
    if(s.controls.length)await s.track.applyConstraints({advanced:s.controls}).catch(()=>{});
    if(session!==s)return;
    flash.disabled=!caps.torch;
    video.srcObject=stream;
    await video.play();
    const sample=document.createElement('canvas');sample.width=16;sample.height=12;
    s.sample=sample.getContext('2d',{willReadFrequently:true});
    try{
      const supported=await BarcodeDetector.getSupportedFormats();
      if(formats.every(f=>supported.includes(f)))s.detector=new BarcodeDetector({formats});
    }catch{}
    tick(s);
  }catch{unavailable(s);}
};
// Hold fast digit bursts until Enter. Replay ordinary typing into its original field.
let digits='',target,last=0,timer;
function replay(){
  clearTimeout(timer);
  const value=digits;digits='';
  if(!value || !(target instanceof HTMLInputElement) || target.readOnly || target.disabled)return;
  const room=target.maxLength<0?value.length:target.maxLength-target.value.length+target.selectionEnd-target.selectionStart;
  target.setRangeText(value.slice(0,Math.max(0,room)),target.selectionStart,target.selectionEnd,'end');
  target.dispatchEvent(new Event('input',{bubbles:true}));
}
window.addEventListener('keydown',e=>{
  if(!paired || el('listPage').hidden || selecting ||
     document.querySelector('dialog[open]:not(#capture)') || e.isComposing || e.altKey || e.ctrlKey || e.metaKey)return;
  if(!sheet.hidden)return;
  const now=e.timeStamp;
  if(now-last>=50 || target!==e.target)replay();
  if(/^\d$/.test(e.key)&&!e.repeat){
    e.preventDefault();e.stopImmediatePropagation();
    digits+=e.key;target=e.target;last=now;
    clearTimeout(timer);timer=setTimeout(replay,55);return;
  }
  if(e.key==='Enter' && digits.length>=6){
    e.preventDefault();e.stopImmediatePropagation();
    const code=digits;digits='';clearTimeout(timer);
    if(valid(code))enter(code,'hardware');
    return;
  }
  replay();
},true);
window.addEventListener('blur',replay);
if(paired && !el('listPage').hidden){
  try{
    const draft=JSON.parse(localStorage.getItem(draftKey));
    if(draft?.lease===device.lease && draft?.code)enter(draft.code,'manual',draft);
  }catch{}
}
})();
