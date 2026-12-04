import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SignalingStore, parseSignalBody, SIGNAL_CORS } from '../src/signaling.js'
import { normalizeBase, resolveSignalBase, signalUrl, firstPrivateIPv4, hostSignalBase } from '../src/hosturl.js'
import { createInvite, parseInvite, verifyInvite } from '../src/invite.js'

// ── SignalingStore ────────────────────────────────────────────────────────────────────

test('post then poll delivers the message and advances the cursor', () => {
  const s = new SignalingStore()
  s.post('j1', 'host', { type: 'offer', sdp: 'x' })
  const r1 = s.poll('host', 0)
  assert.equal(r1.msgs.length, 1)
  assert.equal(r1.msgs[0].from, 'j1')
  assert.deepEqual(r1.msgs[0].data, { type: 'offer', sdp: 'x' })
  assert.equal(r1.since, 1)
  // polling again with the returned cursor yields nothing new
  const r2 = s.poll('host', r1.since)
  assert.equal(r2.msgs.length, 0)
  assert.equal(r2.since, 1)
})

test('multiple messages queue in order and drain by cursor', () => {
  const s = new SignalingStore()
  s.post('a', 'host', 1)
  s.post('b', 'host', 2)
  s.post('c', 'host', 3)
  const r1 = s.poll('host', 0)
  assert.deepEqual(r1.msgs.map((m) => m.data), [1, 2, 3])
  const r2 = s.poll('host', 2) // already consumed 2
  assert.deepEqual(r2.msgs.map((m) => m.data), [3])
})

test('per-recipient cap drops oldest but keeps the cursor monotonic', () => {
  const s = new SignalingStore({ maxPerRecipient: 3 })
  for (let i = 0; i < 10; i++) s.post('x', 'host', i)
  const r = s.poll('host', 0)
  // only the last 3 survive (7,8,9); cursor reflects all 10 enqueued
  assert.deepEqual(r.msgs.map((m) => m.data), [7, 8, 9])
  assert.equal(r.since, 10)
})

test('idle recipients are evicted after the TTL', () => {
  let t = 1000
  const s = new SignalingStore({ ttlMs: 100, now: () => t })
  s.post('a', 'host', 'hi')
  assert.equal(s.size, 1)
  t = 2000 // advance past TTL
  s.poll('other', 0) // triggers eviction of the idle 'host'
  assert.equal(s.size, 0)
})

test('poll on an unknown recipient is empty and non-throwing', () => {
  const s = new SignalingStore()
  const r = s.poll('nobody', 0)
  assert.deepEqual(r, { since: 0, msgs: [] })
})

test('post with no recipient throws', () => {
  const s = new SignalingStore()
  assert.throws(() => s.post('a', '', 1), /recipient/)
})

// ── parseSignalBody ───────────────────────────────────────────────────────────────────

test('parseSignalBody accepts a well-formed body', () => {
  const m = parseSignalBody(JSON.stringify({ from: 'j', to: 'host', data: { a: 1 } }))
  assert.equal(m.from, 'j')
  assert.equal(m.to, 'host')
  assert.deepEqual(m.data, { a: 1 })
})

test('parseSignalBody rejects missing sender/recipient and bad json', () => {
  assert.throws(() => parseSignalBody('not json'), /bad json/)
  assert.throws(() => parseSignalBody(JSON.stringify({ to: 'host' })), /sender/)
  assert.throws(() => parseSignalBody(JSON.stringify({ from: 'j' })), /recipient/)
})

test('SIGNAL_CORS allows cross-origin GET/POST from the phone', () => {
  assert.equal(SIGNAL_CORS['access-control-allow-origin'], '*')
  assert.match(SIGNAL_CORS['access-control-allow-methods'], /POST/)
})

// ── hosturl resolution ────────────────────────────────────────────────────────────────

test('normalizeBase trims and drops trailing slashes', () => {
  assert.equal(normalizeBase('  http://1.2.3.4:8098/  '), 'http://1.2.3.4:8098')
  assert.throws(() => normalizeBase('ftp://x'), /http/)
  assert.throws(() => normalizeBase(''), /empty/)
})

test('resolveSignalBase prefers override, then invite.host, then origin', () => {
  assert.equal(resolveSignalBase({ host: 'http://a:1' }, { override: 'http://b:2', origin: 'http://c:3' }), 'http://b:2')
  assert.equal(resolveSignalBase({ host: 'http://a:1' }, { origin: 'http://c:3' }), 'http://a:1')
  assert.equal(resolveSignalBase({}, { origin: 'http://c:3' }), 'http://c:3')
  assert.throws(() => resolveSignalBase({}), /no signaling base/)
})

test('signalUrl joins base and path without doubling slashes', () => {
  assert.equal(signalUrl('http://h:1/', '/signal'), 'http://h:1/signal')
  assert.equal(signalUrl('http://h:1', '/signal'), 'http://h:1/signal')
})

test('hostSignalBase builds a LAN url or null when no private IPv4', () => {
  const ip = firstPrivateIPv4()
  const base = hostSignalBase(8098)
  if (ip) {
    assert.equal(base, `http://${ip}:8098`)
  } else {
    assert.equal(base, null)
  }
})

// ── invite carries host ───────────────────────────────────────────────────────────────

test('invite round-trips the host field through sign/verify', () => {
  const { token } = createInvite({ app: 'a', room: 'r', host: 'http://192.168.0.153:8098' })
  const p = verifyInvite(token)
  assert.equal(p.host, 'http://192.168.0.153:8098')
  assert.equal(parseInvite(token).host, 'http://192.168.0.153:8098')
})

test('invite without host leaves it undefined', () => {
  const { token } = createInvite({ app: 'a', room: 'r' })
  assert.equal(verifyInvite(token).host, undefined)
})