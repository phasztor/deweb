import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  register,
  unregister,
  candidates,
  clearRegistry,
  race,
  roomOf,
  seedDefaults,
  resetSeed,
  DEFAULT_RUNG_TIMEOUT,
  type Connection,
} from '../src/transports.js'
import { createInvite } from '../src/invite.js'

const room = { app: 'a', room: 'r' }

test('register + candidates are ordered by priority then rung', () => {
  clearRegistry()
  register('b', async () => null, { rung: 2, priority: 5, needsNetwork: false })
  register('a', async () => null, { rung: 1, priority: 0, needsNetwork: false })
  register('c', async () => null, { rung: 1, priority: 0, needsNetwork: true })
  const cs = candidates()
  assert.deepEqual(cs.map((c) => c.name), ['a', 'c', 'b'])
})

test('unregister removes a plugin', () => {
  clearRegistry()
  register('x', async () => null, { rung: 1, priority: 0, needsNetwork: false })
  assert.equal(candidates().length, 1)
  unregister('x')
  assert.equal(candidates().length, 0)
})

test('race returns the first hit and reports tries', () => {
  clearRegistry()
  const tries: string[] = []
  register('slow', async () => null, { rung: 2, priority: 0, needsNetwork: false })
  register('fast', async () => ({ rung: 1, transport: 'fast', handle: 42 }), { rung: 1, priority: 1, needsNetwork: false })
  return race(room, { budgetMs: 1000, onTry: (_r, n) => tries.push(n) }).then((c) => {
    assert.ok(c)
    assert.equal(c!.transport, 'fast')
    assert.deepEqual(tries, ['slow', 'fast'])
  })
})

test('race returns null when all miss', async () => {
  clearRegistry()
  register('a', async () => null, { rung: 1, priority: 0, needsNetwork: false })
  register('b', async () => null, { rung: 2, priority: 1, needsNetwork: false })
  const c = await race(room, { budgetMs: 1000 })
  assert.equal(c, null)
})

test('race respects the budget and stops early', async () => {
  clearRegistry()
  let calls = 0
  // plugin a burns the whole budget (resolves after it), so b is never tried
  register('a', async () => { calls++; await new Promise((r) => setTimeout(r, 50)); return null }, { rung: 1, priority: 0, needsNetwork: false })
  register('b', async () => { calls++; return null }, { rung: 2, priority: 1, needsNetwork: false })
  const c = await race(room, { budgetMs: 10, timeouts: { 1: 1000, 2: 1000 } })
  assert.equal(c, null)
  assert.ok(calls <= 1)
})

test('a throwing plugin is treated as a miss', async () => {
  clearRegistry()
  register('boom', async () => { throw new Error('x') }, { rung: 1, priority: 0, needsNetwork: false })
  register('ok', async () => ({ rung: 2, transport: 'ok', handle: 1 }), { rung: 2, priority: 1, needsNetwork: false })
  const c = await race(room, { budgetMs: 1000 })
  assert.equal(c!.transport, 'ok')
})

test('rung 8 with timeout 0 is skipped as unavailable', async () => {
  clearRegistry()
  let qrCalled = false
  register('qr', async () => { qrCalled = true; return { rung: 8, transport: 'qr', handle: 1 } }, { rung: 8, priority: 0, needsNetwork: false })
  const outcomes: string[] = []
  const c = await race(room, { budgetMs: 1000, timeouts: { 8: 0 }, onResult: (_r, _n, o) => outcomes.push(o) })
  assert.equal(c, null)
  assert.equal(qrCalled, false)
  assert.deepEqual(outcomes, ['unavailable'])
})

test('seedDefaults registers 8 rungs in ladder order', () => {
  clearRegistry()
  resetSeed()
  seedDefaults()
  const cs = candidates()
  assert.equal(cs.length, 8)
  assert.deepEqual(cs.map((c) => c.rung), [1, 2, 3, 4, 5, 6, 7, 8])
  // idempotent
  seedDefaults()
  assert.equal(candidates().length, 8)
})

test('seedDefaults wires rungs 4/5 as ICE plugins using injected sources', async () => {
  const { makeCandidate } = await import('../src/ice.js')
  const { okConnector } = await import('../src/iceplugin.js')
  clearRegistry()
  resetSeed()
  const local = () => Promise.resolve([makeCandidate('host', '192.168.0.2', 5000)])
  const remote = () => Promise.resolve([makeCandidate('host', '192.168.0.3', 5001)])
  seedDefaults({ local, remote, connect: okConnector('seeded') })
  // race restricted to rung 4 should connect via the ICE plugin
  const conn = await race(room, { budgetMs: 1000, onlyRung: 4 })
  assert.ok(conn)
  assert.equal(conn!.transport, 'stun')
  clearRegistry()
  resetSeed()
})

test('roomOf maps an invite payload to a room descriptor', () => {
  const { payload } = createInvite({ app: 'x', room: 'y' })
  const r = roomOf(payload)
  assert.equal(r.app, 'x')
  assert.equal(r.room, 'y')
  assert.equal(r.xpub, payload.xpub)
})

test('DEFAULT_RUNG_TIMEOUT covers all rungs', () => {
  for (const r of [1, 2, 3, 4, 5, 6, 7, 8] as const) {
    assert.equal(typeof DEFAULT_RUNG_TIMEOUT[r], 'number')
  }
})

test('onResult reports hit/miss/unavailable correctly', async () => {
  clearRegistry()
  const events: Array<[number, string, string]> = []
  register('m', async () => null, { rung: 1, priority: 0, needsNetwork: false })
  register('h', async () => ({ rung: 2, transport: 'h', handle: 1 }), { rung: 2, priority: 1, needsNetwork: false })
  const conn: Connection | null = await race(room, { budgetMs: 1000, onResult: (r, n, o) => events.push([r, n, o]) })
  assert.ok(conn)
  assert.deepEqual(events, [[1, 'm', 'miss'], [2, 'h', 'hit']])
})