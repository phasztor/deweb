import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classify, detect, prioritize, obs, unknownProbe, type NetType } from '../src/nettype.js'

test('captive portal → only QR (rung 8)', () => {
  const c = classify(obs({ captivePortal: true }))
  assert.equal(c.type, 'CAPTIVE_PORTAL')
  assert.deepEqual(c.recommendedRungs, [8])
})

test('IPv6-only → 2,5,7,8', () => {
  const c = classify(obs({ hasIPv4: false, hasIPv6: true }))
  assert.equal(c.type, 'IPV6_ONLY')
  assert.deepEqual(c.recommendedRungs, [2, 5, 7, 8])
})

test('UDP blocked → 6,7,8', () => {
  const c = classify(obs({ udpReachable: false }))
  assert.equal(c.type, 'UDP_BLOCKED')
  assert.deepEqual(c.recommendedRungs, [6, 7, 8])
})

test('DNS blocked → 7,8', () => {
  const c = classify(obs({ dnsBlocked: true }))
  assert.equal(c.type, 'DNS_BLOCKED')
  assert.deepEqual(c.recommendedRungs, [7, 8])
})

test('CGNAT (no STUN, has UPnP) → 6,7,8', () => {
  const c = classify(obs({ stunReflexive: false, upnpAvailable: true }))
  assert.equal(c.type, 'CGNAT')
  assert.deepEqual(c.recommendedRungs, [6, 7, 8])
})

test('symmetric NAT (STUN, no UPnP) → 3,6,7,8', () => {
  const c = classify(obs({ stunReflexive: true, upnpAvailable: false }))
  assert.equal(c.type, 'SYMMETRIC_NAT')
  assert.deepEqual(c.recommendedRungs, [3, 6, 7, 8])
})

test('full cone (STUN + UPnP) → full ladder', () => {
  const c = classify(obs({ stunReflexive: true, upnpAvailable: true }))
  assert.equal(c.type, 'FULL_CONE')
  assert.deepEqual(c.recommendedRungs, [1, 2, 3, 4, 5, 6, 7, 8])
})

test('open LAN (mDNS) → full ladder', () => {
  const c = classify(obs({ stunReflexive: false, mdnsSeen: true }))
  assert.equal(c.type, 'OPEN')
  assert.deepEqual(c.recommendedRungs, [1, 2, 3, 4, 5, 6, 7, 8])
})

test('skipRungs is the complement of recommendedRungs', () => {
  const c = classify(obs({ udpReachable: false }))
  const union = new Set([...c.recommendedRungs, ...c.skipRungs])
  assert.equal(union.size, 8)
  for (let r = 1; r <= 8; r++) assert.ok(union.has(r as any))
})

test('every classification has a non-empty reason', () => {
  for (const o of [
    obs({ captivePortal: true }),
    obs({ hasIPv4: false, hasIPv6: true }),
    obs({ udpReachable: false }),
    obs({ stunReflexive: false, upnpAvailable: true }),
  ]) {
    assert.ok(classify(o).reason.length > 0)
  }
})

test('detect uses the probe result', async () => {
  const c = await detect(() => Promise.resolve(obs({ udpReachable: false })))
  assert.equal(c.type, 'UDP_BLOCKED')
})

test('detect falls back to UNKNOWN when the probe throws', async () => {
  const c = await detect(() => Promise.reject(new Error('no net')))
  assert.equal(c.type, 'UNKNOWN')
  assert.deepEqual(c.recommendedRungs, [1, 2, 3, 4, 5, 6, 7, 8])
})

test('unknownProbe yields UNKNOWN', async () => {
  const c = await detect(unknownProbe)
  assert.equal(c.type, 'UNKNOWN')
})

test('prioritize puts recommended rungs first, keeps the rest', () => {
  const all = [1, 2, 3, 4, 5, 6, 7, 8] as const
  const p = prioritize([...all], [6, 7, 8])
  assert.deepEqual(p, [6, 7, 8, 1, 2, 3, 4, 5])
})

test('prioritize ignores recommended rungs not in the list', () => {
  const p = prioritize([1, 2, 3], [2, 5])
  assert.deepEqual(p, [2, 1, 3])
})

test('classify type is a valid NetType', () => {
  const types: NetType[] = ['OPEN', 'FULL_CONE', 'SYMMETRIC_NAT', 'CGNAT', 'UDP_BLOCKED', 'IPV6_ONLY', 'CAPTIVE_PORTAL', 'DNS_BLOCKED', 'UNKNOWN']
  const c = classify(obs({ captivePortal: true }))
  assert.ok(types.includes(c.type))
})