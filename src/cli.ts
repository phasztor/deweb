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
  const { token: sharedToken, payload: sharedPayload } = createInvite({ app: 'chaps.local', room: 'demo', ttlSec: 3600 })
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`)
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, rung: 'ladder-ready' }))
      return
    }
    if (url.pathname === '/invite') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(sharedToken)
      return
    }
    if (url.pathname === '/' || url.pathname === '/join' || url.pathname === '/join.html') {
      const html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>CHAPS join</title>
<style>body{font-family:system-ui;max-width:34rem;margin:1.5rem auto;padding:0 1rem}textarea{width:100%;height:5rem;font-family:monospace;font-size:.8rem}button{padding:.6rem 1rem;font-size:1rem}#log{white-space:pre-wrap;background:#f5f5f5;padding:.6rem;min-height:3rem;font-size:.85rem}</style>
<h1>CHAPS — join</h1><p>Paste the invite or scan the host QR, then Join.</p>
<div><button id=scan>Scan QR</button> <button id=join>Join</button> <button id=stop hidden>Stop</button></div><div id=qr></div>
<textarea id=token placeholder="chaps:..."></textarea><div id=log>idle.</div>
<script type=module>
import {joinRoom} from 'https://esm.sh/trystero@0.23.0'
import {Html5Qrcode} from 'https://esm.sh/html5-qrcode@2.3.8'
const $=id=>document.getElementById(id),log=m=>{$('log').textContent+='\\n'+m;console.log(m)}
let scan=null
$('scan').onclick=async()=>{try{scan=new Html5Qrcode('qr');await scan.start({facingMode:'environment'},{fps:10,qrbox:240},t=>{$('token').value=t;log('scanned');stop()})}catch(e){log('scan err '+e.message)}}
function stop(){if(scan)scan.stop().catch(()=>{});scan=null;$('scan').hidden=false;$('stop').hidden=true}
$('stop').onclick=stop
function parse(t){const b=t.split(':')[1].split('.')[0];return JSON.parse(decodeURIComponent(escape(atob(b.replace(/-/g,'+').replace(/_/g,'/')))))}
$('join').onclick=()=>{const t=$('token').value.trim();if(!t.startsWith('chaps:'))return log('bad token');let inv;try{inv=parse(t)}catch{return log('bad payload')}
log('joining '+inv.app+'/'+inv.room);const room=joinRoom({appId:inv.app},inv.room,{onJoinError:()=>{},relayUrls:['wss://relay.damus.io','wss://nos.lol','wss://relay.nostr.band','wss://relay.snort.social']});let done=false
setTimeout(()=>{if(!done){done=true;log('no peer in 20s');room.leave()}},20000)
room.onPeerJoin(({peerId,userId})=>{if(done)return;done=true;log('CONNECTED rung 7 — peer '+peerId+' key '+(userId||'').slice(0,16))})
room.onPeerLeave(({peerId})=>log('left '+peerId))}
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
import {joinRoom} from 'https://esm.sh/trystero@0.23.0'
const log=m=>{document.getElementById('log').textContent+='\\n'+m;console.log(m)}
const app='chaps.local',room='demo'
document.getElementById('token').textContent=${JSON.stringify(sharedToken)}
log('hosting '+app+'/'+room)
const r=joinRoom({appId:app},room,{onJoinError:()=>{},relayUrls:['wss://relay.damus.io','wss://nos.lol','wss://relay.nostr.band','wss://relay.snort.social']})
r.onPeerJoin(({peerId,userId})=>log('PEER JOINED: '+peerId+' key '+(userId||'').slice(0,16)))
r.onPeerLeave(({peerId})=>log('left '+peerId))
log('waiting for a peer...')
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
}

async function cmdHost(port: number) {
  const { token, payload } = createInvite({ app: 'chaps.local', room: 'demo', ttlSec: 3600 })
  const { joinRoom } = await import('trystero')
  const room = joinRoom({ appId: payload.app }, payload.room, {
    onJoinError: () => {},
    relayUrls: ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.nostr.band', 'wss://relay.snort.social'],
  })
  room.onPeerJoin(({ peerId }: { peerId: string }) => console.error(`peer joined: ${peerId}`))
  console.log(token) // the invite to share
  console.error(`hosting room ${payload.app}/${payload.room} — share the token`)
  cmdServe(port) // also serve /qr on this port for scanning
  // keep alive
  setInterval(() => {}, 1 << 30)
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