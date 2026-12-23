const release='114';
const cacheName='po-mobile-store-v'+release;
self.addEventListener('message',event=>{
  if(event.data?.type==='scanner-release')event.source?.postMessage({type:'scanner-release',release});
});
const files=['./','index.html','scanner.css?v=107','phone.js?v=108','capture.js?v=109','decode.js?v=103','vendor/zxing.js','vendor/zxing_reader.wasm','product-names.json','socket.js?v=80','install.js?v=114','vendor/html5-qrcode.min.js','icon-192.png','icon-512.png','manifest.webmanifest'];
self.addEventListener('install',e=>e.waitUntil(caches.open(cacheName).then(c=>c.addAll(files.map(file=>new Request(new URL(file,self.registration.scope),{cache:"reload"})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(Promise.all([caches.delete('po-mobile-store-v62'),caches.delete('po-mobile-store-v61')]).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET'||!e.request.url.startsWith(self.registration.scope))return;
  const url=new URL(e.request.url);
  if(e.request.mode==='navigate' && ['./','index.html'].some(path=>new URL(path,self.registration.scope).pathname===url.pathname)){
    e.respondWith(caches.open(cacheName).then(async cache=>(await cache.match(new URL('./',self.registration.scope))) || fetch(e.request)));
    return;
  }
  e.respondWith(fetch(e.request,e.request.mode==='navigate'?{cache:'no-cache'}:{}).catch(()=>caches.match(e.request).then(hit=>hit || (e.request.mode==='navigate'?caches.match(new URL('./',self.registration.scope)):Response.error()))));
});
