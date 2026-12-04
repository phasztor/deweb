import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  makeMdnsPlugin,
  makeStunPlugin,
  registerLanPlugins,
  mdnsConnection,
  mdnsEndpoint,
  stunCandidates,
  bestSrflx,
  describeMdns,
  describeStun,
  emptyMdnsTransport,
  emptyStunTransport,
  lanConnectSequence,
  describeSteps,
  PluginHost,
  sameLan24,
  lanConnectFast,
} from '../src/plugins.js'
import { FakeMdnsTransport, SERVICE_TYPE } from '../src/mdns.js'
import { FakeStunTransport, encodeMessage, encodeAddress, BINDING_SUCCESS, ATTR_XOR_MAPPED } from '../src/stun.js'
import { clearRegistry, candidates, resetSeed } from '../src/transports.js'
import type { Candidate } from '../src/ice.js'

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

function peerRecords(addr = '192.168.0.5', port = 9090) {
  return [
    { type: 'SRV' as const, name: 'a._chaps._udp.local.', ttl: 120, port, host: 'phone.local.' },
    { type: 'A' as const, name: 'phone.local.', ttl: 120, address: addr },
  ]
}

// ── makeMdnsPlugin ────────────────────────────────────────────────────────────────────

test('makeMdnsPlugin returns a peer when one is discovered', async () => {
  const mdns = new FakeMdnsTransport()
  const plugin = makeMdnsPlugin({ transport: mdns, waitMs: 500, pollMs: 50 })
  const p = plugin({ app: 'a', room: 'r' }, 500)
  setTimeout(() => mdns.emit(peerRecords()), 20)
  const conn = await p
  assert.ok(conn)
  assert.equal(conn!.rung, 1)
  assert.equal(mdnsEndpoint(conn!), '192.168.0.5:9090')
})

test('makeMdnsPlugin returns null when no peer appears', async () => {
  const plugin = makeMdnsPlugin({ transport: emptyMdnsTransport(), waitMs: 100, pollMs: 20 })
  const conn = await plugin({ app: 'a', room: 'r' }, 100)
  assert.equal(conn, null)
})

// ── makeStunPlugin ────────────────────────────────────────────────────────────────────

test('makeStunPlugin returns srflx candidates on success', async () => {
  const stun = new FakeStunTransport()
  const plugin = makeStunPlugin({ transport: stun, servers: [{ host: 's', port: 1 }], timeoutMs: 300 })
  const p = plugin({ app: 'a', room: 'r' }, 300)
  // answer the request
  const iv = setInterval(() => {
    while (stun.sent.length) {
      const s = stun.sent.shift()!
      const tid = [...s.data.subarray(8, 20)].map((b) => b.toString(16).padStart(2, '0')).join('')
      stun.emit(s.host, encodeMessage(BINDING_SUCCESS, tid, [
        { type: ATTR_XOR_MAPPED, value: encodeAddress({ family: 'IPv4', address: '203.0.113.9', port: 5000 }, true) },
      ]))
    }
  }, 5)
  const conn = await p
  clearInterval(iv)
  assert.ok(conn)
  assert.equal(conn!.rung, 4)
  assert.ok(stunCandidates(conn!).length >= 1)
})

test('makeStunPlugin returns null when no srflx', async () => {
  const plugin = makeStunPlugin({ transport: emptyStunTransport(), servers: [{ host: 's', port: 1 }], timeoutMs: 50 })
  const conn = await plugin({ app: 'a', room: 'r' }, 50)
  assert.equal(conn, null)
})

// ── registerLanPlugins ──────────────────────────────────────────────────────────────────

test('registerLanPlugins registers mdns + stun', () => {
  clearRegistry()
  resetSeed()
  registerLanPlugins({
    mdns: { transport: emptyMdnsTransport() },
    stun: { transport: emptyStunTransport(), servers: [] },
  })
  const cs = candidates()
  assert.ok(cs.some((c) => c.name === 'mdns'))
  assert.ok(cs.some((c) => c.name === 'stun'))
  clearRegistry()
  resetSeed()
})

// ── helpers ──────────────────────────────────────────────────────────────────────────────

test('mdnsConnection + describeMdns', () => {
  const c = mdnsConnection({ instance: 'a', host: 'h', port: 1, address: '1.2.3.4', txt: {}, expiresAt: 0 })
  assert.equal(mdnsEndpoint(c), '1.2.3.4:1')
  assert.ok(describeMdns(c).includes('1.2.3.4'))
})

test('bestSrflx picks highest priority', () => {
  const cs: Candidate[] = [
    { foundation: 'a', protocol: 'udp', type: 'srflx', priority: 10, address: '1.1.1.1', port: 1 },
    { foundation: 'b', protocol: 'udp', type: 'srflx', priority: 99, address: '2.2.2.2', port: 2 },
  ]
  const conn = { rung: 4 as const, transport: 'stun', handle: cs }
  assert.equal(bestSrflx(conn)!.address, '2.2.2.2')
})

test('describeStun counts candidates', () => {
  const conn = { rung: 4 as const, transport: 'stun', handle: [] }
  assert.ok(describeStun(conn).includes('x0'))
})

test('empty transports construct', () => {
  assert.ok(emptyMdnsTransport())
  assert.ok(emptyStunTransport())
})

// ── sameLan24 ───────────────────────────────────────────────────────────────────────────

test('sameLan24 detects same /24', () => {
  assert.equal(sameLan24('192.168.0.2', '192.168.0.5'), true)
  assert.equal(sameLan24('192.168.0.2', '192.168.1.5'), false)
  assert.equal(sameLan24('bad', '1.2.3.4'), false)
})

// ── lanConnectSequence ──────────────────────────────────────────────────────────────────

test('lanConnectSequence connects via mDNS + STUN', async () => {
  const mdns = new FakeMdnsTransport()
  const stun = new FakeStunTransport()
  const p = lanConnectSequence({
    mdns, stun, stunServers: [{ host: 's', port: 1 }],
    mdnsWaitMs: 500, stunTimeoutMs: 300,
    connect: () => Promise.resolve(true),
  })
  setTimeout(() => mdns.emit(peerRecords()), 20)
  const iv = setInterval(() => {
    while (stun.sent.length) {
      const s = stun.sent.shift()!
      const tid = [...s.data.subarray(8, 20)].map((b) => b.toString(16).padStart(2, '0')).join('')
      stun.emit(s.host, encodeMessage(BINDING_SUCCESS, tid, [
        { type: ATTR_XOR_MAPPED, value: encodeAddress({ family: 'IPv4', address: '203.0.113.9', port: 5000 }, true) },
      ]))
    }
  }, 5)
  const res = await p
  clearInterval(iv)
  assert.equal(res.connected, true)
  assert.ok(res.log.some((s) => s.step === 'mdns' && s.ok))
})

test('lanConnectSequence fails at mdns when no peer', async () => {
  const res = await lanConnectSequence({
    mdns: emptyMdnsTransport(), stun: emptyStunTransport(), stunServers: [],
    mdnsWaitMs: 80, connect: () => Promise.resolve(false),
  })
  assert.equal(res.connected, false)
  assert.ok(res.log.some((s) => s.step === 'mdns' && !s.ok))
})

test('lanConnectSequence fails at connect when all pairs fail', async () => {
  const mdns = new FakeMdnsTransport()
  const p = lanConnectSequence({
    mdns, stun: emptyStunTransport(), stunServers: [], mdnsWaitMs: 300,
    connect: () => Promise.resolve(false),
  })
  setTimeout(() => mdns.emit(peerRecords()), 20)
  const res = await p
  assert.equal(res.connected, false)
  assert.ok(res.log.some((s) => s.step === 'connect' && !s.ok))
})

// ── describeSteps ─────────────────────────────────────────────────────────────────────────

test('describeSteps renders icons', () => {
  const s = describeSteps([{ step: 'mdns', ok: true, detail: 'x' }, { step: 'stun', ok: false, detail: 'y' }])
  assert.ok(s.includes('✓ mdns'))
  assert.ok(s.includes('✗ stun'))
})

// ── PluginHost ──────────────────────────────────────────────────────────────────────────

test('PluginHost connect + last + dispose', async () => {
  const mdns = new FakeMdnsTransport()
  const host = new PluginHost({ mdns, stun: emptyStunTransport(), stunServers: [], mdnsWaitMs: 200, connect: () => Promise.resolve(true) })
  const p = host.connect()
  setTimeout(() => mdns.emit(peerRecords()), 20)
  const res = await p
  assert.equal(res.connected, true)
  assert.deepEqual(host.last(), res)
  host.dispose()
  assert.equal(host.last(), null)
})

// ── lanConnectFast ────────────────────────────────────────────────────────────────────────

test('lanConnectFast skips STUN on same /24', async () => {
  const mdns = new FakeMdnsTransport()
  const p = lanConnectFast({
    mdns, stun: emptyStunTransport(), stunServers: [], mdnsWaitMs: 300,
    selfAddress: '192.168.0.2', connect: () => Promise.resolve(true),
  })
  setTimeout(() => mdns.emit(peerRecords('192.168.0.5', 9090)), 20)
  const res = await p
  assert.equal(res.connected, true)
  assert.ok(res.log.some((s) => s.step === 'stun' && s.detail.includes('skipped')))
})

test('lanConnectFast falls back to full sequence on different subnet', async () => {
  const mdns = new FakeMdnsTransport()
  const stun = new FakeStunTransport()
  const p = lanConnectFast({
    mdns, stun, stunServers: [{ host: 's', port: 1 }], mdnsWaitMs: 400, stunTimeoutMs: 200,
    selfAddress: '10.0.0.2', connect: () => Promise.resolve(true),
  })
  setTimeout(() => mdns.emit(peerRecords('192.168.0.5', 9090)), 20)
  const ivPeer = setInterval(() => mdns.emit(peerRecords('192.168.0.5', 9090)), 40)
  const iv = setInterval(() => {
    while (stun.sent.length) {
      const s = stun.sent.shift()!
      const tid = [...s.data.subarray(8, 20)].map((b) => b.toString(16).padStart(2, '0')).join('')
      stun.emit(s.host, encodeMessage(BINDING_SUCCESS, tid, [
        { type: ATTR_XOR_MAPPED, value: encodeAddress({ family: 'IPv4', address: '203.0.113.9', port: 5000 }, true) },
      ]))
    }
  }, 5)
  const res = await p
  clearInterval(iv)
  clearInterval(ivPeer)
  // different subnet → full sequence; with a working STUN answer it connects
  assert.ok(res.log.some((s) => s.step === 'stun'))
})