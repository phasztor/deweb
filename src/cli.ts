// CHAPS CLI — the Termux entry point. Commands:
//   join <token>   run the connectability ladder against an invite, print the winning rung
//   (the invite token is the out-of-band artifact, SPEC R1 rung 8; join races rungs 1-8)
//   serve [port]   start a local HTTP server (health + invite + a tiny web trial page)
//   selftest       run the ladder self-check (rung 8 floor + relay-only) without network
// Node lacks WebRTC; polyfill from @roamhq/wrtc *if available* so Trystero can run headless.
// On Termux/Android the native module won't build — we skip it (serve/selftest still work;
// join/host that need WebRTC must run in a browser instead).
try {
  const g = globalThis as any
  if (!g.RTCPeerConnection) {
    const wrtc = await import('@roamhq/wrtc')
    g.RTCPeerConnection = wrtc.RTCPeerConnection
    g.RTCSessionDescription = wrtc.RTCSessionDescription
    g.RTCIceCandidate = wrtc.RTCIceCandidate
  }
} catch {
  // no wrtc (Termux) — fine for serve/selftest; join/host will report "WebRTC unavailable"
}
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { createInvite, verifyInvite } from './invite.js'
import { connectLadder } from './ladder.js'
import { SignalingStore, SIGNAL_CORS, parseSignalBody } from './signaling.js'
import { hostSignalBase } from './hosturl.js'
import { Room } from './room.js'

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : def
}

async function cmdJoin(token: string) {
  const invite = verifyInvite(token)
  const noQr = process.argv.includes('--no-qr')
  const r = await connectLadder(invite, {
    budgetMs: Number(arg('budget', '20000')),
    timeouts: noQr ? { 8: 0 } : undefined,
    onRung: (rung, o) => console.error(`rung ${rung}: ${o}`),
  })
  if (!r) {
    console.log('relay-only (no direct path within budget)')
    return
  }
  console.log(`connected via rung ${r.rung} (${r.transport})`)
}

function cmdServe(port: number) {
  // The host embeds its LAN signaling URL in the invite so a joiner whose page is served by
  // its *own* Termux server still posts /signal to the laptop (not to itself). Falls back to
  // same-origin when no private IPv4 is available.
  const hostBase = hostSignalBase(port)
  const { token: sharedToken } = createInvite({ app: 'chaps.local', room: 'demo', ttlSec: 3600, host: hostBase ?? undefined })
  const store = new SignalingStore()
  const room = new Room({ ttlMs: 60_000 })
  const readBody = (req: any) => new Promise<string>((r) => { let b = ''; req.on('data', (c: string) => (b += c)); req.on('end', () => r(b)) })
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`)
    if (url.pathname === '/health' && req.method === 'OPTIONS') {
      res.writeHead(204, SIGNAL_CORS)
      res.end()
      return
    }
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json', ...SIGNAL_CORS })
      res.end(JSON.stringify({ ok: true, rung: 'ladder-ready', host: hostBase }))
      return
    }
    if (url.pathname === '/presence' && req.method === 'POST') {
      try {
        const b = JSON.parse((await readBody(req)) || '{}')
        const m = room.join(String(b.id ?? ''), { name: b.name, ua: b.ua })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, joinedAt: m.joinedAt, count: room.count }))
      } catch (e: any) {
        res.writeHead(400, { 'content-type': 'text/plain' })
        res.end(e.message)
      }
      return
    }
    if (url.pathname === '/presence' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ count: room.count, members: room.list() }))
      return
    }
    if (url.pathname === '/invite') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(sharedToken)
      return
    }
    if (url.pathname === '/signal' && req.method === 'OPTIONS') {
      res.writeHead(204, SIGNAL_CORS)
      res.end()
      return
    }
    if (url.pathname === '/signal' && req.method === 'POST') {
      try {
        const m = parseSignalBody(await readBody(req))
        store.post(m.from, m.to, m.data)
        res.writeHead(200, { 'content-type': 'text/plain', ...SIGNAL_CORS })
        res.end('ok')
      } catch (e: any) {
        res.writeHead(400, { 'content-type': 'text/plain', ...SIGNAL_CORS })
        res.end(e.message)
      }
      return
    }
    if (url.pathname === '/signal' && req.method === 'GET') {
      const to = url.searchParams.get('to') ?? ''
      const since = Number(url.searchParams.get('since') ?? 0)
      const r = store.poll(to, since)
      res.writeHead(200, { 'content-type': 'application/json', ...SIGNAL_CORS })
      res.end(JSON.stringify(r))
      return
    }
    if (url.pathname === '/' || url.pathname === '/join' || url.pathname === '/join.html') {
      const html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>CHAPS join</title>
<style>body{font-family:system-ui;max-width:34rem;margin:1.5rem auto;padding:0 1rem}textarea{width:100%;height:5rem;font-family:monospace;font-size:.8rem}button{padding:.6rem 1rem;font-size:1rem}#log{white-space:pre-wrap;background:#f5f5f5;padding:.6rem;min-height:3rem;font-size:.85rem}</style>
<h1>CHAPS — join</h1><p>Paste the invite or scan the host QR, then Join.</p>
<div><button id=scan>Scan QR</button> <button id=join>Join</button></div><div id=qr></div>
<textarea id=token placeholder="chaps:..."></textarea><div><input type=file id=file></div><div id=log>idle.</div>
<script type=module>
import {Html5Qrcode} from 'https://esm.sh/html5-qrcode@2.3.8'
const $=id=>document.getElementById(id),log=m=>{$('log').textContent+='\\n'+m;console.log(m)}
let scan=null
$('scan').onclick=async()=>{try{scan=new Html5Qrcode('qr');await scan.start({facingMode:'environment'},{fps:10,qrbox:240},t=>{$('token').value=t;log('scanned');stop()})}catch(e){log('scan err '+e.message)}}
function stop(){if(scan)scan.stop().catch(()=>{});scan=null}
function parse(t){let b=t.split(':')[1].split('.')[0].replace(/-/g,'+').replace(/_/g,'/');while(b.length%4)b+='=';return JSON.parse(decodeURIComponent(escape(atob(b))))}
const me='j'+Math.random().toString(36).slice(2,8)
let BASE=''
const post=(to,data)=>fetch(BASE+'/signal',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({from:me,to,data})})
const waitIce=pc=>new Promise(r=>{if(pc.iceGatheringState==='complete')return r();pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')r()}})
// tiny data-channel protocol (mirrors src/protocol.ts): JSON envelope, HELLO/PING/PONG.
const env=(t,body)=>({v:1,t,id:Math.random().toString(16).slice(2),ts:Date.now(),from:me,body})
// chunked+verified transfer (mirrors src/transfer.ts + src/integrity.ts) over the data channel.
const CHUNK=16384
async function sha256hex(buf){const d=await crypto.subtle.digest('SHA-256',buf);return [...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,'0')).join('')}
async function sendFile(file){const dc=link.dc;const id=Math.random().toString(16).slice(2);const data=new Uint8Array(await file.arrayBuffer());const total=Math.ceil(data.length/CHUNK)||1;const digest=await sha256hex(data)
  dc.send(JSON.stringify({v:1,t:'META',id,seq:0,total,len:data.length,name:file.name,digest:'sha256:'+digest}))
  for(let seq=0;seq<total;seq++){const off=seq*CHUNK;const part=data.subarray(off,Math.min(off+CHUNK,data.length));await new Promise(r=>{const wait=()=>{if(dc.bufferedAmount>CHUNK*2)setTimeout(wait,5);else r()};wait()});dc.send(JSON.stringify({v:1,t:'CHUNK',id,seq,total,len:part.length}));dc.send(part.buffer.slice(part.byteOffset,part.byteOffset+part.byteLength))}
  dc.send(JSON.stringify({v:1,t:'DONE',id,seq:total,total,len:0}));log('sent '+file.name+' ('+data.length+'B, '+total+' chunks, sha256 '+digest.slice(0,12)+'…)')}
// receive side: reassemble by id, verify sha256 on DONE
const rbufs=new Map();let rpend=null
async function onBinary(buf){if(!rpend)return;const{id,seq}=rpend;rpend=null;const b=rbufs.get(id);if(!b||b.parts.has(seq))return;b.parts.set(seq,new Uint8Array(buf));b.got++;if(b.ack)b.ack.send(JSON.stringify({v:1,t:'ACK',id,seq,total:b.total,len:buf.byteLength}))}
async function onText(raw){let h;try{h=JSON.parse(raw)}catch{return}if(h.v!==1)return
  if(h.t==='META'){rbufs.set(h.id,{total:h.total,len:h.len,parts:new Map(),got:0,name:h.name,digest:h.digest,ack:null});rpend=null}
  else if(h.t==='CHUNK'){rpend={id:h.id,seq:h.seq}}
  else if(h.t==='DONE'){const b=rbufs.get(h.id);if(!b)return;if(b.got===b.total){const out=new Uint8Array(b.len);let off=0;for(let i=0;i<b.total;i++){const p=b.parts.get(i);if(!p)return;out.set(p,off);off+=p.length}const got=await sha256hex(out);if(b.digest&&('sha256:'+got)!==b.digest){log('REJECT '+b.name+' — digest mismatch');rbufs.delete(h.id);return}log('RECEIVED '+b.name+' ('+b.len+'B) verified sha256 '+got.slice(0,12)+'…')}rbufs.delete(h.id)}
  else if(h.t==='ABORT'){rbufs.delete(h.id)}}
// reconnect FSM (mirrors src/reconnect.ts): NEW→CONNECTING→OPEN→DEGRADED→CLOSED, backoff+jitter.
let pc=null,link=null,state='NEW',attempts=0,since=0,stopped=false,hb=null,retry=null
const backoff=(n)=>Math.min(15000,500*Math.pow(2,n))*(0.5+Math.random()*0.5)
function setState(s){state=s;log('state: '+s)}
function clearTimers(){if(hb)clearTimeout(hb),hb=null;if(retry)clearTimeout(retry),retry=null}
function onWire(raw){let e;try{e=JSON.parse(raw)}catch{onText(raw);return}if(e.t==='HELLO'){log('HELLO from peer "'+(e.body&&e.body.name||'?')+'" — two-way data OK');link.send('PONG',{name:'phone'})}else if(e.t==='PING'){link.send('PONG',{name:'phone'})}else if(e.t==='PONG'){log('PONG from peer "'+(e.body&&e.body.name||'?')+'"')}else{onText(raw)}}
function heartbeat(){if(stopped||!link)return;const alive=link.alive();if(!alive){setState('DEGRADED');drop()}else if(state==='DEGRADED')setState('OPEN');hb=setTimeout(heartbeat,5000)}
function drop(){clearTimers();const h=pc;pc=null;link=null;try{h&&h.close()}catch{};if(stopped)return;attempts++;setState('DEGRADED');retry=setTimeout(connectOnce,backoff(attempts-1))}
async function onMsg(m){if(m.data&&m.data.type==='answer'&&pc&&!pc.remoteDescription){await pc.setRemoteDescription(m.data.sdp);log('answer applied')}}
async function loop(){while(!stopped){try{const r=await fetch(BASE+'/signal?to='+me+'&since='+since).then(r=>r.json());since=r.since;for(const m of r.msgs)await onMsg(m)}catch{}await new Promise(r=>setTimeout(r,400))}}
async function connectOnce(){if(stopped)return;setState('CONNECTING');pc=new RTCPeerConnection();const dc=pc.createDataChannel('chaps')
  link={dc,send:(t,body)=>{if(dc.readyState==='open')dc.send(JSON.stringify(env(t,body)))},alive:()=>dc.readyState==='open'}
  dc.onopen=()=>{attempts=0;setState('OPEN');log('CONNECTED rung 1 — data channel open (LAN)');link.send('HELLO',{name:'phone'});heartbeat()}
  dc.onmessage=e=>{if(typeof e.data==='string')onWire(e.data);else onBinary(e.data)};dc.onclose=()=>{if(state!=='CLOSED')drop()}
  try{await pc.setLocalDescription(await pc.createOffer());await waitIce(pc);await post('host',{type:'offer',sdp:pc.localDescription});log('offer sent (attempt '+(attempts+1)+')...')}catch(e){drop()}}
$('file').onchange=()=>{const f=$('file').files[0];if(f&&link&&state==='OPEN')sendFile(f);else log('open the channel first')}
$('join').onclick=async()=>{const t=$('token').value.trim();if(!t.startsWith('chaps:'))return log('bad token');let inv;try{inv=parse(t)}catch{return log('bad payload')}
// Resolve the signaling base: the host's LAN URL embedded in the token wins, so a phone
// whose page was served by its own Termux server still reaches the laptop host.
BASE=(inv.host||location.origin).replace(/\\/+$/,'')
log('joining '+inv.app+'/'+inv.room+' via '+BASE)
// reachability preflight: can this device even reach the laptop's LAN server?
try{const h=await fetch(BASE+'/health',{cache:'no-store'}).then(r=>r.json());log('host reachable: rung='+h.rung+' host='+(h.host||'?'))}catch(e){stopped=true;log('CANNOT REACH HOST at '+BASE+' — same Wi-Fi? laptop IP correct? firewall?');return}
stopped=false;attempts=0;setState('NEW');connectOnce();loop()
setTimeout(()=>{if(state!=='OPEN'){stopped=true;clearTimers();setState('CLOSED');log('gave up after 60s — host reachable but no WebRTC answer at '+BASE)}},60000)}
</script>`;
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(html)
      return
    }
    if (url.pathname === '/host' || url.pathname === '/host.html') {
      const html = `<!doctype html><meta charset=utf-8><title>CHAPS host</title>
<body style="font-family:system-ui;max-width:40rem;margin:2rem auto"><h1>CHAPS host</h1>
<pre id=token style="white-space:pre-wrap;word-break:break-all"></pre><div id=log style="background:#f5f5f5;padding:.6rem;min-height:3rem"></div>
<script type=module>
const log=m=>{document.getElementById('log').textContent+='\\n'+m;console.log(m)}
document.getElementById('token').textContent=${JSON.stringify(sharedToken)}
log('hosting chaps.local/demo (LAN via laptop server)')
const post=(to,data)=>fetch('/signal',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({from:'host',to,data})})
const waitIce=pc=>new Promise(r=>{if(pc.iceGatheringState==='complete')return r();pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')r()}})
async function sha256hex(buf){const d=await crypto.subtle.digest('SHA-256',buf);return [...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,'0')).join('')}
// receive side: reassemble by id, verify sha256 on DONE (mirrors src/transfer.ts + integrity.ts)
const rbufs=new Map();let rpend=null
async function onBinary(buf,link){if(!rpend)return;const{id,seq}=rpend;rpend=null;const b=rbufs.get(id);if(!b||b.parts.has(seq))return;b.parts.set(seq,new Uint8Array(buf));b.got++;link.send('ACK',{id,seq,total:b.total,len:buf.byteLength})}
async function onText(raw,link){let h;try{h=JSON.parse(raw)}catch{return}if(h.v!==1)return
  if(h.t==='META'){rbufs.set(h.id,{total:h.total,len:h.len,parts:new Map(),got:0,name:h.name,digest:h.digest});rpend=null}
  else if(h.t==='CHUNK'){rpend={id:h.id,seq:h.seq}}
  else if(h.t==='DONE'){const b=rbufs.get(h.id);if(!b)return;if(b.got===b.total){const out=new Uint8Array(b.len);let off=0;for(let i=0;i<b.total;i++){const p=b.parts.get(i);if(!p)return;out.set(p,off);off+=p.length}const got=await sha256hex(out);if(b.digest&&('sha256:'+got)!==b.digest){log('REJECT '+b.name+' — digest mismatch');rbufs.delete(h.id);return}log('RECEIVED '+b.name+' ('+b.len+'B) verified sha256 '+got.slice(0,12)+'…')}rbufs.delete(h.id)}
  else if(h.t==='ABORT'){rbufs.delete(h.id)}}
let since=0
function onWire(raw,link){let e;try{e=JSON.parse(raw)}catch{onText(raw,link);return}if(e.t==='HELLO'){log('HELLO from peer "'+(e.body&&e.body.name||'?')+'" — two-way data OK');link.send('PONG',{name:'laptop'});setTimeout(()=>link.send('PING',{}),200)}else if(e.t==='PONG'){log('PONG from peer "'+(e.body&&e.body.name||'?')+'"')}else if(e.t==='PING'){link.send('PONG',{name:'laptop'})}else{onText(raw,link)}}
async function onMsg(m){if(m.data&&m.data.type==='offer'){
  const pc=new RTCPeerConnection()
  pc.ondatachannel=e=>{const dc=e.channel;const link={send:(t,body)=>dc.send(JSON.stringify({v:1,t,id:Math.random().toString(16).slice(2),ts:Date.now(),from:'host',body}))}
    dc.onopen=()=>{log('PEER CONNECTED — data channel open (rung 1, LAN)')}
    dc.onmessage=ev=>{if(typeof ev.data==='string')onWire(ev.data,link);else onBinary(ev.data,link)}}
  pc.onconnectionstatechange=()=>log('host conn: '+pc.connectionState)
  await pc.setRemoteDescription(m.data.sdp);await pc.setLocalDescription(await pc.createAnswer());await waitIce(pc)
  await post(m.from,{type:'answer',sdp:pc.localDescription});log('answered '+m.from)
}}
async function loop(){while(true){try{const r=await fetch('/signal?to=host&since='+since).then(r=>r.json());since=r.since;for(const m of r.msgs)await onMsg(m)}catch{}await new Promise(r=>setTimeout(r,400))}}
log('waiting for a peer...');loop()
</script>`;
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(html)
      return
    }
    if (url.pathname === '/qr') {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(`<!doctype html><meta charset=utf-8><title>CHAPS QR</title>
<script src="https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js"></script>
<body style="font-family:system-ui;text-align:center;margin:2rem">
<h1>Scan this invite</h1><div id="q" style="display:inline-block"></div>
<p style="font-size:.8rem;color:#666">open join.html on the phone → Scan QR</p>
<script>new QRCode(document.getElementById('q'),{text:${JSON.stringify(sharedToken)},width:280,height:280})</script>`)
      return
    }
    // tiny trial page
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(`<!doctype html><meta charset=utf-8><title>CHAPS</title>
<body style="font-family:system-ui;max-width:40rem;margin:2rem auto">
<h1>CHAPS</h1><p>Serverless P2P network. Ladder-ready.</p>
<p><a href=/invite>get an invite token</a></p>`)
  })
  server.listen(port, () => console.log(`CHAPS serving on http://localhost:${port}`))
  const sweep = setInterval(() => room.sweep(), 15_000)
  sweep.unref?.()
}

async function cmdHost(port: number) {
  // Headless host: no WebRTC in Node, so this process owns the room (invite + signaling +
  // presence) while the browser /host page terminates the data channels. Joiners check in
  // via POST /presence; cmdServe sweeps idle members and serves the roster at GET /presence.
  const { token: sharedToken, payload } = createInvite({ app: 'chaps.local', room: 'demo', ttlSec: 3600, host: hostSignalBase(port) ?? undefined })
  console.log(sharedToken) // the invite to share
  console.error(`hosting room ${payload.app}/${payload.room} — share the token`)
  cmdServe(port) // serves /host, /, /qr, /signal, /presence
  setInterval(() => {}, 1 << 30) // keep alive
}

async function main() {
  const cmd = process.argv[2]
  if (cmd === 'join') {
    const token = process.argv[3]
    if (!token) throw new Error('usage: join <token> [--no-qr]')
    await cmdJoin(token)
  } else if (cmd === 'host') {
    await cmdHost(Number(process.argv[3] ?? 8080))
  } else if (cmd === 'serve') {
    cmdServe(Number(process.argv[3] ?? arg('port', '8080')))
  } else if (cmd === 'selftest') {
    const { payload } = createInvite({ app: 'chaps.selftest', room: 'st' })
    const r = await connectLadder(payload, { budgetMs: 2000, stub: true, timeouts: { 1: 1, 7: 1 } })
if (r?.rung === 8) console.log('selftest OK: rung 8 floor reached')
    else throw new Error('selftest FAIL: expected rung 8')
  } else {
    console.log('usage: cli <join <token> | serve [port] | selftest>')
  }
}

main().catch((e) => {
  console.error(e.message)
  process.exit(1)
})