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
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`)
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, rung: 'ladder-ready' }))
      return
    }
    if (url.pathname === '/invite') {
      const { token } = createInvite({ app: 'chaps.local', room: 'demo', ttlSec: 600 })
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(token)
      return
    }
    if (url.pathname === '/join.html' || url.pathname === '/join') {
      const html = readFileSync(new URL('../join.html', import.meta.url), 'utf8')
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(html)
      return
    }
    if (url.pathname === '/qr') {
      const { token } = createInvite({ app: 'chaps.local', room: 'demo', ttlSec: 3600 })
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(`<!doctype html><meta charset=utf-8><title>CHAPS QR</title>
<script src="https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js"></script>
<body style="font-family:system-ui;text-align:center;margin:2rem">
<h1>Scan this invite</h1><div id="q" style="display:inline-block"></div>
<p style="font-size:.8rem;color:#666">open join.html on the phone → Scan QR</p>
<script>new QRCode(document.getElementById('q'),{text:${JSON.stringify(token)},width:280,height:280})</script>`)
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
  const room = joinRoom({ appId: payload.app }, payload.room, { onJoinError: () => {} })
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