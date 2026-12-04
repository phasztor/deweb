import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeIcePlugin, makeHostIcePlugin, okConnector, failConnector, describePair } from '../src/iceplugin.js'
import { makeCandidate } from '../src/ice.js'
import { clearRegistry, register, candidates, race, resetSeed } from '../src/transports.js'

const room = { app: 'a', room: 'r' }
const src = (cs: ReturnType<typeof makeCandidate>[]) => () => Promise.resolve(cs)

test('makeIcePlugin connects over the best pair', async () => {
  const plugin = makeIcePlugin({
    rung: 4,
    name: 'stun',
    local: src([makeCandidate('host', '192.168.0.2', 5000)]),
    remote: src([makeCandidate('host', '192.168.0.3', 5001)]),
    connect: okConnector('stun-ok'),
  })
  const conn = await plugin(room, 1000)
  assert.ok(conn)
  assert.equal(conn!.rung, 4)
  assert.equal(conn!.transport, 'stun')
})

test('makeIcePlugin returns null when a side has no candidates', async () => {
  const plugin = makeIcePlugin({
    rung: 5,
    name: 'quic',
    local: src([]),
    remote: src([makeCandidate('host', '1.2.3.4', 1)]),
    connect: okConnector(),
  })
  assert.equal(await plugin(room, 1000), null)
})

test('makeIcePlugin tries multiple pairs then gives up', async () => {
  let tried = 0
  const plugin = makeIcePlugin({
    rung: 4,
    name: 'stun',
    local: src([makeCandidate('host', '192.168.0.2', 5000)]),
    remote: src([makeCandidate('host', '192.168.0.3', 5001), makeCandidate('host', '192.168.0.4', 5002)]),
    maxPairs: 2,
    connect: (pair, t) => { tried++; return failConnector(pair, t) },
  })
  assert.equal(await plugin(room, 1000), null)
  assert.equal(tried, 2)
})

test('makeIcePlugin succeeds on a later pair', async () => {
  let n = 0
  const plugin = makeIcePlugin({
    rung: 4,
    name: 'stun',
    local: src([makeCandidate('host', '192.168.0.2', 5000)]),
    remote: src([makeCandidate('relay', '5.6.7.8', 7000), makeCandidate('host', '192.168.0.3', 5001)]),
    maxPairs: 2,
    connect: () => { n++; return n === 2 ? Promise.resolve({ ok: true }) : Promise.resolve(null) },
  })
  const conn = await plugin(room, 1000)
  assert.ok(conn)
  assert.equal(n, 2)
})

test('a throwing connector is treated as a miss', async () => {
  const plugin = makeIcePlugin({
    rung: 5,
    name: 'quic',
    local: src([makeCandidate('host', '192.168.0.2', 5000)]),
    remote: src([makeCandidate('host', '192.168.0.3', 5001)]),
    connect: () => Promise.reject(new Error('boom')),
  })
  assert.equal(await plugin(room, 1000), null)
})

test('makeHostIcePlugin builds a working host↔host plugin', async () => {
  const plugin = makeHostIcePlugin(4, 'stun', '192.168.0.2', 5000, '192.168.0.3', 5001, okConnector('lan'))
  const conn = await plugin(room, 1000)
  assert.ok(conn)
  assert.equal(conn!.transport, 'stun')
})

test('describePair renders a readable summary', () => {
  const plugin = makeIcePlugin({
    rung: 4,
    name: 'stun',
    local: src([makeCandidate('host', '192.168.0.2', 5000)]),
    remote: src([makeCandidate('host', '192.168.0.3', 5001)]),
    connect: (pair) => { const s = describePair(pair); assert.ok(s.includes('192.168.0.2')); return Promise.resolve(null) },
  })
  return plugin(room, 1000)
})

test('an ICE plugin registered in the registry is reachable via race', async () => {
  clearRegistry()
  resetSeed()
  register('stun', makeIcePlugin({
    rung: 4,
    name: 'stun',
    local: src([makeCandidate('host', '192.168.0.2', 5000)]),
    remote: src([makeCandidate('host', '192.168.0.3', 5001)]),
    connect: okConnector('reg'),
  }), { rung: 4, priority: 0, needsNetwork: true })
  const conn = await race(room, { budgetMs: 1000 })
  assert.ok(conn)
  assert.equal(conn!.transport, 'stun')
  clearRegistry()
  resetSeed()
})

test('per-pair timeout is derived from the budget', async () => {
  const seen: number[] = []
  const plugin = makeIcePlugin({
    rung: 4,
    name: 'stun',
    local: src([makeCandidate('host', '192.168.0.2', 5000)]),
    remote: src([makeCandidate('host', '192.168.0.3', 5001), makeCandidate('host', '192.168.0.4', 5002)]),
    maxPairs: 2,
    connect: (_p, t) => { seen.push(t); return Promise.resolve(null) },
  })
  await plugin(room, 1000)
  assert.deepEqual(seen, [500, 500])
})