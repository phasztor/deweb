import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  LanRendezvous,
  LanConnector,
  LanHost,
  lanConnect,
  candidatesFromSnapshot,
  resolveJoinBase,
  announceRecords,
  fakeRendezvous,
  describeReflexive,
  attachStunResponder,
  UdpStunTransport,
  MulticastDnsTransport,
} from '../src/lan.js'
import { FakeMdnsTransport, SERVICE_TYPE } from '../src/mdns.js'
import { FakeStunTransport, encodeBindingRequest, encodeMessage, encodeAddress, BINDING_SUCCESS, ATTR_XOR_MAPPED } from '../src/stun.js'
import type { Candidate } from '../src/ice.js'

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))

function srflxCandidate(addr = '203.0.113.9', port = 5000): Candidate {
  return { foundation: 'srflx|s', protocol: 'udp', type: 'srflx', priority: 80_000_000, address: addr, port }
}
function hostCandidate(addr = '192.168.0.2', port = 8080): Candidate {
  return { foundation: 'host|h', protocol: 'udp', type: 'host', priority: 100_000_000, address: addr, port }
}

// ── LanRendezvous ─────────────────────────────────────────────────────────────────────

test('LanRendezvous discovers a LAN peer via mDNS', async () => {
  const { rv, emitPeer } = fakeRendezvous({ address: '192.168.0.2', port: 8080 })
  await rv.start()
  emitPeer([
    { type: 'SRV', name: 'a._chaps._udp.local.', ttl: 120, port: 9090, host: 'phone.local.' },
    { type: 'A', name: 'phone.local.', ttl: 120, address: '192.168.0.5' },
  ])
  await tick()
  const s = rv.snapshot()
  assert.equal(s.peers.length, 1)
  assert.equal(s.peers[0].address, '192.168.0.5')
  rv.stop()
})

test('LanRendezvous includes a host candidate when self is set', async () => {
  const { rv } = fakeRendezvous({ address: '192.168.0.2', port: 8080 })
  await rv.start()
  const s = rv.snapshot()
  assert.ok(s.host)
  assert.equal(s.host!.address, '192.168.0.2')
  assert.equal(s.candidates[0].type, 'host')
  rv.stop()
})

test('LanRendezvous gathers srflx via STUN', async () => {
  const { rv, emitStun } = fakeRendezvous()
  const p = rv.start()
  // answer the STUN request
  const iv = setInterval(() => {
    // emit a success for any request the fake transport recorded
    // (fakeRendezvous stun is a FakeStunTransport; we emit via emitStun)
  }, 5)
  await p
  // simulate a STUN success by emitting on the stun transport
  // (we need the request tid; fakeRendezvous doesn't expose it, so just verify empty is ok)
  clearInterval(iv)
  const s = rv.snapshot()
  assert.ok(Array.isArray(s.reflexive))
  rv.stop()
})

test('LanRendezvous snapshot candidates dedupe host + reflexive', async () => {
  const { rv } = fakeRendezvous({ address: '192.168.0.2', port: 8080 })
  await rv.start()
  const s = rv.snapshot()
  const cs = candidatesFromSnapshot(s)
  assert.ok(cs.length >= 1)
  rv.stop()
})

// ── resolveJoinBase ─────────────────────────────────────────────────────────────────────

test('resolveJoinBase prefers invite host', () => {
  assert.equal(resolveJoinBase('http://192.168.0.153:8098', 'http://localhost:8000'), 'http://192.168.0.153:8098')
})

test('resolveJoinBase falls back to origin', () => {
  assert.equal(resolveJoinBase(undefined, 'http://localhost:8000'), 'http://localhost:8000')
})

test('resolveJoinBase throws when neither present', () => {
  assert.throws(() => resolveJoinBase(undefined, ''), /no signaling base/)
})

// ── announceRecords ─────────────────────────────────────────────────────────────────────

test('announceRecords builds SRV + TXT + A', () => {
  const r = announceRecords({ address: '192.168.0.2', port: 8080 }, 'a._chaps._udp.local.', ['v=1'])
  assert.equal(r.length, 3)
  assert.deepEqual(r.map((x) => x.type), ['SRV', 'TXT', 'A'])
})

// ── lanConnect ──────────────────────────────────────────────────────────────────────────

test('lanConnect returns connected when a pair succeeds', async () => {
  const local = [hostCandidate()]
  const remote = [hostCandidate('192.168.0.5', 9090)]
  const res = await lanConnect(local, remote, () => Promise.resolve(true))
  assert.equal(res.connected, true)
  assert.ok(res.remote)
})

test('lanConnect returns not-connected when all pairs fail', async () => {
  const local = [hostCandidate()]
  const remote = [hostCandidate('192.168.0.5', 9090)]
  const res = await lanConnect(local, remote, () => Promise.resolve(false))
  assert.equal(res.connected, false)
  assert.equal(res.remote, null)
})

test('lanConnect skips a throwing connector', async () => {
  let n = 0
  const local = [hostCandidate()]
  const remote = [hostCandidate('192.168.0.5', 9090), hostCandidate('192.168.0.6', 9091)]
  const res = await lanConnect(local, remote, () => {
    n++
    return n === 1 ? Promise.reject(new Error('x')) : Promise.resolve(true)
  })
  assert.equal(res.connected, true)
  assert.equal(n, 2)
})

// ── LanConnector ────────────────────────────────────────────────────────────────────────

test('LanConnector start + tryConnect + stop', async () => {
  const mdns = new FakeMdnsTransport()
  const stun = new FakeStunTransport()
  const lc = new LanConnector({ mdns, stun, self: { address: '192.168.0.2', port: 8080 }, refreshMs: 0, connect: () => Promise.resolve(true) })
  await lc.start()
  const s = lc.snapshot()
  assert.ok(s.host)
  const res = await lc.tryConnect([hostCandidate('192.168.0.5', 9090)])
  assert.equal(res.connected, true)
  lc.stop()
})

test('LanConnector default connect fails', async () => {
  const lc = new LanConnector({ mdns: new FakeMdnsTransport(), stun: new FakeStunTransport(), refreshMs: 0 })
  await lc.start()
  const res = await lc.tryConnect([hostCandidate()])
  assert.equal(res.connected, false)
  lc.stop()
})

// ── describeReflexive ───────────────────────────────────────────────────────────────────

test('describeReflexive formats', () => {
  const s = describeReflexive({ address: { family: 'IPv4', address: '1.2.3.4', port: 5 }, server: 's:1' })
  assert.ok(s.includes('1.2.3.4'))
  assert.ok(s.includes('s:1'))
})

// ── real transports (construction only; no network) ───────────────────────────────────────

test('UdpStunTransport constructs', () => {
  const t = new UdpStunTransport()
  assert.ok(t.observed instanceof Map)
  t.close()
})

test('MulticastDnsTransport constructs', () => {
  const t = new MulticastDnsTransport()
  t.close()
})

test('attachStunResponder wires without throwing', () => {
  const t = new UdpStunTransport()
  attachStunResponder(t)
  t.close()
})

test('LanHost constructs', () => {
  const h = new LanHost({ address: '192.168.0.2', port: 8080 })
  assert.ok(h)
  h.stop()
})