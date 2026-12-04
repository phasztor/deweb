import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseTurnUrl,
  buildTurnUrl,
  shortTermCredential,
  AllocationManager,
  PermissionTable,
  ChannelTable,
  relayCandidate,
  TurnClient,
  fakeTransport,
  type TurnTransport,
  type RelayAddress,
} from '../src/turn.js'

// ── URL parsing ───────────────────────────────────────────────────────────────────────

test('parseTurnUrl: turn udp default port', () => {
  const p = parseTurnUrl('turn:relay.example.com')
  assert.equal(p.scheme, 'turn')
  assert.equal(p.host, 'relay.example.com')
  assert.equal(p.port, 3478)
  assert.equal(p.transport, 'udp')
})

test('parseTurnUrl: turns tls default port', () => {
  const p = parseTurnUrl('turns:relay.example.com')
  assert.equal(p.scheme, 'turns')
  assert.equal(p.port, 5349)
  assert.equal(p.transport, 'tls')
})

test('parseTurnUrl: explicit port + transport=tcp', () => {
  const p = parseTurnUrl('turn:1.2.3.4:9999?transport=tcp')
  assert.equal(p.port, 9999)
  assert.equal(p.transport, 'tcp')
})

test('parseTurnUrl: bad url throws', () => {
  assert.throws(() => parseTurnUrl('http://x'), /bad url/)
})

test('buildTurnUrl round-trips', () => {
  const p = parseTurnUrl('turn:relay.example.com:3000?transport=tcp')
  assert.equal(buildTurnUrl(p), 'turn://relay.example.com:3000?transport=tcp')
})

// ── Credentials ───────────────────────────────────────────────────────────────────────

test('shortTermCredential: username = expiry:identity, password = HMAC', () => {
  const now = () => 1_000_000_000_000 // 1e12 ms
  const c = shortTermCredential('secret', 'alice', 300, now)
  assert.equal(c.username, '1000000300:alice')
  assert.ok(c.password.length > 0)
  // deterministic
  const c2 = shortTermCredential('secret', 'alice', 300, now)
  assert.equal(c.password, c2.password)
})

test('shortTermCredential: different identity → different password', () => {
  const now = () => 1_000_000_000_000
  const a = shortTermCredential('s', 'alice', 300, now)
  const b = shortTermCredential('s', 'bob', 300, now)
  assert.notEqual(a.password, b.password)
})

// ── AllocationManager ───────────────────────────────────────────────────────────────────

test('AllocationManager.allocate resolves with relay + lifetime', async () => {
  const t = fakeTransport()
  const am = new AllocationManager(t, 600, { now: () => 0 })
  const a = await am.allocate()
  assert.equal(a.relayed.address, '203.0.113.7')
  assert.equal(a.lifetimeSec, 600)
  assert.equal(am.open, true)
  await am.close()
})

test('AllocationManager retries then succeeds', async () => {
  let n = 0
  const t: TurnTransport = {
    ...fakeTransport(),
    allocate: async (lifetimeSec) => {
      n++
      if (n < 2) throw new Error('busy')
      return { relayed: { address: '203.0.113.7', port: 50000, transport: 'udp' }, lifetimeSec, handle: {} }
    },
  }
  const am = new AllocationManager(t, 600, { baseMs: 1, now: () => 0, random: () => 0.5 })
  const a = await am.allocate()
  assert.ok(a)
  assert.equal(n, 2)
  await am.close()
})

test('AllocationManager gives up after maxAttempts', async () => {
  const t: TurnTransport = { ...fakeTransport(), allocate: async () => { throw new Error('down') } }
  const am = new AllocationManager(t, 600, { baseMs: 1, maxAttempts: 3, now: () => 0, random: () => 0.5 })
  await assert.rejects(() => am.allocate(), /failed after retries/)
})

test('AllocationManager.refresh extends expiry', async () => {
  let now = 1000
  const t = fakeTransport()
  const am = new AllocationManager(t, 600, { now: () => now })
  await am.allocate()
  const before = am.current!.expiresAt
  now = 2000
  await am.refresh()
  assert.ok(am.current!.expiresAt > before)
  await am.close()
})

test('AllocationManager.close deletes + is idempotent', async () => {
  const t = fakeTransport()
  const am = new AllocationManager(t, 600, { now: () => 0 })
  await am.allocate()
  await am.close()
  await am.close()
  assert.equal(am.open, false)
  assert.ok(t.calls.includes('delete'))
})

test('AllocationManager.createPermission + channelBind delegate', async () => {
  const t = fakeTransport()
  const am = new AllocationManager(t, 600, { now: () => 0 })
  await am.allocate()
  await am.createPermission('198.51.100.5', 300)
  await am.channelBind('198.51.100.5', 4444)
  assert.ok(t.calls.includes('perm:198.51.100.5'))
  assert.ok(t.calls.includes('bind:198.51.100.5:4444'))
  await am.close()
})

// ── PermissionTable ─────────────────────────────────────────────────────────────────────

test('PermissionTable grant + has + expiry', () => {
  let now = 0
  const p = new PermissionTable(() => now, 1000)
  p.grant('1.2.3.4')
  assert.equal(p.has('1.2.3.4'), true)
  now = 2000
  assert.equal(p.has('1.2.3.4'), false)
})

test('PermissionTable refresh extends; absent returns false', () => {
  let now = 0
  const p = new PermissionTable(() => now, 1000)
  p.grant('1.2.3.4')
  now = 500
  assert.equal(p.refresh('1.2.3.4'), true)
  assert.equal(p.refresh('9.9.9.9'), false)
})

test('PermissionTable revoke + sweep', () => {
  let now = 0
  const p = new PermissionTable(() => now, 1000)
  p.grant('1.1.1.1')
  p.grant('2.2.2.2')
  now = 2000
  assert.deepEqual(p.sweep().sort(), ['1.1.1.1', '2.2.2.2'])
  p.grant('3.3.3.3')
  p.revoke('3.3.3.3')
  assert.equal(p.size, 0)
})

// ── ChannelTable ────────────────────────────────────────────────────────────────────────

test('ChannelTable bind allocates 0x4000..0x7fff, reuses per peer', () => {
  const c = new ChannelTable(() => 0, 1000)
  const n1 = c.bind('1.2.3.4', 5000)
  const n2 = c.bind('1.2.3.4', 5000)
  assert.equal(n1, 0x4000)
  assert.equal(n2, n1) // reused
  const n3 = c.bind('1.2.3.4', 6000)
  assert.notEqual(n3, n1)
})

test('ChannelTable unbind + sweep', () => {
  let now = 0
  const c = new ChannelTable(() => now, 1000)
  const n = c.bind('1.2.3.4', 5000)
  c.unbind(n)
  assert.equal(c.size, 0)
  c.bind('5.6.7.8', 7000)
  now = 2000
  assert.equal(c.sweep().length, 1)
  assert.equal(c.size, 0)
})

test('ChannelTable wraps at 0x7fff', () => {
  const c = new ChannelTable(() => 0, 1000)
  const seen = new Set<number>()
  for (let i = 0; i < 0x4000; i++) seen.add(c.bind(`10.0.${i >> 8}.${i & 0xff}`, 1))
  assert.equal(seen.size, 0x4000)
  assert.ok(!seen.has(0x8000))
})

// ── relayCandidate ──────────────────────────────────────────────────────────────────────

test('relayCandidate produces a low-priority relay candidate', () => {
  const cand = relayCandidate({ relayed: { address: '203.0.113.7', port: 50000, transport: 'udp' }, foundation: 'turn|x' })
  assert.equal(cand.type, 'relay')
  assert.equal(cand.address, '203.0.113.7')
  assert.equal(cand.port, 50000)
  assert.ok(cand.priority < 20_000_000) // relay weight 10*1e6, below host (100*1e6)
  assert.ok(cand.priority >= 10_000_000)
})

test('relayCandidate ipv6 gets family bonus', () => {
  const v4 = relayCandidate({ relayed: { address: '203.0.113.7', port: 1, transport: 'udp' }, foundation: 'a' })
  const v6 = relayCandidate({ relayed: { address: '2001:db8::1', port: 1, transport: 'udp' }, foundation: 'a' })
  assert.ok(v6.priority > v4.priority)
})

// ── TurnClient ──────────────────────────────────────────────────────────────────────────

test('TurnClient.start allocates + candidate() works', async () => {
  const t = fakeTransport()
  const c = new TurnClient({ config: { url: 'turn:relay.example.com' }, transport: t, now: () => 0 })
  await c.start()
  const cand = c.candidate()
  assert.ok(cand)
  assert.equal(cand!.type, 'relay')
  await c.close()
})

test('TurnClient.candidate() null before start', () => {
  const c = new TurnClient({ config: { url: 'turn:x' }, transport: fakeTransport(), now: () => 0 })
  assert.equal(c.candidate(), null)
})

test('TurnClient.allow grants permission + binds channel', async () => {
  const t = fakeTransport()
  const c = new TurnClient({ config: { url: 'turn:x' }, transport: t, now: () => 0 })
  await c.start()
  await c.allow('198.51.100.9', 4444)
  assert.equal(c.permissions.has('198.51.100.9'), true)
  assert.ok(c.channels.get('198.51.100.9', 4444))
  assert.ok(t.calls.includes('perm:198.51.100.9'))
  assert.ok(t.calls.includes('bind:198.51.100.9:4444'))
  await c.close()
})

test('TurnClient.allow without port grants permission only', async () => {
  const c = new TurnClient({ config: { url: 'turn:x' }, transport: fakeTransport(), now: () => 0 })
  await c.start()
  await c.allow('203.0.113.1')
  assert.equal(c.permissions.has('203.0.113.1'), true)
  assert.equal(c.channels.size, 0)
  await c.close()
})

test('TurnClient.close deletes allocation', async () => {
  const t = fakeTransport()
  const c = new TurnClient({ config: { url: 'turn:x' }, transport: t, now: () => 0 })
  await c.start()
  await c.close()
  assert.ok(t.calls.includes('delete'))
  assert.equal(c.relayed, null)
})