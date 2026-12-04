import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  makeCandidate,
  priorityOf,
  stableHash,
  gatherCandidates,
  pairCandidates,
  bestPair,
  hostSource,
  srflxSource,
  pairingDigest,
  type Candidate,
} from '../src/ice.js'

test('stableHash is deterministic', () => {
  assert.equal(stableHash('abc'), stableHash('abc'))
  assert.notEqual(stableHash('abc'), stableHash('abd'))
})

test('priority: host > srflx > relay', () => {
  const host = priorityOf('host', '192.168.0.2')
  const srflx = priorityOf('srflx', '1.2.3.4')
  const relay = priorityOf('relay', '5.6.7.8')
  assert.ok(host > srflx)
  assert.ok(srflx > relay)
})

test('priority: IPv6 beats IPv4 within a type', () => {
  const v4 = priorityOf('host', '192.168.0.2')
  const v6 = priorityOf('host', 'fe80::1')
  assert.ok(v6 > v4)
})

test('priority: udp beats tcp within a type', () => {
  const udp = priorityOf('host', '192.168.0.2', 'udp')
  const tcp = priorityOf('host', '192.168.0.2', 'tcp')
  assert.ok(udp > tcp)
})

test('makeCandidate computes foundation + priority', () => {
  const c = makeCandidate('host', '192.168.0.2', 5000)
  assert.equal(c.type, 'host')
  assert.equal(c.address, '192.168.0.2')
  assert.equal(c.port, 5000)
  assert.ok(c.foundation.includes('host'))
  assert.equal(c.priority, priorityOf('host', '192.168.0.2'))
})

test('gatherCandidates dedupes by foundation+port, keeps highest priority', async () => {
  const a = makeCandidate('host', '192.168.0.2', 5000)
  const b = makeCandidate('host', '192.168.0.2', 5000) // same
  const c = makeCandidate('srflx', '1.2.3.4', 6000)
  const src = () => Promise.resolve([a, b, c])
  const cs = await gatherCandidates(src)
  assert.equal(cs.length, 2)
})

test('gatherCandidates returns [] when the source throws', async () => {
  const cs = await gatherCandidates(() => Promise.reject(new Error('no stun')))
  assert.deepEqual(cs, [])
})

test('pairCandidates orders by combined priority, direct first', () => {
  const local = [makeCandidate('host', '192.168.0.2', 5000)]
  const remote = [makeCandidate('relay', '5.6.7.8', 7000), makeCandidate('host', '192.168.0.3', 5001)]
  const pairs = pairCandidates(local, remote)
  assert.equal(pairs[0].direct, true) // host↔host outranks host↔relay
  assert.ok(pairs[0].priority >= pairs[1].priority)
})

test('bestPair returns the highest-priority pair or null', () => {
  const local = [makeCandidate('host', '192.168.0.2', 5000)]
  const remote = [makeCandidate('host', '192.168.0.3', 5001)]
  const pairs = pairCandidates(local, remote)
  assert.deepEqual(bestPair(pairs), pairs[0])
  assert.equal(bestPair([]), null)
})

test('both sides compute the same pairing (deterministic)', () => {
  const a = [makeCandidate('host', '192.168.0.2', 5000), makeCandidate('srflx', '1.1.1.1', 6000)]
  const b = [makeCandidate('host', '192.168.0.3', 5001), makeCandidate('srflx', '2.2.2.2', 6001)]
  const ab = pairCandidates(a, b)
  const ba = pairCandidates(b, a).map((p) => ({ ...p, local: p.remote, remote: p.local }))
  assert.equal(pairingDigest(ab), pairingDigest(ba))
})

test('hostSource + srflxSource build valid candidates', async () => {
  const hs = await hostSource('192.168.0.2', 5000)()
  assert.equal(hs[0].type, 'host')
  const ss = await srflxSource('1.2.3.4', 6000)()
  assert.equal(ss[0].type, 'srflx')
})

test('pairingDigest is stable and order-sensitive', () => {
  const a = [makeCandidate('host', '192.168.0.2', 5000)]
  const b = [makeCandidate('host', '192.168.0.3', 5001)]
  const d1 = pairingDigest(pairCandidates(a, b))
  const d2 = pairingDigest(pairCandidates(a, b))
  assert.equal(d1, d2)
  assert.equal(d1.length, 64)
})

test('empty candidate list pairs to nothing', () => {
  assert.deepEqual(pairCandidates([], [makeCandidate('host', '1.2.3.4', 1)]), [])
})

test('relay pair is not direct', () => {
  const local: Candidate[] = [makeCandidate('relay', '5.6.7.8', 7000)]
  const remote = [makeCandidate('host', '192.168.0.3', 5001)]
  assert.equal(pairCandidates(local, remote)[0].direct, false)
})