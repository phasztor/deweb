import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Link, FakeChannel, encode, decode, MSG_TYPES, type Envelope } from '../src/protocol.js'

test('encode/decode round-trips an envelope', () => {
  const env: Envelope = { v: 1, t: 'DATA', id: 'abc', ts: 123, from: 'a', to: 'b', body: { x: 1 } }
  const back = decode(encode(env))
  assert.deepEqual(back, env)
})

test('decode rejects malformed frames', () => {
  assert.throws(() => decode('not json'), /bad json/)
  assert.throws(() => decode(JSON.stringify({ v: 2, t: 'PING', id: 'i', ts: 1, from: 'a' })), /version/)
  assert.throws(() => decode(JSON.stringify({ v: 1, t: 'NOPE', id: 'i', ts: 1, from: 'a' })), /type/)
  assert.throws(() => decode(JSON.stringify({ v: 1, t: 'PING', ts: 1, from: 'a' })), /id/)
  assert.throws(() => decode(JSON.stringify({ v: 1, t: 'PING', id: 'i', ts: 1 })), /from/)
})

test('all message types are known', () => {
  assert.deepEqual([...MSG_TYPES], ['HELLO', 'PING', 'PONG', 'DATA', 'ACK', 'BYE'])
})

test('send delivers to the peer link and fires type handlers', async () => {
  const [ca, cb] = FakeChannel.pair()
  const a = new Link(ca, { id: 'a' })
  const b = new Link(cb, { id: 'b' })
  const got: Envelope[] = []
  b.on('DATA', (e) => got.push(e))
  a.send('DATA', { hello: 'world' }, 'b')
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(got.length, 1)
  assert.equal(got[0].from, 'a')
  assert.equal(got[0].to, 'b')
  assert.deepEqual(got[0].body, { hello: 'world' })
})

test('request/response correlates by id across two links', async () => {
  const [ca, cb] = FakeChannel.pair()
  const a = new Link(ca, { id: 'a' })
  const b = new Link(cb, { id: 'b' })
  // b answers PING with PONG echoing the same id
  b.on('PING', (e) => b.send('PONG', { pong: true }, e.from))
  // patch: reply must carry the request id — send() generates a new id, so answer manually
  b.on('PING', (e) => {
    cb.send(encode({ v: 1, t: 'PONG', id: e.id, ts: Date.now(), from: 'b', to: 'a', body: { pong: true } }))
  })
  const reply = await a.request('PING', { ping: 1 }, 1000)
  assert.equal(reply.t, 'PONG')
  assert.deepEqual(reply.body, { pong: true })
})

test('request times out when no reply arrives', async () => {
  const [ca] = FakeChannel.pair()
  const a = new Link(ca, { id: 'a' })
  await assert.rejects(() => a.request('PING', undefined, 30), /timed out/)
})

test('malformed inbound frames are dropped, not thrown', async () => {
  const [ca, cb] = FakeChannel.pair()
  const a = new Link(ca, { id: 'a' })
  const got: Envelope[] = []
  a.on('DATA', (e) => got.push(e))
  // peer sends garbage then a valid frame
  cb.send('garbage not json')
  cb.send(encode({ v: 1, t: 'DATA', id: 'x', ts: 1, from: 'b', body: 1 }))
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(got.length, 1)
  assert.deepEqual(got[0].body, 1)
})

test('close rejects pending requests and notifies onclose', async () => {
  const [ca, cb] = FakeChannel.pair()
  const a = new Link(ca, { id: 'a' })
  let closed = false
  a.onclose = () => (closed = true)
  const p = a.request('PING', undefined, 1000)
  a.close()
  await assert.rejects(() => p, /closed/)
  assert.equal(closed, true)
  assert.equal(a.open, false)
})

test('send after close throws', () => {
  const [ca] = FakeChannel.pair()
  const a = new Link(ca, { id: 'a' })
  a.close()
  assert.throws(() => a.send('DATA', 1), /closed/)
})

test('unsubscribe stops delivery', async () => {
  const [ca, cb] = FakeChannel.pair()
  const a = new Link(ca, { id: 'a' })
  const b = new Link(cb, { id: 'b' })
  let n = 0
  const off = b.on('DATA', () => n++)
  a.send('DATA', 1)
  await new Promise((r) => setTimeout(r, 5))
  off()
  a.send('DATA', 2)
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(n, 1)
})

test('peer close propagates to the other link', async () => {
  const [ca, cb] = FakeChannel.pair()
  const a = new Link(ca, { id: 'a' })
  const b = new Link(cb, { id: 'b' })
  let aClosed = false
  a.onclose = () => (aClosed = true)
  b.close()
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(aClosed, true)
})

test('custom id generator is used for outgoing messages', () => {
  const [ca] = FakeChannel.pair()
  let n = 0
  const a = new Link(ca, { id: 'a', newId: () => `id${++n}` })
  assert.equal(a.send('DATA', 1), 'id1')
  assert.equal(a.send('DATA', 2), 'id2')
})