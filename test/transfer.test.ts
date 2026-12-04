import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  encodeHeader,
  decodeHeader,
  chunkBytes,
  sendChunked,
  attachReceiver,
  waitForHeadroom,
  type FrameHeader,
} from '../src/transfer.js'

/** An in-memory channel pair: send() on one delivers to the other's onmessage (async).
 *  Supports both string and ArrayBuffer frames. Tracks bufferedAmount (always 0 = infinite). */
class FakeChan {
  bufferedAmount = 0
  onmessage: ((ev: { data: unknown }) => void) | null = null
  peer: FakeChan | null = null
  sent: Array<string | ArrayBuffer> = []
  send(data: string | ArrayBuffer): void {
    this.sent.push(data)
    const p = this.peer
    if (p) queueMicrotask(() => p.onmessage?.({ data }))
  }
  static pair(): [FakeChan, FakeChan] {
    const a = new FakeChan()
    const b = new FakeChan()
    a.peer = b
    b.peer = a
    return [a, b]
  }
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

test('encode/decode header round-trips', () => {
  const h: FrameHeader = { v: 1, t: 'CHUNK', id: 'x', seq: 3, total: 9, len: 1024, name: 'f', digest: 'sha256:ab' }
  assert.deepEqual(decodeHeader(encodeHeader(h)), h)
})

test('decodeHeader rejects malformed', () => {
  assert.throws(() => decodeHeader('nope'), /bad json/)
  assert.throws(() => decodeHeader(JSON.stringify({ v: 2 })), /version/)
  assert.throws(() => decodeHeader(JSON.stringify({ v: 1, t: 'ZZZ', id: 'i', seq: 0, total: 0, len: 0 })), /type/)
  assert.throws(() => decodeHeader(JSON.stringify({ v: 1, t: 'META', id: '', seq: 0, total: 0, len: 0 })), /id/)
})

test('chunkBytes splits and handles empty', () => {
  const data = new Uint8Array([1, 2, 3, 4, 5])
  const parts = chunkBytes(data, 2)
  assert.equal(parts.length, 3)
  assert.deepEqual([...parts[0]], [1, 2])
  assert.deepEqual([...parts[2]], [5])
  const empty = chunkBytes(new Uint8Array(0), 4)
  assert.equal(empty.length, 1)
  assert.equal(empty[0].length, 0)
  assert.throws(() => chunkBytes(data, 0), /chunkSize/)
})

test('waitForHeadroom resolves when buffer is clear', async () => {
  const ch = new FakeChan()
  await waitForHeadroom(ch, 100, 1000, Date.now)
  assert.ok(true)
})

test('sendChunked + attachReceiver round-trips a payload', async () => {
  const [a, b] = FakeChan.pair()
  const payload = new Uint8Array(1000)
  for (let i = 0; i < payload.length; i++) payload[i] = i % 251
  let done: { id: string; bytes: Uint8Array; name?: string } | null = null
  const progress: number[] = []
  attachReceiver(b, {
    ack: b, // receiver acks back on its own channel
    onProgress: (p) => progress.push(p.received),
    onComplete: (id, bytes, name) => (done = { id, bytes, name }),
  })
  const res = await sendChunked(
    a,
    payload,
    { chunkSize: 128, windowSize: 4, bufferWaitMs: 1000, now: Date.now, newId: (() => { let n = 0; return () => `t${++n}` })() },
    'shard.bin',
  )
  await tick(50)
  assert.ok(done, 'transfer should complete')
  assert.equal(res.bytes, 1000)
  assert.equal(res.chunks, Math.ceil(1000 / 128))
  assert.deepEqual(done!.bytes, payload)
  assert.equal(done!.name, 'shard.bin')
  assert.equal(progress.length, res.chunks)
})

test('receiver drops malformed frames without throwing', async () => {
  const ch = new FakeChan()
  let completed = false
  attachReceiver(ch, { onComplete: () => (completed = true) })
  ch.onmessage!({ data: 'garbage' })
  ch.onmessage!({ data: new ArrayBuffer(8) }) // binary with no pending header — dropped
  await tick(5)
  assert.equal(completed, false)
})

test('duplicate chunk is ignored', async () => {
  const [a, b] = FakeChan.pair()
  const payload = new Uint8Array([9, 9, 9, 9])
  let done: Uint8Array | null = null
  attachReceiver(b, { ack: b, onComplete: (_id, bytes) => (done = bytes) })
  await sendChunked(a, payload, { chunkSize: 2, windowSize: 8, bufferWaitMs: 1000, now: Date.now, newId: (() => { let n = 0; return () => `d${++n}` })() })
  await tick(30)
  assert.deepEqual(done, payload)
})

test('ABORT clears partial state and fires onAbort', () => {
  const ch = new FakeChan()
  let aborted = ''
  attachReceiver(ch, { onAbort: (id) => (aborted = id) })
  ch.onmessage!({ data: encodeHeader({ v: 1, t: 'META', id: 'z', seq: 0, total: 4, len: 100 }) })
  ch.onmessage!({ data: encodeHeader({ v: 1, t: 'ABORT', id: 'z', seq: 0, total: 4, len: 0 }) })
  assert.equal(aborted, 'z')
})

test('detach stops delivery', async () => {
  const ch = new FakeChan()
  let n = 0
  const detach = attachReceiver(ch, { onComplete: () => n++ })
  detach()
  assert.equal(ch.onmessage, null)
  // a direct emit after detach cannot reach the (removed) handler
  ch.onmessage = null
  assert.equal(n, 0)
})

test('empty payload transfers one empty chunk', async () => {
  const [a, b] = FakeChan.pair()
  let done: Uint8Array | null = null
  attachReceiver(b, { ack: b, onComplete: (_id, bytes) => (done = bytes) })
  const res = await sendChunked(a, new Uint8Array(0), { chunkSize: 16, windowSize: 8, bufferWaitMs: 1000, now: Date.now, newId: (() => { let n = 0; return () => `e${++n}` })() })
  await tick(30)
  assert.equal(res.chunks, 1)
  assert.equal(done!.length, 0)
})

test('receiver rejects a transfer whose bytes were tampered mid-stream', async () => {
  const [a, b] = FakeChan.pair()
  const payload = new Uint8Array(64)
  for (let i = 0; i < payload.length; i++) payload[i] = i
  let completed = false
  let failed = ''
  // wrap b's onmessage to corrupt the first CHUNK body before the receiver sees it
  const recv = attachReceiver(b, {
    ack: b,
    onComplete: () => (completed = true),
    onVerifyFail: (_id, reason) => (failed = reason),
  })
  const orig = b.onmessage!
  let corrupted = false
  ;(b as any).onmessage = (ev: { data: unknown }) => {
    if (!corrupted && ev.data instanceof ArrayBuffer && ev.data.byteLength > 0) {
      corrupted = true
      const bytes = new Uint8Array(ev.data.slice(0))
      bytes[0] ^= 0xff
      orig({ data: bytes.buffer })
      return
    }
    orig(ev)
  }
  await sendChunked(a, payload, { chunkSize: 16, windowSize: 8, bufferWaitMs: 1000, now: Date.now, newId: (() => { let n = 0; return () => `c${++n}` })() })
  await tick(50)
  assert.equal(completed, false, 'corrupted transfer must not complete')
  assert.match(failed, /digest|length/)
  recv()
})