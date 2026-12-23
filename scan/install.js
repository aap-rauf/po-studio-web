if ('serviceWorker' in navigator) {
  const workers=navigator.serviceWorker;
  const pageRelease=document.querySelector('meta[name="scanner-release"]').content;
  const releaseKey='po-scanner-last-release';
  try {
    const previous=Number(localStorage.getItem(releaseKey));
    if(Number(pageRelease)>previous){
      localStorage.setItem(releaseKey,pageRelease);
      if(previous){
        const toast=document.getElementById('updateToast');
        toast.hidden=false;
        requestAnimationFrame(()=>{toast.textContent='Scanner updated';});
        setTimeout(()=>{toast.hidden=true;},5000);
      }
    }
  } catch {}
  let registration, checking=false, availableRelease;
  function applyUpdate(){
    if(!availableRelease || document.hidden || document.getElementById('listPage').hidden ||
       !document.getElementById('selectionBar').hidden || document.querySelector('dialog[open]'))return;
    observer.disconnect();
    location.reload();
  }
  const observer=new MutationObserver(applyUpdate);

  function readRelease(){
    workers.controller?.postMessage({type:'scanner-release'});
  }
  workers.addEventListener('message',event=>{
    if(event.source!==workers.controller || event.data?.type!=='scanner-release' ||
       event.data.release===pageRelease || event.data.release===availableRelease)return;
    availableRelease=event.data.release;
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['hidden','open']});
    applyUpdate();
  });
  workers.addEventListener('controllerchange',readRelease);

  async function checkUpdate(){
    if(!registration || checking || document.hidden || !navigator.onLine)return;
    checking=true;
    try{await registration.update();}catch{/* Retry on the next foreground check. */}
    finally{checking=false;}
  }
  workers.register('./sw.js',{updateViaCache:'none'}).then(result=>{
    registration=result;
    readRelease();
    checkUpdate();
  }).catch(()=>{});
  document.addEventListener('visibilitychange',()=>{applyUpdate();checkUpdate();});
  window.addEventListener('online',checkUpdate);
  window.addEventListener('pageshow',checkUpdate);
  setInterval(checkUpdate,60000);
}
const installCard=document.getElementById('installCard');
const installButton=document.getElementById('install');
const installHelp=document.getElementById('installHelp');

const standalone=matchMedia('(display-mode: standalone)');
let installed=standalone.matches || navigator.standalone;
function hideInstall(){
  installCard.hidden=true;
  installButton.onclick=null;
}
window.addEventListener('appinstalled',()=>{
  installed=true;
  hideInstall();
});
const inWebView=/Android/i.test(navigator.userAgent) && /;\s*wv\b/i.test(navigator.userAgent);
const androidPhone=/Android/i.test(navigator.userAgent);
const appleMobile=/iPad|iPhone|iPod/.test(navigator.userAgent);
if(!installed && androidPhone && !inWebView){
  installHelp.textContent='Android · Test build';
  installButton.setAttribute('aria-label','Download APK');
  installButton.lastChild.textContent='Download APK';
  installButton.style.whiteSpace='nowrap';
  installCard.hidden=installButton.hidden=false;
  installButton.onclick=()=>{
    const link=document.createElement('a');
    link.href='./PO-Scanner.apk';
    link.download='PO-Scanner.apk';
    document.body.append(link);
    link.click();
    link.remove();
  };
}
window.addEventListener('beforeinstallprompt',event=>{
  if(androidPhone || appleMobile || installed || standalone.matches)return;
  event.preventDefault();
  installHelp.textContent='Add to home screen';
  installCard.hidden=installButton.hidden=false;
  installButton.onclick=async()=>{
    installButton.onclick=null;
    try{
      await event.prompt();
      hideInstall();
    }catch{
      installButton.hidden=true;
      installHelp.textContent='Open the browser menu to install.';
    }
  };
});
if(!installed && appleMobile){
  installHelp.textContent='Tap Share → Add to Home Screen';
  installCard.hidden=false;
}
