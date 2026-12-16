const poRelayEndpoint = 'https://po-studio-relay.cybersec-rhhs.workers.dev';
async function poPairRequest(action, payload) {
  const response = await fetch(poRelayEndpoint+'/pair/'+action,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(payload),cache:'no-store',signal:AbortSignal.timeout(8000)
  });
  if (!response.ok) {
    const errors = {401:'Scan a new desktop QR to pair again.',410:'QR expired or already used. Scan a new desktop QR.',429:'Too many requests. Try again shortly.'};
    const error = new Error(errors[response.status] || 'Relay unavailable. Try again shortly.');
    error.status = response.status;
    throw error;
  }
  return response.json();
}

// The QR key stays on the two devices. Each connection has a fresh salt.
async function poSocket(device,role,onReady,onLost) {
  const {ticket}=await poPairRequest('ticket',{room:device.room,secret:device.secret});
  const socket=new WebSocket(poRelayEndpoint.replace('https:','wss:')+'/pair/ws?room='+encodeURIComponent(device.room),ticket);
  socket.binaryType='arraybuffer';
  let channel,last=Date.now(),timer;
  const encode=new TextEncoder(),decode=new TextDecoder();
  const close=()=>{clearInterval(timer);socket.close();};
  const watchdog=setTimeout(()=>{if(socket.readyState!==1)close();},12000);
  timer=setInterval(()=>{
    if(Date.now()-last>75000)return close();
    if(socket.readyState===1)socket.send('ping');
  },25000);
  function detach(){
    if(!channel)return;
    const old=channel;channel=null;
    old.closed();
  }
  socket.onclose=e=>{
    clearTimeout(watchdog);clearInterval(timer);
    detach();
    onLost(e.code);
  };
  socket.onerror=close;
  socket.onmessage=event=>{
    last=Date.now();
    if(event.data==='pong')return;
    if(event.data==='offline'){detach();return;}
    if(typeof event.data!=='string'){channel?.receive(event.data);return;}
    detach();
    const {ready,lease}=JSON.parse(event.data);
    let inbound=Promise.resolve(),outbound=Promise.resolve(),sent=0,received=0;
    let parts=[],size=0;
    const handlers={};
    const key=crypto.subtle.importKey('raw',encode.encode(device.key),'HKDF',false,['deriveKey'])
      .then(base=>crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:encode.encode(ready),
        info:encode.encode('po-sync-v1/'+device.room+'/'+lease)},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']));
    // Two disjoint counter spaces prevent nonce reuse and reject replayed frames.
    function params(direction,counter){
      const iv=new Uint8Array(12);
      iv[0]=direction==='desktop'?1:2;
      new DataView(iv.buffer).setBigUint64(4,BigInt(counter));
      return {name:'AES-GCM',iv};
    }
    const c=channel={
      metadata:{lease},
      get open(){return channel===c && socket.readyState===1;},
      on(name,fn){handlers[name]=fn;},
      closed(){handlers.close?.();},
      close(){if(channel===c)close();},
      send(packet){
        if(!c.open)throw Error('Disconnected');
        const data=encode.encode(JSON.stringify(packet));
        if(data.length>4194304)throw Error('Order too large');
        outbound=outbound.then(async()=>{
          const k=await key;
          for(let pos=0;pos<data.length;pos+=60000){
            const chunk=data.subarray(pos,pos+60000),plain=new Uint8Array(chunk.length+1);
            plain[0]=pos+chunk.length===data.length?1:0;plain.set(chunk,1);
            const frame=await crypto.subtle.encrypt(params(role,++sent),k,plain);
            if(!c.open)return;
            socket.send(frame);
          }
        }).catch(c.close);
      },
      receive(frame){
        inbound=inbound.then(async()=>{
          const plain=new Uint8Array(await crypto.subtle.decrypt(params(role==='desktop'?'phone':'desktop',++received),await key,frame));
          if(!c.open)return;
          size+=plain.length-1;
          if(size>4194304)throw Error('Order too large');
          parts.push(plain.subarray(1));
          if(!plain[0])return;
          const data=new Uint8Array(size);
          let offset=0;
          for(const part of parts){data.set(part,offset);offset+=part.length;}
          parts=[];size=0;
          await handlers.data?.(JSON.parse(decode.decode(data)));
        }).catch(c.close);
      }
    };
    onReady(c);
  };
  return {destroy:close,get open(){return socket.readyState===1;}};
}
