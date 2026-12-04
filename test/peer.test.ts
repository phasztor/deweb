import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Peer, PeerHub } from '../src/peer.js'
import type { ChannelLike } from '../src/protocol.js'

/** A channel pair supporting both string (control) and ArrayBuffer (bulk) frames. */
class FakeChan implements ChannelLike {
  readyState = 'open'
  bufferedAmount = 0
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  peer: FakeChan | null = null
  send(data: string | ArrayBuffer): void {
    const p = this.peer
    if (!p || p.readyState !== 'open') throw new Error('fake: no peer')
    queueMicrotask(() => p.onmessage?.({ data }))
  }
  close(): void {
    this.readyState = 'closed'
    this.onclose?.()
    if (this.peer) {
      this.peer.readyState = 'closed'
      this.peer.onclose?.()
    }
  }
  static pair(): [FakeChan, FakeChan] {
    const a = new FakeChan()
    const b = new FakeChan()
    a.peer = b
    b.peer = a
    return [a, b]
  }
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))
let idc = 0
const newId = () => `id${++idc}`

test('Peer sends and receives a control message', async () => {
  const [ca, cb] = FakeChan.pair()
  const a = new Peer(ca, { id: 'a', newId })
  const b = new Peer(cb, { id: 'b', newId })
  const got: string[] = []
  b.on('DATA', (e) => got.push(String(e.body)))
  a.send('DATA', 'hello')
  await tick()
  assert.deepEqual(got, ['hello'])
  assert.equal(a.open, true)
  a.close()
  b.close()
})

test('Peer request/response correlates', async () => {
  const [ca, cb] = FakeChan.pair()
  const a = new Peer(ca, { id: 'a', newId })
  const b = new Peer(cb, { id: 'b', newId })
  b.on('PING', (e) => {
    // reply with the same id via the raw channel
    ;(cb as any).send(JSON.stringify({ v: 1, t: 'PONG', id: e.id, ts: Date.now(), from: 'b', to: 'a', body: 42 }))
  })
  const reply = await a.request('PING', undefined, 1000)
  assert.equal(reply.t, 'PONG')
  assert.equal(reply.body, 42)
  a.close()
  b.close()
})

test('Peer verified file transfer arrives intact', async () => {
  const [ca, cb] = FakeChan.pair()
  const a = new Peer(ca, { id: 'a', chunkSize: 64, windowSize: 4, newId })
  const b = new Peer(cb, { id: 'b', chunkSize: 64, windowSize: 4, newId })
  const payload = new Uint8Array(500)
  for (let i = 0; i < payload.length; i++) payload[i] = i % 256
  let receipt: { bytes: number; digest: string; name?: string } | null = null
  b.onfile = (r) => (receipt = r)
  const sent = await a.sendFile(payload, 'shard1')
  await tick(50)
  assert.ok(receipt, 'file should arrive')
  assert.equal(receipt!.bytes, 500)
  assert.equal(receipt!.name, 'shard1')
  assert.equal(sent.digest, receipt!.digest)
  a.close()
  b.close()
})

test('Peer rejects a tampered file (digest mismatch)', async () => {
  const [ca, cb] = FakeChan.pair()
  const a = new Peer(ca, { id: 'a', chunkSize: 64, newId })
  const b = new Peer(cb, { id: 'b', chunkSize: 64, newId })
  const payload = new Uint8Array(200).fill(7)
  let completed = false
  let failed = ''
  b.onfile = () => (completed = true)
  b.onverifyfail = (_id, reason) => (failed = reason)
  // corrupt the first binary frame in flight
  const orig = cb.onmessage!
  let done = false
  ;(cb as any).onmessage = (ev: { data: unknown }) => {
    if (!done && ev.data instanceof ArrayBuffer) {
      done = true
      const bytes = new Uint8Array(ev.data.slice(0))
      bytes[0] ^= 0xff
      orig({ data: bytes.buffer })
      return
    }
    orig(ev)
  }
  await a.sendFile(payload, 'bad')
  await tick(60)
  assert.equal(completed, false)
  assert.match(failed, /digest|length/)
  a.close()
  b.close()
})

test('Peer close fires onclose', async () => {
  const [ca, cb] = FakeChan.pair()
  const a = new Peer(ca, { id: 'a', newId })
  const b = new Peer(cb, { id: 'b', newId })
  let closed = false
  b.onclose = () => (closed = true)
  a.close()
  await tick()
  assert.equal(closed, true)
  assert.equal(b.open, false)
  b.close()
})

test('PeerHub attach/ids/detach', () => {
  const hub = new PeerHub({ newId })
  const [ca] = FakeChan.pair()
  const p = hub.attach(ca, 'p1')
  assert.equal(hub.size, 1)
  assert.deepEqual(hub.ids(), ['p1'])
  assert.equal(hub.get('p1'), p)
  hub.detach('p1')
  assert.equal(hub.size, 0)
})

test('PeerHub broadcast reaches all open peers', async () => {
  const hub = new PeerHub({ newId })
  const [ca, cb] = FakeChan.pair()
  const [cc, cd] = FakeChan.pair()
  hub.attach(ca, 'p1')
  hub.attach(cc, 'p2')
  const r1 = new Peer(cb, { id: 'r1', newId })
  const r2 = new Peer(cd, { id: 'r2', newId })
  const got: string[] = []
  r1.on('DATA', (e) => got.push('p1:' + e.body))
  r2.on('DATA', (e) => got.push('p2:' + e.body))
  hub.broadcast('DATA', 'hi')
  await tick()
  assert.deepEqual(got.sort(), ['p1:hi', 'p2:hi'])
  hub.closeAll()
  r1.close()
  r2.close()
})

test('PeerHub fanFile sends to every peer in parallel', async () => {
  const hub = new PeerHub({ newId, chunkSize: 64, windowSize: 4 })
  const [ca, cb] = FakeChan.pair()
  const [cc, cd] = FakeChan.pair()
  hub.attach(ca, 'p1')
  hub.attach(cc, 'p2')
  // the far ends must be Peers too, so they reassemble + verify
  const r1 = new Peer(cb, { id: 'r1', chunkSize: 64, windowSize: 4, newId })
  const r2 = new Peer(cd, { id: 'r2', chunkSize: 64, windowSize: 4, newId })
  const files: string[] = []
  r1.onfile = (r) => files.push('p1:' + r.bytes)
  r2.onfile = (r) => files.push('p2:' + r.bytes)
  const payload = new Uint8Array(300).fill(3)
  const results = await hub.fanFile(payload, 'fan')
  await tick(80)
  assert.equal(results.length, 2)
  assert.ok(results.every((r) => r.ok))
  assert.deepEqual(files.sort(), ['p1:300', 'p2:300'])
  hub.closeAll()
  r1.close()
  r2.close()
})

test('PeerHub attach replaces an existing peer with the same id', () => {
  const hub = new PeerHub({ newId })
  const [ca] = FakeChan.pair()
  const [cb] = FakeChan.pair()
  const p1 = hub.attach(ca, 'x')
  const p2 = hub.attach(cb, 'x')
  assert.notEqual(p1, p2)
  assert.equal(hub.size, 1)
  assert.equal(p1.open, false)
  hub.closeAll()
})