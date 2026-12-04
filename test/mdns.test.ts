import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  encodeName,
  decodeName,
  parseServiceType,
  encodeServiceType,
  encodeRecord,
  decodeRecords,
  DiscoveryCache,
  ProbeStateMachine,
  MdnsDiscovery,
  FakeMdnsTransport,
  instanceFingerprint,
  buildHostRecords,
  dedupeRecords,
  SERVICE_TYPE,
  type ServiceRecord,
} from '../src/mdns.js'

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

// ── Name codec ────────────────────────────────────────────────────────────────────────

test('encodeName / decodeName round-trip', () => {
  const n = 'laptop-abc._chaps._udp.local.'
  const enc = encodeName(n)
  const [dec, off] = decodeName(enc, 0)
  assert.equal(dec, n)
  assert.equal(off, enc.length)
})

test('decodeName handles compression pointer', () => {
  // build a buffer with a name at 0 and a pointer to it later
  const name = encodeName('x.local.')
  const ptr = new Uint8Array([0xc0, 0x00]) // pointer to offset 0
  const buf = new Uint8Array(name.length + ptr.length)
  buf.set(name, 0)
  buf.set(ptr, name.length)
  const [dec] = decodeName(buf, name.length)
  assert.equal(dec, 'x.local.')
})

// ── Service type ────────────────────────────────────────────────────────────────────────

test('parseServiceType + encodeServiceType round-trip', () => {
  const st = encodeServiceType('chaps', 'udp')
  assert.equal(st.full, '_chaps._udp.local.')
  const p = parseServiceType(st.full)
  assert.equal(p.app, 'chaps')
  assert.equal(p.proto, 'udp')
})

test('parseServiceType rejects garbage', () => {
  assert.throws(() => parseServiceType('nope'), /bad service type/)
})

// ── Record codec ────────────────────────────────────────────────────────────────────────

test('PTR record round-trips', () => {
  const r: ServiceRecord = { type: 'PTR', name: SERVICE_TYPE, ttl: 120, target: 'a._chaps._udp.local.' }
  const enc = encodeRecord(r)
  const [recs] = decodeRecords(enc)
  assert.equal(recs[0].type, 'PTR')
  assert.equal(recs[0].target, 'a._chaps._udp.local.')
  assert.equal(recs[0].ttl, 120)
})

test('SRV record round-trips', () => {
  const r: ServiceRecord = { type: 'SRV', name: 'a._chaps._udp.local.', ttl: 120, priority: 1, weight: 2, port: 8080, host: 'laptop.local.' }
  const enc = encodeRecord(r)
  const [recs] = decodeRecords(enc)
  assert.equal(recs[0].port, 8080)
  assert.equal(recs[0].host, 'laptop.local.')
  assert.equal(recs[0].priority, 1)
})

test('TXT record round-trips', () => {
  const r: ServiceRecord = { type: 'TXT', name: 'a._chaps._udp.local.', ttl: 120, txt: ['v=1', 'app=chaps'] }
  const enc = encodeRecord(r)
  const [recs] = decodeRecords(enc)
  assert.deepEqual(recs[0].txt, ['v=1', 'app=chaps'])
})

test('A record round-trips', () => {
  const r: ServiceRecord = { type: 'A', name: 'laptop.local.', ttl: 120, address: '192.168.0.153' }
  const enc = encodeRecord(r)
  const [recs] = decodeRecords(enc)
  assert.equal(recs[0].address, '192.168.0.153')
})

test('multiple records decode in sequence', () => {
  const recs: ServiceRecord[] = [
    { type: 'PTR', name: SERVICE_TYPE, ttl: 120, target: 'a._chaps._udp.local.' },
    { type: 'A', name: 'laptop.local.', ttl: 120, address: '192.168.0.153' },
  ]
  const buf = new Uint8Array(recs.reduce((a, r) => a + encodeRecord(r).length, 0))
  let o = 0
  for (const r of recs) {
    const e = encodeRecord(r)
    buf.set(e, o)
    o += e.length
  }
  const [out] = decodeRecords(buf)
  assert.equal(out.length, 2)
  assert.equal(out[1].address, '192.168.0.153')
})

// ── DiscoveryCache ──────────────────────────────────────────────────────────────────────

test('cache completes an instance from SRV + A + PTR', () => {
  const c = new DiscoveryCache(() => 0)
  const done = c.apply([
    { type: 'PTR', name: SERVICE_TYPE, ttl: 120, target: 'a._chaps._udp.local.' },
    { type: 'SRV', name: 'a._chaps._udp.local.', ttl: 120, priority: 0, weight: 0, port: 8080, host: 'laptop.local.' },
    { type: 'A', name: 'laptop.local.', ttl: 120, address: '192.168.0.153' },
  ], SERVICE_TYPE)
  assert.equal(done.length, 1)
  assert.equal(done[0].port, 8080)
  assert.equal(done[0].address, '192.168.0.153')
})

test('cache goodbye (ttl 0) removes an instance', () => {
  let now = 0
  const c = new DiscoveryCache(() => now)
  c.apply([{ type: 'SRV', name: 'a._chaps._udp.local.', ttl: 120, port: 1, host: 'h.' }], SERVICE_TYPE)
  now = 10
  c.apply([{ type: 'SRV', name: 'a._chaps._udp.local.', ttl: 0, port: 1, host: 'h.' }], SERVICE_TYPE)
  assert.equal(c.size, 0)
})

test('cache sweep purges expired', () => {
  let now = 0
  const c = new DiscoveryCache(() => now)
  c.apply([{ type: 'SRV', name: 'a._chaps._udp.local.', ttl: 1, port: 1, host: 'h.' }], SERVICE_TYPE)
  now = 5000
  assert.deepEqual(c.sweep(), ['a._chaps._udp.local.'])
})

test('cache applies records out of order', () => {
  const c = new DiscoveryCache(() => 0)
  // A before SRV
  const done = c.apply([
    { type: 'A', name: 'laptop.local.', ttl: 120, address: '192.168.0.153' },
    { type: 'SRV', name: 'a._chaps._udp.local.', ttl: 120, port: 8080, host: 'laptop.local.' },
  ], SERVICE_TYPE)
  assert.equal(done.length, 1)
  assert.equal(done[0].address, '192.168.0.153')
})

// ── ProbeStateMachine ───────────────────────────────────────────────────────────────────

test('probe reaches RESOLVED after probeCount with no conflict', async () => {
  const states: string[] = []
  const ps = new ProbeStateMachine({
    instance: 'a._chaps._udp.local.',
    serviceType: SERVICE_TYPE,
    host: 'laptop.local.',
    port: 8080,
    probeCount: 2,
    probeIntervalMs: 5,
    random: () => 0.5,
  })
  ps.onState = (s) => states.push(s)
  let sends = 0
  ps.start(() => sends++)
  await tick(50)
  assert.equal(ps.state, 'RESOLVED')
  assert.ok(sends >= 3) // 2 probes + 1 announce
})

test('probe conflict transitions to CONFLICT', () => {
  const ps = new ProbeStateMachine({
    instance: 'a._chaps._udp.local.',
    serviceType: SERVICE_TYPE,
    host: 'laptop.local.',
    port: 8080,
    probeCount: 3,
    probeIntervalMs: 5,
  })
  let conflict: ServiceRecord | null = null
  ps.onConflict = (r) => (conflict = r)
  ps.start(() => {})
  ps.observe({ type: 'SRV', name: 'a._chaps._udp.local.', ttl: 120, port: 9999, host: 'other.' })
  assert.equal(ps.state, 'CONFLICT')
  assert.ok(conflict)
})

test('probe ignores non-matching names', () => {
  const ps = new ProbeStateMachine({
    instance: 'a._chaps._udp.local.',
    serviceType: SERVICE_TYPE,
    host: 'laptop.local.',
    port: 8080,
    probeCount: 3,
    probeIntervalMs: 5,
  })
  ps.start(() => {})
  ps.observe({ type: 'SRV', name: 'b._chaps._udp.local.', ttl: 120, port: 1, host: 'x.' })
  assert.equal(ps.state, 'PROBING')
  ps.stop()
})

// ── MdnsDiscovery ───────────────────────────────────────────────────────────────────────

test('MdnsDiscovery queries and discovers a peer', async () => {
  const t = new FakeMdnsTransport()
  const d = new MdnsDiscovery({ serviceType: SERVICE_TYPE, transport: t })
  const found: string[] = []
  d.onDiscover = (i) => found.push(i.instance)
  d.start()
  // simulate the laptop's response arriving
  t.emit([
    { type: 'SRV', name: 'a._chaps._udp.local.', ttl: 120, port: 8080, host: 'laptop.local.' },
    { type: 'A', name: 'laptop.local.', ttl: 120, address: '192.168.0.153' },
  ])
  await tick(20)
  assert.equal(found.length, 1)
  assert.equal(d.list().length, 1)
  d.stop()
})

test('MdnsDiscovery sends PTR queries on start', () => {
  const t = new FakeMdnsTransport()
  const d = new MdnsDiscovery({ serviceType: SERVICE_TYPE, transport: t })
  d.start()
  assert.ok(t.sent.length >= 1)
  assert.equal(t.sent[0][0].type, 'PTR')
  d.stop()
})

// ── helpers ─────────────────────────────────────────────────────────────────────────────

test('instanceFingerprint is stable + short', () => {
  const a = instanceFingerprint('deadbeef')
  assert.equal(a.length, 12)
  assert.equal(a, instanceFingerprint('deadbeef'))
})

test('buildHostRecords returns SRV + TXT + A', () => {
  const r = buildHostRecords('a._chaps._udp.local.', 'laptop.local.', 8080, ['v=1'])
  assert.equal(r.length, 3)
  assert.deepEqual(r.map((x) => x.type), ['SRV', 'TXT', 'A'])
})

test('dedupeRecords removes duplicates', () => {
  const recs = buildHostRecords('a._chaps._udp.local.', 'laptop.local.', 8080)
  const dd = dedupeRecords([...recs, ...recs])
  assert.equal(dd.length, 3)
})