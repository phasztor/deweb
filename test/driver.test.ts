import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TokenBucket,
  retry,
  DriverRegistry,
  LimitedDriver,
  randomKey,
  issueCapability,
  verifyCapability,
  canRead,
  totalFree,
  type Driver,
  type ObjectStat,
} from '../src/driver.js'

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

/** A fake in-memory driver for tests. */
function fakeDriver(name = 'fake', cap = { maxSize: 1e9, supportsHash: true, supportsRange: true }): Driver & { store: Map<string, Uint8Array> } {
  const store = new Map<string, Uint8Array>()
  const stat = (id: string, data: Uint8Array): ObjectStat => ({ id, size: data.length, mtime: 0 })
  return {
    name,
    caps: cap,
    store,
    put: async (key, data) => { store.set(key, data); return stat(key, data) },
    get: async (key) => { const d = store.get(key); if (!d) throw new Error('not found'); return { stat: stat(key, d), data: d } },
    stat: async (key) => { const d = store.get(key); if (!d) throw new Error('not found'); return stat(key, d) },
    list: async (prefix) => [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, d]) => stat(k, d)),
    free: async () => 1e12 - [...store.values()].reduce((a, d) => a + d.length, 0),
  }
}

// ── TokenBucket ────────────────────────────────────────────────────────────────────────

test('token bucket allows burst then rate-limits', () => {
  let t = 0
  const b = new TokenBucket({ rate: 1, burst: 2, now: () => t })
  assert.equal(b.take(1), true)
  assert.equal(b.take(1), true)
  assert.equal(b.take(1), false) // empty
  t = 1000 // 1s → +1 token
  assert.equal(b.take(1), true)
})

test('token bucket refills up to burst', () => {
  let t = 0
  const b = new TokenBucket({ rate: 1, burst: 3, now: () => t })
  b.take(3)
  t = 10000 // 10s → capped at burst 3
  assert.equal(b.available, 3)
})

// ── retry ────────────────────────────────────────────────────────────────────────────────

test('retry succeeds after transient failures', async () => {
  let n = 0
  const r = await retry(async () => {
    n++
    if (n < 3) throw new Error('busy')
    return 'ok'
  }, { baseMs: 5, random: () => 0.5 })
  assert.equal(r, 'ok')
  assert.equal(n, 3)
})

test('retry gives up after maxAttempts', async () => {
  let n = 0
  await assert.rejects(() => retry(async () => { n++; throw new Error('down') }, { maxAttempts: 3, baseMs: 5, random: () => 0.5 }), /down/)
  assert.equal(n, 3)
})

test('retry honors Retry-After', async () => {
  const waited: number[] = []
  let n = 0
  await retry(async () => { n++; if (n < 2) throw new Error('429'); return 1 }, {
    baseMs: 1, random: () => 0.5,
    retryAfterMs: () => { waited.push(1); return 20 },
  }).catch(() => {})
  assert.ok(waited.length >= 1)
})

// ── DriverRegistry ─────────────────────────────────────────────────────────────────────────

test('registry add/get/names', () => {
  const r = new DriverRegistry()
  r.add(fakeDriver('gdrive'))
  r.add(fakeDriver('dropbox'))
  assert.deepEqual(r.names().sort(), ['dropbox', 'gdrive'])
  assert.ok(r.get('gdrive'))
})

test('registry rate limit via allow', () => {
  const r = new DriverRegistry({ rate: 1, burst: 1 })
  r.add(fakeDriver('s3'))
  assert.equal(r.allow('s3'), true)
  assert.equal(r.allow('s3'), false)
  assert.equal(r.metricsFor('s3')!.rateLimited, 1)
})

test('registry record metrics', () => {
  const r = new DriverRegistry()
  r.add(fakeDriver('p'))
  r.record('p', 100, false)
  r.record('p', 50, true)
  const m = r.metricsFor('p')!
  assert.equal(m.calls, 2)
  assert.equal(m.bytes, 150)
  assert.equal(m.errors, 1)
})

// ── LimitedDriver ──────────────────────────────────────────────────────────────────────

test('LimitedDriver put/get round-trips', async () => {
  const r = new DriverRegistry({ rate: 100, burst: 100 })
  r.add(fakeDriver('d'))
  const ld = new LimitedDriver(r.get('d')!, r)
  const data = new Uint8Array([1, 2, 3])
  const st = await ld.put('k', data)
  assert.equal(st.size, 3)
  const got = await ld.get('k')
  assert.deepEqual(got.data, data)
})

test('LimitedDriver throws RATE_LIMITED when bucket empty', async () => {
  const r = new DriverRegistry({ rate: 1, burst: 1 })
  r.add(fakeDriver('d'))
  const ld = new LimitedDriver(r.get('d')!, r)
  await ld.put('k', new Uint8Array([1])) // uses the token
  await assert.rejects(() => ld.stat('k'), /rate limited/)
})

test('LimitedDriver records error metrics', async () => {
  const r = new DriverRegistry({ rate: 100, burst: 100 })
  r.add(fakeDriver('d'))
  const ld = new LimitedDriver(r.get('d')!, r, { maxAttempts: 1 })
  await assert.rejects(() => ld.get('missing'))
  assert.equal(r.metricsFor('d')!.errors, 1)
})

test('randomKey generates unique hex', () => {
  const a = randomKey('p/')
  assert.ok(a.startsWith('p/'))
  assert.notEqual(a, randomKey('p/'))
})

// ── Capability tokens ────────────────────────────────────────────────────────────────────

test('issue + verify a capability', () => {
  const secret = Buffer.from('issuer-secret')
  const ts = issueCapability({ object: 'obj1', ops: ['read'], exp: Date.now() + 10000, grantee: 'phone' }, secret)
  const cap = verifyCapability(ts, secret)
  assert.equal(cap.object, 'obj1')
  assert.equal(cap.grantee, 'phone')
  assert.ok(cap.id.length > 0)
})

test('tampered capability fails verification', () => {
  const secret = Buffer.from('s')
  const ts = issueCapability({ object: 'o', ops: ['read'], exp: Date.now() + 10000, grantee: 'g' }, secret)
  ts.cap.object = 'other'
  assert.throws(() => verifyCapability(ts, secret), /bad tag/)
})

test('expired capability fails', () => {
  const secret = Buffer.from('s')
  const ts = issueCapability({ object: 'o', ops: ['read'], exp: 1000, grantee: 'g' }, secret)
  assert.throws(() => verifyCapability(ts, secret, 2000), /expired/)
})

test('canRead respects ops and shard scope', () => {
  const base = { object: 'o', exp: 9e9, grantee: 'g' }
  assert.equal(canRead({ ...base, id: 'i', ops: ['read'] }), true)
  assert.equal(canRead({ ...base, id: 'i', ops: ['write'] }), false)
  assert.equal(canRead({ ...base, id: 'i', ops: ['read'], shard: 1 }, 1), true)
  assert.equal(canRead({ ...base, id: 'i', ops: ['read'], shard: 1 }, 2), false)
})

test('totalFree sums across drivers', async () => {
  const r = new DriverRegistry()
  r.add(fakeDriver('a'))
  r.add(fakeDriver('b'))
  const t = await totalFree(r)
  assert.ok(t > 0)
})