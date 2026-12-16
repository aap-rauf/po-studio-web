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

// Read the nominated route, including a relay on the other device.
function watchRoute(connection, display) {
  const pc=connection.peerConnection;
  if(!pc?.getStats)return;
  let checking=false;
  async function check(){
    if(checking || !connection.open)return;
    checking=true;
    try {
      const stats=await pc.getStats();
      const entries=[...stats.values()];
      const transport=entries.find(s=>s.type==='transport' && s.selectedCandidatePairId);
      const pair=stats.get(transport?.selectedCandidatePairId) ||
        entries.find(s=>s.type==='candidate-pair' && s.nominated && s.state==='succeeded');
      const local=stats.get(pair?.localCandidateId)?.candidateType;
      const remote=stats.get(pair?.remoteCandidateId)?.candidateType;
      if(connection.open)display(local==='relay'||remote==='relay'?'Relay':local&&remote?'Direct':'');
    } catch { /* Some browsers omit candidate statistics. */ }
    finally { checking=false; }
  }
  check();
  const timer=setInterval(check,15000);
  const stop=()=>clearInterval(timer);
  connection.on('close',stop);
  connection.on('error',stop);
}

async function poPeerOptions(room, secret) {
  const {iceServers} = await poPairRequest('ice',{room,secret});
  if (!Array.isArray(iceServers) || !iceServers.some(server=>
    [server?.urls].flat().some(url=>/^turns?:/i.test(url)) && server.username && server.credential
  )) throw Error('Relay unavailable. Try again shortly.');
  return {config:{iceServers,iceTransportPolicy:'all'}};
}
